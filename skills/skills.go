// Package skills carries the agent skills in this directory, so the desktop
// app can install the one that matches its version.
package skills

import _ "embed"

// Rolle is rolle/SKILL.md.
//
//go:embed rolle/SKILL.md
var Rolle []byte
