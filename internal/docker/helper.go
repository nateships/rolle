package docker

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
)

// HelperCommand is the command that Docker runs for a registry that uses
// rolle. On macOS and Linux it is a link to rolle, and rolle looks at the name
// it was started with. On Windows, where a link needs special rights, it is a
// batch file next to rolle.exe.
const HelperCommand = "docker-credential-rolle"

// ErrNoCommand means that no shell finds the rolle command.
var ErrNoCommand = errors.New("the rolle command is not on your PATH; choose Settings → General → Install command in the rolle app")

// batch runs the rolle.exe in the folder of the batch file.
const batch = "@\"%~dp0rolle.exe\" docker credential %*\r\n"

// Helper installs and removes the helper.
type Helper struct {
	// LookPath finds a command as the user's shell does. Nil means
	// exec.LookPath, which is right in a terminal. A desktop app does not get
	// the PATH of the shell.
	LookPath func(file string) (string, error)
	// Elevate links path to target with administrator rights. Nil means that
	// the user gets the command to run.
	Elevate func(target, path string) error
}

// Install puts the helper in a PATH folder and returns its path. It prefers
// the folder of the rolle command. If that folder is read-only, it uses
// another usual folder for commands that is on the PATH.
func (h Helper) Install() (string, error) {
	if path, ok, err := h.find(); ok || err != nil {
		return path, err
	}
	rolle, err := h.lookPath("rolle")
	if err != nil {
		return "", ErrNoCommand
	}
	dir := filepath.Dir(rolle)
	if runtime.GOOS == "windows" {
		path := filepath.Join(dir, HelperCommand+".cmd")
		return path, os.WriteFile(path, []byte(batch), 0o755)
	}
	dirs := append([]string{dir}, usualDirs()...)
	for _, d := range dirs {
		path := filepath.Join(d, HelperCommand)
		// A link that is broken, or that an older install left, is in the way.
		if ours(path) {
			_ = os.Remove(path)
		}
		if os.Symlink(rolle, path) == nil {
			return path, nil
		}
	}
	path := filepath.Join(dir, HelperCommand)
	if h.Elevate != nil {
		return path, h.Elevate(rolle, path)
	}
	return "", fmt.Errorf("docker needs the command %s, and rolle cannot write to %s. Run this once, then try again:\n  sudo ln -sf %q %q", HelperCommand, dir, rolle, path)
}

// Remove deletes the helper that Install made. It leaves a command of the same
// name from elsewhere alone. A helper in a read-only folder stays: it does
// nothing when no registry uses it, so it is not worth a password.
func (h Helper) Remove() error {
	path, ok, err := h.find()
	if !ok || err != nil {
		return nil
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrPermission) {
		return err
	}
	return nil
}

func (h Helper) lookPath(file string) (string, error) {
	if h.LookPath != nil {
		return h.LookPath(file)
	}
	return exec.LookPath(file)
}

// find returns the helper on the PATH. A command of the same name that is not
// rolle's is an error.
func (h Helper) find() (string, bool, error) {
	path, err := h.lookPath(HelperCommand)
	if err != nil {
		return "", false, nil
	}
	if !ours(path) {
		return "", false, fmt.Errorf("%s is not the credential helper of rolle; remove it first", path)
	}
	return path, true, nil
}

// ours reports whether path is a helper that Install made.
func ours(path string) bool {
	if runtime.GOOS == "windows" {
		got, err := os.ReadFile(path)
		return err == nil && string(got) == batch
	}
	target, err := os.Readlink(path)
	return err == nil && filepath.Base(target) == "rolle"
}

// usualDirs returns the folders for a user's own commands that are on the PATH.
func usualDirs() []string {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil
	}
	onPath := filepath.SplitList(os.Getenv("PATH"))
	var dirs []string
	for _, d := range []string{filepath.Join(home, ".local", "bin"), filepath.Join(home, "bin"), filepath.Join(home, ".docker", "bin"), "/opt/homebrew/bin", "/usr/local/bin"} {
		if slices.ContainsFunc(onPath, func(p string) bool { return strings.TrimRight(p, "/") == d }) {
			dirs = append(dirs, d)
		}
	}
	return dirs
}
