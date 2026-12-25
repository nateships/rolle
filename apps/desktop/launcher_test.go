package main

import (
	"os"
	"slices"
	"strings"
	"testing"
)

// The app sets bundleID as its Linux application ID, and the desktop finds the
// launcher of a window by comparing that ID with StartupWMClass.
func TestLinuxLauncherMatchesAppID(t *testing.T) {
	b, err := os.ReadFile("build/linux/desktop")
	if err != nil {
		t.Fatal(err)
	}
	want := "StartupWMClass=" + bundleID
	if !slices.Contains(strings.Fields(string(b)), want) {
		t.Fatalf("build/linux/desktop has no line %q:\n%s", want, b)
	}
}
