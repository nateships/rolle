package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"runtime"

	"github.com/nateships/rolle/internal/policy"
)

// OwnershipOffer tells the frontend whether the next update can also make
// the current account the owner of the app.
type OwnershipOffer struct {
	// Available is true when the update needs the macOS administrator prompt
	// and root ownership of the app is not the choice of an organization.
	Available bool `json:"available"`
	// Default is the initial state of the option: on for a Homebrew cask,
	// because brew upgrade needs to replace the app without root.
	Default bool `json:"default"`
}

// brewCaskRoots are the Caskroom directories of both default Homebrew
// prefixes: Apple silicon, then Intel. cliEnv.caskRoots has only the second,
// because only that prefix links /usr/local/bin/rolle.
var brewCaskRoots = []string{"/opt/homebrew/Caskroom", "/usr/local/Caskroom"}

// orgInstalled reports whether an organization probably delivers this app:
// rolle.pkg left an installer receipt, or a configuration profile sets
// something for rolle. Root ownership is then intentional. Tests replace it.
var orgInstalled = func() bool { return !policy.Load().Empty() || hasReceipt(bundleID) }

// hasReceipt reports whether macOS has an installer receipt for the package
// id. rolle.pkg uses bundleID. pkgutil exits with an error for an unknown id.
// If pkgutil cannot run, the answer is true, so the app keeps its owner.
func hasReceipt(id string) bool {
	err := exec.Command("/usr/sbin/pkgutil", "--pkg-info", id).Run()
	var exit *exec.ExitError
	return !errors.As(err, &exit)
}

// ownershipOffer is the offer for an update that replaces the app with swap.
func ownershipOffer(goos string, swap swapKind) OwnershipOffer {
	if goos != "darwin" || swap != swapElevated || orgInstalled() {
		return OwnershipOffer{}
	}
	return OwnershipOffer{Available: true, Default: caskInstalled(cliEnv{caskRoots: brewCaskRoots})}
}

// newOwner is the chown owner of the app after an elevated swap: the current
// account when take is true and the offer allows it, otherwise empty, which
// keeps root.
func newOwner(offer OwnershipOffer, take bool) string {
	if !take || !offer.Available {
		return ""
	}
	return fmt.Sprintf("%d:%d", os.Getuid(), os.Getgid())
}

// UpdateOwnership returns the ownership offer for the next update. The
// frontend asks before InstallUpdate and shows the option when it applies.
func (r *RolleService) UpdateOwnership() OwnershipOffer {
	if state, _ := updateBlock(); state != "" {
		return OwnershipOffer{}
	}
	exe, _ := os.Executable()
	_, swap := updateTarget(runtime.GOOS, exe, os.Getenv("APPIMAGE"))
	return ownershipOffer(runtime.GOOS, swap)
}
