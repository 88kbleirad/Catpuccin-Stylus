// Package chrome installs the one thing a WebExtension cannot do: the browser's own
// interface.
//
// The extension themes pages and paints the chrome through the Theme API
// (docs/native/architecture.md §2); the chrome's radius tokens and its machine-text
// font are reachable only from a static `userChrome.css` inside the profile
// (docs/native/feasibility.md §3, R13). This package owns that file: what the sheet
// contains, which profiles exist on the machine, and how an install is undone
// exactly.
//
// The sheet declares no colour — the palette stays with the Theme API, so a flavour
// chosen at runtime still needs no restart (docs/native/decisions/0006-userchrome.md).
package chrome

import (
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
)

//go:embed userChrome.css
var sheet string

// Pref is the preference Firefox requires before it reads a profile's
// userChrome.css at all (`GlobalStyleSheetCache::InitFromProfile`,
// docs/native/implementation-plan.md §4.3).
const Pref = "toolkit.legacyUserProfileCustomizations.stylesheets"

// Sheet is the stylesheet as it is written, byte for byte.
func Sheet() []byte { return []byte(sheet) }

// SheetHash identifies the shipped sheet: what a record and a status compare against.
func SheetHash() string {
	sum := sha256.Sum256([]byte(sheet))
	return hex.EncodeToString(sum[:])
}
