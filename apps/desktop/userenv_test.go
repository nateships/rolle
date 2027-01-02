//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestReadLoginShellEnv(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("SHELL", "/bin/sh")
	t.Setenv("CLAUDE_CONFIG_DIR", "")
	profile := "echo welcome\nexport CLAUDE_CONFIG_DIR=\"$HOME/claude=work\"\n"
	if err := os.WriteFile(filepath.Join(home, ".profile"), []byte(profile), 0o600); err != nil {
		t.Fatal(err)
	}
	if got, want := readLoginShellEnv()["CLAUDE_CONFIG_DIR"], filepath.Join(home, "claude=work"); got != want {
		t.Errorf("CLAUDE_CONFIG_DIR = %q, want %q", got, want)
	}
	t.Setenv("SHELL", filepath.Join(home, "missing"))
	if got := readLoginShellEnv(); len(got) != 0 {
		t.Errorf("without a shell = %v", got)
	}
	// This process's own value wins over the shell's.
	t.Setenv("CLAUDE_CONFIG_DIR", "/mine")
	if got := userGetenv("CLAUDE_CONFIG_DIR"); got != "/mine" {
		t.Errorf("own value = %q", got)
	}
}
