package main

import (
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"testing"
)

func TestOwnershipOffer(t *testing.T) {
	prevOrg, prevRoots := orgInstalled, brewCaskRoots
	t.Cleanup(func() { orgInstalled, brewCaskRoots = prevOrg, prevRoots })
	none, cask := []string{t.TempDir()}, []string{t.TempDir(), fakeCaskroom(t)}
	for _, tc := range []struct {
		name  string
		goos  string
		swap  swapKind
		org   bool
		roots []string
		want  OwnershipOffer
	}{
		{"cask", "darwin", swapElevated, false, cask, OwnershipOffer{Available: true, Default: true}},
		{"dmg", "darwin", swapElevated, false, none, OwnershipOffer{Available: true}},
		{"pkg or MDM", "darwin", swapElevated, true, cask, OwnershipOffer{}},
		{"no prompt, own bundle", "darwin", swapContents, false, cask, OwnershipOffer{}},
		{"no prompt, writable folder", "darwin", swapHelper, false, cask, OwnershipOffer{}},
		{"Windows", "windows", swapElevated, false, cask, OwnershipOffer{}},
	} {
		orgInstalled = func() bool { return tc.org }
		brewCaskRoots = tc.roots
		if got := ownershipOffer(tc.goos, tc.swap); got != tc.want {
			t.Errorf("%s: offer = %+v, want %+v", tc.name, got, tc.want)
		}
	}
}

func TestNewOwner(t *testing.T) {
	me := fmt.Sprintf("%d:%d", os.Getuid(), os.Getgid())
	for _, tc := range []struct {
		available, take bool
		want            string
	}{
		{true, true, me},
		{true, false, ""},
		// The frontend cannot take ownership that the backend did not offer.
		{false, true, ""},
	} {
		if got := newOwner(OwnershipOffer{Available: tc.available}, tc.take); got != tc.want {
			t.Errorf("available %v, take %v: owner = %q, want %q", tc.available, tc.take, got, tc.want)
		}
	}
}

func TestUpdateOwnershipWithoutUpdates(t *testing.T) {
	withManaged(t, true)
	if got := testrolle(t).UpdateOwnership(); got != (OwnershipOffer{}) {
		t.Fatalf("offer while updates are managed = %+v", got)
	}
}

// TestHasReceipt asks the real pkgutil.
func TestHasReceipt(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("pkgutil is a macOS tool")
	}
	if hasReceipt("com.getrolle.no-such-package") {
		t.Fatal("receipt found for an unknown package")
	}
	out, err := exec.Command("/usr/sbin/pkgutil", "--pkgs").Output()
	ids := strings.Fields(string(out))
	if err != nil || len(ids) == 0 {
		t.Skip("no receipts on this Mac")
	}
	if !hasReceipt(ids[0]) {
		t.Fatalf("no receipt found for %s", ids[0])
	}
}
