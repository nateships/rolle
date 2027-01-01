//go:build darwin

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"

	"github.com/nateships/rolle/internal/debug"
)

// elevatedSwap replaces the bundle through the administrator prompt. owner
// is the chown owner of the new bundle; empty keeps root.
func elevatedSwap(staged, target, owner string) error {
	prompt := "rolle needs to replace the app to install the update."
	if owner != "" {
		prompt = "rolle needs to replace the app to install the update and make your account its owner."
	}
	return adminShell(prompt, darwinSwapCommand(staged, target, owner))
}

// contentsSwap replaces the Contents folder of the bundle at target with
// the Contents folder of staged. It needs write access to the bundle, but
// not to the folder that holds the bundle. The bundle signature is in the
// Contents folder, so the result is a signed bundle. The moves run as the
// current account, which can write the bundle. The first signature check
// reads staged in place, so another process of the same account can change
// staged after the check. Thus the swap checks the signature again after
// the move. On macOS 13 and later, App Management stops other apps from
// changing the installed bundle, so that second check holds. If it fails,
// the old Contents folder moves back.
//
// First the old Contents folder moves aside into a new folder next to the
// staging folder. The next install deletes the staging folder, so the old
// Contents folder must not be in it. The new folder is on
// the volume of staged, so a first move that works shows that the second
// move stays on one volume. If the first move fails, for example across
// volumes, nothing changed, and the swap falls back to elevatedSwap, which
// runs as root through the administrator prompt. The frontend did not expect
// that prompt and showed no ownership option, so the default of the offer
// applies. If the second move fails, the old Contents folder moves back.
func contentsSwap(staged, target string) error {
	if out, err := verifyBundle(staged); err != nil {
		return installError(out, err, false)
	}
	aside, err := os.MkdirTemp(filepath.Dir(filepath.Dir(staged)), ".rolle-old-*")
	if err != nil {
		return err
	}
	current := filepath.Join(target, "Contents")
	old := filepath.Join(aside, "Contents")
	if err := os.Rename(current, old); err != nil {
		debug.Logf("updater", "move Contents aside: %v; using the administrator prompt", err)
		_ = os.RemoveAll(aside)
		offer := ownershipOffer("darwin", swapElevated)
		return elevatedSwap(staged, target, newOwner(offer, offer.Default))
	}
	if err := os.Rename(filepath.Join(staged, "Contents"), current); err != nil {
		if back := os.Rename(old, current); back != nil {
			return fmt.Errorf("install failed: %w; move back failed: %v; the old Contents folder is in %s", err, back, old)
		}
		_ = os.RemoveAll(aside)
		return err
	}
	if out, err := verifyBundle(target); err != nil {
		if back := moveBack(current, old, filepath.Join(aside, "rejected")); back != nil {
			return fmt.Errorf("install failed: the installed app fails the signature check; move back failed: %v; the old Contents folder is in %s", back, old)
		}
		_ = os.RemoveAll(aside)
		return installError(out, err, false)
	}
	_ = os.RemoveAll(aside)
	return nil
}

// verifyBundle checks that the bundle at path has a valid signature that
// meets darwinRequirement.
func verifyBundle(path string) ([]byte, error) {
	return exec.Command("codesign", "--verify", "--deep", "--strict", "-R", "="+darwinRequirement, path).CombinedOutput()
}

// moveBack moves the Contents folder at current to rejected, then moves
// the Contents folder at old to current.
func moveBack(current, old, rejected string) error {
	if err := os.Rename(current, rejected); err != nil {
		return err
	}
	return os.Rename(old, current)
}

// darwinRequirement is the code requirement that a staged bundle must meet
// before a swap installs it: a Developer ID signature from the rolle team on
// the rolle bundle identifier.
const darwinRequirement = `anchor apple generic and identifier "com.getrolle.app" and certificate leaf[subject.OU] = "AMR56F4NQB"`

// darwinSwapCommand is the sh line that puts the staged bundle in place of
// the installed one. It runs as root. The staging folder belongs to the
// user, so the line first copies the bundle into a new root-only folder
// next to the target. It then makes root the owner, removes group and other
// write access, and checks the signature on that copy. Thus a change to the
// staged bundle after the check has no effect. A failed step changes
// nothing. Then the line moves the old bundle aside and the copy into its
// slot. If a move fails, the line moves the old bundle back and exits 1.
//
// A non-empty owner gets the copy after the signature check. That chown runs
// while the copy is still in the root-only folder, not after the move: an
// administrator account can write /Applications, so it could swap in other
// files at the target path, and a recursive chown as root would hand those
// over too.
func darwinSwapCommand(staged, target, owner string) string {
	give := ""
	if owner != "" {
		give = fmt.Sprintf(`chown -R %s "$d/new.app" && `, shellQuote(owner))
	}
	t, s := shellQuote(target), shellQuote(staged)
	tmpl := shellQuote(filepath.Join(filepath.Dir(target), ".rolle-update.XXXXXX"))
	req := shellQuote("=" + darwinRequirement)
	return fmt.Sprintf(`d=$(mktemp -d %[3]s) || exit 1; ditto %[2]s "$d/new.app" && chown -R root:wheel "$d/new.app" && chmod -R go-w "$d/new.app" && codesign --verify --deep --strict -R %[4]s "$d/new.app" && %[5]smv %[1]s "$d/old.app" && mv "$d/new.app" %[1]s || { mv "$d/old.app" %[1]s 2>/dev/null; rm -rf "$d"; exit 1; }; rm -rf "$d"`, t, s, tmpl, req, give)
}

// relaunchAfterExit opens the bundle once this process is gone. The child
// outlives its parent.
func relaunchAfterExit(target string) error {
	return exec.Command("/bin/sh", "-c", darwinRelaunchCommand(os.Getpid(), target)).Start()
}

// darwinRelaunchCommand waits for pid to exit, then opens target. An open
// while the old instance still runs would only bring that instance forward.
func darwinRelaunchCommand(pid int, target string) string {
	return fmt.Sprintf("while kill -0 %d 2>/dev/null; do sleep 0.2; done; open %s", pid, shellQuote(target))
}
