//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// rcExport matches a line that only exports one variable. The value is one
// word: single-quoted, or bare and double-quoted parts. An indented line is
// left out, because it can sit in a condition or a function.
var rcExport = regexp.MustCompile(`^export\s+(\w+)=('[^']*'|(?:"[^"\x60\\]*"|[^\s"'\x60;&|()<>\\])+)\s*(?:;\s*)?(?:#.*)?$`)

// rcVariable matches $NAME, ${NAME}, and ${NAME:-default}. A default that
// holds another variable matches after that variable is replaced.
var rcVariable = regexp.MustCompile(`\$\{(\w+)(?::?-([^${}]*))?\}|\$(\w+)`)

// interactiveExports reads the variables that the startup file of an
// interactive zsh or bash exports. It reads the file as text and never runs
// it: an interactive shell leaves daemons behind, see userLookPath. It skips
// what it cannot work out without a shell, such as a command's output. env
// holds what the login shell exports.
func interactiveExports(shell, home string, env map[string]string) map[string]string {
	var file string
	switch filepath.Base(shell) {
	case "zsh":
		dir := env["ZDOTDIR"]
		if dir == "" {
			dir = home
		}
		file = filepath.Join(dir, ".zshrc")
	case "bash":
		file = filepath.Join(home, ".bashrc")
	default:
		return nil
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return nil
	}
	found := map[string]string{}
	lookup := func(name string) string {
		if v, ok := found[name]; ok {
			return v
		}
		if name == "HOME" {
			return home
		}
		return env[name]
	}
	for _, line := range strings.Split(string(data), "\n") {
		m := rcExport.FindStringSubmatch(strings.TrimRight(line, "\r"))
		if m == nil {
			continue
		}
		if v, ok := rcValue(m[2], home, lookup); ok {
			found[m[1]] = v
		} else {
			// The shell sets it, but to what is not known.
			delete(found, m[1])
		}
	}
	return found
}

// rcValue expands the word as the shell does. It reports false when the word
// needs a shell or names a variable with no known value.
func rcValue(word, home string, lookup func(string) string) (string, bool) {
	if strings.HasPrefix(word, "'") {
		return strings.Trim(word, "'"), true
	}
	if word == "~" || strings.HasPrefix(word, "~/") {
		word = home + word[1:]
	}
	word = strings.ReplaceAll(word, `"`, "")
	known := true
	// One pass for each level of nested defaults.
	for range 5 {
		word = rcVariable.ReplaceAllStringFunc(word, func(ref string) string {
			m := rcVariable.FindStringSubmatch(ref)
			v := lookup(m[1] + m[3])
			if v == "" {
				v = m[2]
			}
			if v == "" {
				known = false
			}
			return v
		})
	}
	return word, known && !strings.ContainsAny(word, "$`{}()")
}
