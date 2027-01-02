// Package agentskill puts the rolle skill where coding agents look for it.
package agentskill

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/nateships/rolle/internal/atomicfile"
	"github.com/nateships/rolle/skills"
)

// pointerMark is in the front matter of every version of the pointer. It
// tells the pointer from a skill of the same name that is not rolle's.
var pointerMark = []byte("\n  kind: rolle-pointer\n")

// The values of Folder.State.
const (
	Missing   = ""
	Installed = "installed"
	// Other is a skill that rolle leaves alone: a link that another installer
	// made, or a file that is not the pointer.
	Other = "other"
)

// Folder is one place that coding agents read skills from, and the state of
// the rolle skill in it.
type Folder struct {
	ID string `json:"id"`
	// Agents names the agents that read the folder.
	Agents []string `json:"agents"`
	// Found names the ones with a configuration folder on this computer.
	Found []string `json:"found"`
	// Path is the SKILL.md.
	Path string `json:"path"`
	// State is empty when the folder has no rolle skill, else "installed" or
	// "other".
	State string `json:"state,omitempty"`
}

// Env is what the package reads from the machine.
type Env struct {
	Home   string
	Getenv func(string) string
	// AllFound reports every agent as found, for demo data.
	AllFound bool
}

// Live is this machine. A desktop app opened from Finder or a launcher does
// not have the variables that the user's shell sets; `rolle skill install` in
// a terminal does.
func Live() (Env, error) {
	home, err := os.UserHomeDir()
	return Env{Home: home, Getenv: os.Getenv}, err
}

// Folders lists the folders and the state of the skill in each. Claude Code
// reads only its own. The others share ~/.agents/skills, so one copy there
// serves all of them, and one in each agent's own folder would load twice.
func (e Env) Folders() ([]Folder, error) {
	dir := func(envVar, fallback string) string {
		if d := e.Getenv(envVar); filepath.IsAbs(d) {
			return d
		}
		return filepath.Join(e.Home, fallback)
	}
	claude := dir("CLAUDE_CONFIG_DIR", ".claude")
	type agent struct{ name, config string }
	var out []Folder
	for _, f := range []struct {
		id, dir string
		agents  []agent
	}{
		{"claude", claude, []agent{{"Claude Code", claude}}},
		{"agents", filepath.Join(e.Home, ".agents"), []agent{
			{"Codex", dir("CODEX_HOME", ".codex")},
			{"Cursor", filepath.Join(e.Home, ".cursor")},
			{"Gemini CLI", filepath.Join(e.Home, ".gemini")},
			{"GitHub Copilot", filepath.Join(e.Home, ".copilot")},
			{"OpenCode", filepath.Join(dir("XDG_CONFIG_HOME", ".config"), "opencode")},
		}},
	} {
		folder := Folder{ID: f.id, Agents: []string{}, Found: []string{}, Path: filepath.Join(f.dir, "skills", "rolle", "SKILL.md")}
		for _, a := range f.agents {
			folder.Agents = append(folder.Agents, a.name)
			if fi, err := os.Stat(a.config); e.AllFound || (err == nil && fi.IsDir()) {
				folder.Found = append(folder.Found, a.name)
			}
		}
		st, err := state(folder.Path)
		if err != nil {
			return nil, err
		}
		folder.State = st
		out = append(out, folder)
	}
	return out, nil
}

func state(path string) (string, error) {
	fi, err := os.Lstat(filepath.Dir(path))
	if errors.Is(err, os.ErrNotExist) {
		return Missing, nil
	}
	if err != nil {
		return "", err
	}
	if fi.Mode()&os.ModeSymlink != 0 {
		return Other, nil
	}
	got, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return Missing, nil
	}
	if err != nil {
		return "", err
	}
	if bytes.Contains(got, pointerMark) {
		return Installed, nil
	}
	return Other, nil
}

// Install writes the pointer to the folders with these IDs and returns the
// folders it wrote. One that fails does not stop the others.
func (e Env) Install(ids ...string) ([]Folder, error) {
	return e.each(ids, func(f Folder) error {
		if f.State == Other {
			return fmt.Errorf("%s was installed another way; remove it first", f.Path)
		}
		return atomicfile.Write(f.Path, skills.Pointer, 0o644)
	})
}

// Remove deletes the pointer from the folders with these IDs and returns the
// folders it changed.
func (e Env) Remove(ids ...string) ([]Folder, error) {
	return e.each(ids, func(f Folder) error {
		switch f.State {
		case Missing:
			return fmt.Errorf("%s does not exist", f.Path)
		case Other:
			return fmt.Errorf("%s was installed another way; remove it yourself", f.Path)
		}
		if err := os.Remove(f.Path); err != nil {
			return err
		}
		// Fails when the user keeps other files there, and they stay.
		_ = os.Remove(filepath.Dir(f.Path))
		return nil
	})
}

func (e Env) each(ids []string, do func(Folder) error) ([]Folder, error) {
	all, err := e.Folders()
	if err != nil {
		return nil, err
	}
	byID := map[string]Folder{}
	var known []string
	for _, f := range all {
		byID[f.ID] = f
		known = append(known, f.ID)
	}
	var done []Folder
	var errs []error
	for _, id := range ids {
		f, ok := byID[id]
		if !ok {
			errs = append(errs, fmt.Errorf("unknown folder %q: use %s", id, strings.Join(known, " or ")))
			continue
		}
		if err := do(f); err != nil {
			errs = append(errs, err)
			continue
		}
		done = append(done, f)
	}
	return done, errors.Join(errs...)
}
