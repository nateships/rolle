package main

import (
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"

	"github.com/nateships/rolle/internal/app"
)

func testAgentEnv(t *testing.T) agentEnv {
	t.Helper()
	return agentEnv{home: t.TempDir(), getenv: func(string) string { return "" }, skill: []byte("v1")}
}

func writeFile(t *testing.T, path, data string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(data), 0o644); err != nil {
		t.Fatal(err)
	}
}

func readFile(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func agentStatus(t *testing.T, env agentEnv) (claude, shared AgentSkill) {
	t.Helper()
	all, err := env.status()
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 2 || all[0].ID != "claude" || all[1].ID != "shared" {
		t.Fatalf("status = %+v", all)
	}
	return all[0], all[1]
}

func TestAgentSkillDetection(t *testing.T) {
	env := testAgentEnv(t)
	claude, shared := agentStatus(t, env)
	if len(claude.Found) != 0 || len(shared.Found) != 0 || claude.State != skillMissing {
		t.Fatalf("empty home = %+v %+v", claude, shared)
	}
	for _, d := range []string{".claude", ".codex", ".cursor", filepath.Join(".config", "opencode")} {
		if err := os.MkdirAll(filepath.Join(env.home, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	claude, shared = agentStatus(t, env)
	if !reflect.DeepEqual(claude.Found, []string{"Claude Code"}) {
		t.Errorf("claude found = %v", claude.Found)
	}
	if !reflect.DeepEqual(shared.Found, []string{"Codex", "Cursor", "OpenCode"}) {
		t.Errorf("shared found = %v", shared.Found)
	}
	if want := filepath.Join("~", ".claude", "skills", "rolle", "SKILL.md"); claude.Path != want {
		t.Errorf("path = %q, want %q", claude.Path, want)
	}

	// CLAUDE_CONFIG_DIR moves the folder, and a path outside home shows whole.
	moved := t.TempDir()
	env.getenv = func(k string) string {
		if k == "CLAUDE_CONFIG_DIR" {
			return moved
		}
		return ""
	}
	claude, _ = agentStatus(t, env)
	if want := filepath.Join(moved, "skills", "rolle", "SKILL.md"); claude.Path != want {
		t.Errorf("moved path = %q, want %q", claude.Path, want)
	}
}

func TestAgentSkillConfigVariables(t *testing.T) {
	env := testAgentEnv(t)
	codex, xdg := t.TempDir(), t.TempDir()
	if err := os.Mkdir(filepath.Join(xdg, "opencode"), 0o755); err != nil {
		t.Fatal(err)
	}
	vars := map[string]string{"CODEX_HOME": codex, "XDG_CONFIG_HOME": xdg, "CLAUDE_CONFIG_DIR": "relative"}
	env.getenv = func(k string) string { return vars[k] }
	claude, shared := agentStatus(t, env)
	if !reflect.DeepEqual(shared.Found, []string{"Codex", "OpenCode"}) {
		t.Errorf("found = %v", shared.Found)
	}
	// The shared folder is ~/.agents, wherever the agents keep their settings.
	if want := filepath.Join("~", ".agents", "skills", "rolle", "SKILL.md"); shared.Path != want {
		t.Errorf("shared path = %q, want %q", shared.Path, want)
	}
	if want := filepath.Join("~", ".claude", "skills", "rolle", "SKILL.md"); claude.Path != want {
		t.Errorf("path for a relative variable = %q, want %q", claude.Path, want)
	}
}

func TestAgentSkillInstallRefreshRemove(t *testing.T) {
	env := testAgentEnv(t)
	if err := env.install([]string{"claude", "shared"}); err != nil {
		t.Fatal(err)
	}
	claude, shared := agentStatus(t, env)
	if claude.State != skillInstalled || shared.State != skillInstalled {
		t.Fatalf("after install = %+v %+v", claude, shared)
	}

	env.skill = []byte("v2")
	env.refresh()
	for _, f := range env.folders() {
		if got := readFile(t, f.file()); got != "v2" {
			t.Errorf("%s = %q after refresh", f.id, got)
		}
	}
	if claude, _ = agentStatus(t, env); claude.State != skillInstalled {
		t.Errorf("after refresh = %+v", claude)
	}

	if err := env.remove("claude"); err != nil {
		t.Fatal(err)
	}
	f, _ := env.folder("claude")
	if _, err := os.Stat(f.dir()); !os.IsNotExist(err) {
		t.Errorf("folder still there: %v", err)
	}
	if _, err := os.Stat(f.skills); err != nil {
		t.Errorf("the skills folder went too: %v", err)
	}
	if claude, shared = agentStatus(t, env); claude.State != skillMissing || shared.State != skillInstalled {
		t.Errorf("after remove = %+v %+v", claude, shared)
	}
	if err := env.remove("claude"); err != nil {
		t.Errorf("second remove: %v", err)
	}
	// A removed skill does not come back with an update.
	env.refresh()
	if claude, _ = agentStatus(t, env); claude.State != skillMissing {
		t.Errorf("refresh installed a removed skill: %+v", claude)
	}
	if err := env.install([]string{"nope"}); err == nil {
		t.Error("installed to an unknown folder")
	}
}

// The user's files survive: a copy from another tool, an edited copy, and
// other files in the skill's folder.
func TestAgentSkillLeavesOthersAlone(t *testing.T) {
	check := func(t *testing.T, env agentEnv, f agentFolder, state, content string) {
		t.Helper()
		if claude, _ := agentStatus(t, env); claude.State != state {
			t.Fatalf("state = %q, want %q", claude.State, state)
		}
		if err := env.install([]string{"claude"}); err == nil {
			t.Error("install replaced it")
		}
		if err := env.remove("claude"); err == nil {
			t.Error("remove deleted it")
		}
		env.skill = []byte("v2")
		env.refresh()
		if got := readFile(t, f.file()); got != content {
			t.Errorf("content = %q, want %q", got, content)
		}
	}
	t.Run("external", func(t *testing.T) {
		env := testAgentEnv(t)
		f, _ := env.folder("claude")
		// Even the same content is not the app's copy without the marker.
		writeFile(t, f.file(), "v1")
		check(t, env, f, skillExternal, "v1")
	})
	t.Run("edited", func(t *testing.T) {
		env := testAgentEnv(t)
		f, _ := env.folder("claude")
		if err := env.install([]string{"claude"}); err != nil {
			t.Fatal(err)
		}
		writeFile(t, f.file(), "mine")
		check(t, env, f, skillEdited, "mine")
	})
	t.Run("linked folder", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("links need a privilege on Windows")
		}
		env := testAgentEnv(t)
		f, _ := env.folder("claude")
		target := t.TempDir()
		writeFile(t, filepath.Join(target, "SKILL.md"), "theirs")
		if err := os.MkdirAll(f.skills, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(target, f.dir()); err != nil {
			t.Fatal(err)
		}
		check(t, env, f, skillExternal, "theirs")
	})
	t.Run("other files", func(t *testing.T) {
		env := testAgentEnv(t)
		f, _ := env.folder("claude")
		if err := env.install([]string{"claude"}); err != nil {
			t.Fatal(err)
		}
		notes := filepath.Join(f.dir(), "notes.md")
		writeFile(t, notes, "keep")
		if err := env.remove("claude"); err != nil {
			t.Fatal(err)
		}
		if got := readFile(t, notes); got != "keep" {
			t.Errorf("notes = %q", got)
		}
	})
}

// A crash after the marker and before the skill leaves the old skill with the
// new marker. The next refresh finishes the update.
func TestAgentSkillInterruptedRefresh(t *testing.T) {
	env := testAgentEnv(t)
	f, _ := env.folder("claude")
	if err := env.install([]string{"claude"}); err != nil {
		t.Fatal(err)
	}
	if err := f.write([]byte("v2")); err != nil {
		t.Fatal(err)
	}
	writeFile(t, f.file(), "v1")
	env.skill = []byte("v2")
	env.refresh()
	if got := readFile(t, f.file()); got != "v2" {
		t.Errorf("content = %q", got)
	}
}

func TestDemoAgentSkillsStayInDemoDir(t *testing.T) {
	t.Setenv("ROLLE_DEMO", "1")
	t.Setenv("CLAUDE_CONFIG_DIR", t.TempDir())
	dir := t.TempDir()
	r := NewRolleService(&app.Service{WorkspacePath: filepath.Join(dir, "workspace.json")})
	if err := r.InstallAgentSkills([]string{"claude"}); err != nil {
		t.Fatal(err)
	}
	got := readFile(t, filepath.Join(dir, ".claude", "skills", "rolle", "SKILL.md"))
	if !strings.Contains(got, "name: rolle") {
		t.Errorf("embedded skill = %q", got)
	}
	all, err := r.AgentSkills()
	if err != nil || all[0].State != skillInstalled || len(all[1].Found) != len(all[1].Agents) {
		t.Errorf("demo status = %+v, %v", all, err)
	}
	if err := r.RemoveAgentSkill("claude"); err != nil {
		t.Error(err)
	}
}
