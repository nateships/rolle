// Package skills carries the agent skill. Agents install a pointer, which
// tells them to run `rolle skill`. That command prints the guide, so the
// instructions always match the installed version of rolle.
package skills

import _ "embed"

// Pointer is the SKILL.md that goes into an agent's skills folder.
//
//go:embed rolle/SKILL.md
var Pointer []byte

// Guide is the full instructions.
//
//go:embed guide.md
var Guide string
