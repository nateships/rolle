package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/nateships/rolle/internal/atomicfile"
	"github.com/nateships/rolle/internal/debug"
	"github.com/nateships/rolle/skills"
)

// skillMarker sits next to the SKILL.md that the app writes and holds the
// SHA-256 of that file. The app updates and removes only a SKILL.md that
// matches it, so a copy from another tool or with the user's edits is safe.
const skillMarker = ".rolle"

// The values of AgentSkill.State.
const (
	skillMissing   = ""
	skillInstalled = "installed"
	// skillExternal is a skill that another tool or the user put there.
	skillExternal = "external"
	// skillEdited is the app's copy with later changes by someone else.
	skillEdited = "edited"
)

// AgentSkill is one folder that coding agents read skills from, and the state
// of the rolle skill in it.
type AgentSkill struct {
	ID string `json:"id"`
	// Agents names the agents that read the folder.
	Agents []string `json:"agents"`
	// Found names the ones with a configuration folder on this computer.
	Found []string `json:"found"`
	// Path is the SKILL.md, with ~ for the home directory.
	Path string `json:"path"`
	// State is empty when the folder has no rolle skill, else "installed",
	// "external", or "edited". The app changes only an installed one.
	State string `json:"state,omitempty"`
}

// agentEnv is everything the skill logic reads from the machine, so tests and
// demo data can describe another one.
type agentEnv struct {
	home   string
	getenv func(string) string
	skill  []byte
	// allFound reports every agent as found, for demo data.
	allFound bool
}

type agent struct{ name, config string }

// agentFolder is a folder of skills, and the agents that read it.
type agentFolder struct {
	id, skills string
	agents     []agent
}

// folders lists where agents read a user's skills. Claude Code reads only its
// own folder. The others share ~/.agents/skills, so one copy there serves all
// of them, and one in each agent's own folder would load twice.
func (e agentEnv) folders() []agentFolder {
	dir := func(envVar, fallback string) string {
		if d := e.getenv(envVar); filepath.IsAbs(d) {
			return d
		}
		return filepath.Join(e.home, fallback)
	}
	claude := dir("CLAUDE_CONFIG_DIR", ".claude")
	return []agentFolder{
		{"claude", filepath.Join(claude, "skills"), []agent{{"Claude Code", claude}}},
		{"shared", filepath.Join(e.home, ".agents", "skills"), []agent{
			{"Codex", dir("CODEX_HOME", ".codex")},
			{"Cursor", filepath.Join(e.home, ".cursor")},
			{"Gemini CLI", filepath.Join(e.home, ".gemini")},
			{"GitHub Copilot", filepath.Join(e.home, ".copilot")},
			{"OpenCode", filepath.Join(dir("XDG_CONFIG_HOME", ".config"), "opencode")},
		}},
	}
}

func (e agentEnv) folder(id string) (agentFolder, error) {
	for _, f := range e.folders() {
		if f.id == id {
			return f, nil
		}
	}
	return agentFolder{}, fmt.Errorf("unknown agent folder %q", id)
}

func (f agentFolder) dir() string    { return filepath.Join(f.skills, "rolle") }
func (f agentFolder) file() string   { return filepath.Join(f.dir(), "SKILL.md") }
func (f agentFolder) marker() string { return filepath.Join(f.dir(), skillMarker) }

// state reads the skill in the folder.
func (f agentFolder) state() (string, error) {
	// Other installers link the skill's folder to their own copy.
	fi, err := os.Lstat(f.dir())
	if errors.Is(err, os.ErrNotExist) {
		return skillMissing, nil
	}
	if err != nil {
		return "", err
	}
	if fi.Mode()&os.ModeSymlink != 0 {
		return skillExternal, nil
	}
	got, err := os.ReadFile(f.file())
	if errors.Is(err, os.ErrNotExist) {
		return skillMissing, nil
	}
	if err != nil {
		return "", err
	}
	marker, err := os.ReadFile(f.marker())
	if errors.Is(err, os.ErrNotExist) {
		return skillExternal, nil
	}
	if err != nil {
		return "", err
	}
	for _, sum := range strings.Fields(string(marker)) {
		if sum == skillSum(got) {
			return skillInstalled, nil
		}
	}
	return skillEdited, nil
}

