//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestInteractiveExports(t *testing.T) {
	const home = "/home/me"
	for _, c := range []struct{ name, rc, want string }{
		{"bare", `export CLAUDE_CONFIG_DIR=/x/claude`, "/x/claude"},
		{"tilde", `export CLAUDE_CONFIG_DIR=~/c # work`, home + "/c"},
		{"double quotes", `export CLAUDE_CONFIG_DIR="$HOME/my claude"`, home + "/my claude"},
		{"part quoted", `export CLAUDE_CONFIG_DIR="$HOME"/c;`, home + "/c"},
		{"single quotes", `export CLAUDE_CONFIG_DIR='/x/$y'`, "/x/$y"},
		{"earlier variable", "export XDG_CONFIG_HOME=\"${HOME}/.cfg\"\nexport CLAUDE_CONFIG_DIR=\"$XDG_CONFIG_HOME/claude\"", home + "/.cfg/claude"},
		{"login variable", `export CLAUDE_CONFIG_DIR=$FROM_LOGIN/c`, "/login/c"},
		{"default", `export CLAUDE_CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/claude"`, home + "/.config/claude"},
		{"nested default", `export CLAUDE_CONFIG_DIR="${XDG_CONFIG_HOME:-${HOME}/.config}/claude"`, home + "/.config/claude"},
		{"last one wins", "export CLAUDE_CONFIG_DIR=/a\nexport CLAUDE_CONFIG_DIR=/b", "/b"},
		{"windows line end", "export CLAUDE_CONFIG_DIR=/a\r\n", "/a"},

		{"comment", `# export CLAUDE_CONFIG_DIR=/a`, ""},
		{"in a condition", "if false; then\n  export CLAUDE_CONFIG_DIR=/a\nfi", ""},
		{"alias", `alias work='CLAUDE_CONFIG_DIR=~/.claude-work claude'`, ""},
		{"command", `export CLAUDE_CONFIG_DIR="$(touch ran)/c"`, ""},
		{"backquotes", "export CLAUDE_CONFIG_DIR=`pwd`/c", ""},
		{"unknown variable", `export CLAUDE_CONFIG_DIR=$NOPE/c`, ""},
		{"more on the line", `export CLAUDE_CONFIG_DIR=/a && foo`, ""},
		{"known, then unknown", "export CLAUDE_CONFIG_DIR=/a\nexport CLAUDE_CONFIG_DIR=$NOPE/c", ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
			if err := os.WriteFile(filepath.Join(dir, ".zshrc"), []byte(c.rc), 0o600); err != nil {
				t.Fatal(err)
			}
			env := map[string]string{"ZDOTDIR": dir, "FROM_LOGIN": "/login"}
			if got := interactiveExports("/bin/zsh", home, env)["CLAUDE_CONFIG_DIR"]; got != c.want {
				t.Errorf("got %q, want %q", got, c.want)
			}
		})
	}
	if got := interactiveExports("/usr/bin/fish", home, nil); got != nil {
		t.Errorf("fish = %v", got)
	}
}
