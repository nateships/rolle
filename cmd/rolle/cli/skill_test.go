package cli

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSkill(t *testing.T) {
	home := isolate(t)
	t.Setenv("CODEX_HOME", "")
	work := filepath.Join(home, "work claude")
	t.Setenv("CLAUDE_CONFIG_DIR", work)
	file := filepath.Join(work, "skills", "rolle", "SKILL.md")

	out, err := run(t, "skill")
	if err != nil || !strings.HasPrefix(out, "# rolle\n") || !strings.Contains(out, "rolle session list --json") {
		t.Fatalf("skill = %q, %v", out, err)
	}

	if _, err := run(t, "skill", "install"); err == nil || !strings.Contains(err.Error(), "no coding agent found") {
		t.Fatalf("install without agents = %v", err)
	}
	if err := os.Mkdir(work, 0o755); err != nil {
		t.Fatal(err)
	}
	out, err = run(t, "skill", "install")
	if err != nil || !strings.Contains(out, file+" (Claude Code)") {
		t.Fatalf("install = %q, %v", out, err)
	}
	if got, err := os.ReadFile(file); err != nil || !strings.Contains(string(got), "rolle skill") {
		t.Fatalf("file = %q, %v", got, err)
	}
	if _, err := os.Stat(filepath.Join(home, ".agents")); !os.IsNotExist(err) {
		t.Errorf("installed for an agent that is not here: %v", err)
	}
	if out, err = run(t, "skill", "install", "agents"); err != nil || !strings.Contains(out, "Codex, Cursor") {
		t.Errorf("install agents = %q, %v", out, err)
	}

	if out, err = run(t, "skill", "remove"); err != nil || strings.Count(out, "Removed ") != 2 {
		t.Errorf("remove = %q, %v", out, err)
	}
	if _, err := run(t, "skill", "remove"); err == nil {
		t.Error("removed twice")
	}
}
