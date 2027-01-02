package agentskill

import (
	"bytes"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"testing"

	"github.com/nateships/rolle/skills"
)

func testEnv(t *testing.T, vars map[string]string) Env {
	t.Helper()
	return Env{Home: t.TempDir(), Getenv: func(k string) string { return vars[k] }}
}

func folders(t *testing.T, e Env) (claude, agents Folder) {
	t.Helper()
	all, err := e.Folders()
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 2 || all[0].ID != "claude" || all[1].ID != "agents" {
		t.Fatalf("folders = %+v", all)
	}
	return all[0], all[1]
}

func write(t *testing.T, path, data string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(data), 0o644); err != nil {
		t.Fatal(err)
	}
}

func mkdir(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(path, 0o755); err != nil {
		t.Fatal(err)
	}
}

func TestFound(t *testing.T) {
	e := testEnv(t, nil)
	if claude, agents := folders(t, e); len(claude.Found)+len(agents.Found) != 0 {
		t.Fatalf("empty home = %+v %+v", claude, agents)
	}
	for _, d := range []string{".claude", ".codex", ".cursor", filepath.Join(".config", "opencode")} {
		mkdir(t, filepath.Join(e.Home, d))
	}
	claude, agents := folders(t, e)
	if want := []string{"Claude Code"}; !reflect.DeepEqual(claude.Found, want) {
		t.Errorf("claude = %v", claude.Found)
	}
	if want := []string{"Codex", "Cursor", "OpenCode"}; !reflect.DeepEqual(agents.Found, want) {
		t.Errorf("agents = %v", agents.Found)
	}
}

func TestMovedFolders(t *testing.T) {
	claudeDir, codex, xdg := t.TempDir(), t.TempDir(), t.TempDir()
	mkdir(t, filepath.Join(xdg, "opencode"))
	e := testEnv(t, map[string]string{"CLAUDE_CONFIG_DIR": claudeDir, "CODEX_HOME": codex, "XDG_CONFIG_HOME": xdg})
	claude, agents := folders(t, e)
	if want := filepath.Join(claudeDir, "skills", "rolle", "SKILL.md"); claude.Path != want {
		t.Errorf("claude path = %q, want %q", claude.Path, want)
	}
	// The shared folder stays in the home directory, wherever the agents keep
	// their settings.
	if want := filepath.Join(e.Home, ".agents", "skills", "rolle", "SKILL.md"); agents.Path != want {
		t.Errorf("agents path = %q, want %q", agents.Path, want)
	}
	if want := []string{"Codex", "OpenCode"}; !reflect.DeepEqual(agents.Found, want) {
		t.Errorf("found = %v", agents.Found)
	}
	e.Getenv = func(string) string { return "relative" }
	if claude, _ = folders(t, e); claude.Path != filepath.Join(e.Home, ".claude", "skills", "rolle", "SKILL.md") {
		t.Errorf("path for a relative variable = %q", claude.Path)
	}
}

func TestInstallAndRemove(t *testing.T) {
	e := testEnv(t, nil)
	done, err := e.Install("claude", "agents")
	if err != nil || len(done) != 2 {
		t.Fatalf("install = %+v, %v", done, err)
	}
	claude, agents := folders(t, e)
	if claude.State != Installed || agents.State != Installed {
		t.Fatalf("after install = %+v %+v", claude, agents)
	}
	// An older pointer is still rolle's, and installing again replaces it.
	write(t, claude.Path, "---\nname: rolle\nmetadata:\n  kind: rolle-pointer\n---\nold\n")
	if _, err := e.Install("claude"); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(claude.Path); !bytes.Equal(got, skills.Pointer) {
		t.Errorf("after the second install = %q", got)
	}

	notes := filepath.Join(filepath.Dir(agents.Path), "notes.md")
	write(t, notes, "keep")
	if _, err := e.Remove("claude", "agents"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Dir(claude.Path)); !os.IsNotExist(err) {
		t.Errorf("the skill's folder is still there: %v", err)
	}
	if _, err := os.Stat(filepath.Dir(filepath.Dir(claude.Path))); err != nil {
		t.Errorf("the skills folder went too: %v", err)
	}
	if _, err := os.Stat(notes); err != nil {
		t.Errorf("the user's file went too: %v", err)
	}
	if _, err := e.Remove("claude"); err == nil {
		t.Error("removed a skill that is not there")
	}
}

func TestLeavesOtherSkillsAlone(t *testing.T) {
	check := func(t *testing.T, e Env, path string) {
		t.Helper()
		if claude, _ := folders(t, e); claude.State != Other {
			t.Fatalf("state = %q", claude.State)
		}
		// The failure does not stop the other folder.
		if done, err := e.Install("claude", "agents"); err == nil || len(done) != 1 {
			t.Errorf("install = %+v, %v", done, err)
		}
		if _, err := e.Remove("claude"); err == nil {
			t.Error("removed it")
		}
		if got, err := os.ReadFile(path); err != nil || string(got) != "theirs" {
			t.Errorf("content = %q, %v", got, err)
		}
	}
	t.Run("file", func(t *testing.T) {
		e := testEnv(t, nil)
		claude, _ := folders(t, e)
		write(t, claude.Path, "theirs")
		check(t, e, claude.Path)
	})
	t.Run("linked folder", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("links need a privilege on Windows")
		}
		e := testEnv(t, nil)
		claude, _ := folders(t, e)
		target := t.TempDir()
		write(t, filepath.Join(target, "SKILL.md"), "theirs")
		dir := filepath.Dir(claude.Path)
		mkdir(t, filepath.Dir(dir))
		if err := os.Symlink(target, dir); err != nil {
			t.Fatal(err)
		}
		check(t, e, claude.Path)
	})
}

func TestUnknownFolder(t *testing.T) {
	if _, err := testEnv(t, nil).Install("nope"); err == nil {
		t.Error("installed to an unknown folder")
	}
}

func TestPointerHasItsMark(t *testing.T) {
	if !bytes.Contains(skills.Pointer, pointerMark) {
		t.Error("the pointer lost the mark that Remove looks for")
	}
}