func skillSum(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// write puts skill in the folder. The marker goes first and keeps the sum of
// the file it replaces, so a failure between the two writes does not make the
// app's own copy look edited.
func (f agentFolder) write(skill []byte) error {
	sums := skillSum(skill) + "\n"
	if old, err := os.ReadFile(f.file()); err == nil {
		sums += skillSum(old) + "\n"
	}
	if err := atomicfile.Write(f.marker(), []byte(sums), 0o644); err != nil {
		return err
	}
	return atomicfile.Write(f.file(), skill, 0o644)
}

func (e agentEnv) status() ([]AgentSkill, error) {
	var out []AgentSkill
	for _, f := range e.folders() {
		st, err := f.state()
		if err != nil {
			return nil, err
		}
		s := AgentSkill{ID: f.id, Agents: []string{}, Found: []string{}, Path: f.file(), State: st}
		if rel, err := filepath.Rel(e.home, s.Path); err == nil && filepath.IsLocal(rel) {
			s.Path = filepath.Join("~", rel)
		}
		for _, a := range f.agents {
			s.Agents = append(s.Agents, a.name)
			if fi, err := os.Stat(a.config); e.allFound || (err == nil && fi.IsDir()) {
				s.Found = append(s.Found, a.name)
			}
		}
		out = append(out, s)
	}
	return out, nil
}

func (e agentEnv) install(ids []string) error {
	for _, id := range ids {
		f, err := e.folder(id)
		if err != nil {
			return err
		}
		st, err := f.state()
		if err != nil {
			return err
		}
		if st == skillExternal || st == skillEdited {
			return fmt.Errorf("%s is not the copy that rolle installed; remove it first", f.file())
		}
		if err := f.write(e.skill); err != nil {
			return err
		}
	}
	return nil
}

func (e agentEnv) remove(id string) error {
	f, err := e.folder(id)
	if err != nil {
		return err
	}
	st, err := f.state()
	if err != nil || st == skillMissing {
		return err
	}
	if st != skillInstalled {
		return fmt.Errorf("%s is not the copy that rolle installed; remove it yourself", f.file())
	}
	if err := os.Remove(f.file()); err != nil {
		return err
	}
	if err := os.Remove(f.marker()); err != nil {
		return err
	}
	// Fails when the user keeps other files there, and they stay.
	_ = os.Remove(f.dir())
	return nil
}

// refresh brings the app's own copies to this version of the skill.
func (e agentEnv) refresh() {
	for _, f := range e.folders() {
		st, err := f.state()
		if err != nil {
			debug.Logf("agents", "read %s: %v", f.file(), err)
			continue
		}
		if st != skillInstalled {
			continue
		}
		if got, err := os.ReadFile(f.file()); err != nil || bytes.Equal(got, e.skill) {
			continue
		}
		if err := f.write(e.skill); err != nil {
			debug.Logf("agents", "refresh %s: %v", f.file(), err)
			continue
		}
		debug.Logf("agents", "refreshed %s", f.file())
	}
}

func liveAgentEnv() (agentEnv, error) {
	home, err := os.UserHomeDir()
	return agentEnv{home: home, getenv: userGetenv, skill: skills.Rolle}, err
}

// agentEnv is the real machine, or the demo directory with demo data.
func (r *RolleService) agentEnv() (agentEnv, error) {
	if r.DemoMode() {
		return agentEnv{
			home:     filepath.Dir(r.svc.WorkspacePath),
			getenv:   func(string) string { return "" },
			skill:    skills.Rolle,
			allFound: true,
		}, nil
	}
	return liveAgentEnv()
}

// AgentSkills reports the folders that coding agents read skills from.
func (r *RolleService) AgentSkills() ([]AgentSkill, error) {
	env, err := r.agentEnv()
	if err != nil {
		return nil, err
	}
	return env.status()
}

// InstallAgentSkills writes the rolle skill to the folders with these IDs.
func (r *RolleService) InstallAgentSkills(ids []string) error {
	env, err := r.agentEnv()
	if err != nil {
		return err
	}
	return env.install(ids)
}

// RemoveAgentSkill deletes the skill that InstallAgentSkills wrote.
func (r *RolleService) RemoveAgentSkill(id string) error {
	env, err := r.agentEnv()
	if err != nil {
		return err
	}
	return env.remove(id)
}

// refreshAgentSkills updates the installed skills after an app update, so
// agents read the instructions for the command they run. A dev build leaves
// the copies of the installed app alone.
func refreshAgentSkills() {
	if devMode || os.Getenv("ROLLE_DEMO") == "1" {
		return
	}
	env, err := liveAgentEnv()
	if err != nil {
		debug.Logf("agents", "home directory: %v", err)
		return
	}
	env.refresh()
}
