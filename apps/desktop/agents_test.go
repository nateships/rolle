package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/nateships/rolle/internal/agentskill"
	"github.com/nateships/rolle/internal/app"
)

func TestDemoAgentSkillsStayInDemoDir(t *testing.T) {
	t.Setenv("ROLLE_DEMO", "1")
	t.Setenv("CLAUDE_CONFIG_DIR", t.TempDir())
	dir := t.TempDir()
	r := NewRolleService(&app.Service{WorkspacePath: filepath.Join(dir, "workspace.json")})
	if err := r.InstallAgentSkills([]string{"claude"}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, ".claude", "skills", "rolle", "SKILL.md")); err != nil {
		t.Error(err)
	}
	all, err := r.AgentSkills()
	if err != nil || all[0].State != agentskill.Installed || len(all[1].Found) != len(all[1].Agents) {
		t.Fatalf("demo = %+v, %v", all, err)
	}
	if want := filepath.Join("~", ".claude", "skills", "rolle", "SKILL.md"); all[0].Path != want {
		t.Errorf("path = %q, want %q", all[0].Path, want)
	}
	if err := r.RemoveAgentSkill("claude"); err != nil {
		t.Error(err)
	}
}
