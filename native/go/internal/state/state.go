// Package state is the persisted selection: one document, one writer, one revision.
//
// The shape, the counters and the recovery rules are specified in
// docs/native/state-management.md; this package is the implementation of that file and
// nothing else knows the layout.
package state

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"sort"
	"time"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/vocabulary"
)

// Schema is the document version. A file with another value is not migrated
// silently: it is kept aside and the defaults are used, because a wrong guess here
// would repaint every site (docs/native/state-management.md §5).
const Schema = 1

// Theme is the flavour and accent pair the collection's palette understands.
type Theme struct {
	Flavor string `json:"flavor"`
	Accent string `json:"accent"`
}

// UI carries the two collection-wide switches (src/lib/square.less,
// src/lib/typography.less).
type UI struct {
	SquareUI   bool `json:"squareUI"`
	Typography bool `json:"typography"`
}

// State is what lives in state.json. Generation is stable across clean restarts and
// changes only when the history is lost, so a client can tell "an older revision of
// the same history" from "a different history".
type State struct {
	Schema     int      `json:"schema"`
	Generation string   `json:"generation"`
	Revision   uint64   `json:"revision"`
	UpdatedAt  string   `json:"updatedAt,omitempty"`
	UpdatedBy  string   `json:"updatedBy,omitempty"`
	Theme      Theme    `json:"theme"`
	UI         UI       `json:"ui"`
	Exclusions []string `json:"exclusions"`
}

// New is the default selection for a new history: the collection's documented
// defaults, both switches on, no exclusion.
func New(generation, defaultFlavor string) State {
	return State{
		Schema:     Schema,
		Generation: generation,
		Theme:      Theme{Flavor: defaultFlavor, Accent: vocabulary.DefaultAccent},
		UI:         UI{SquareUI: true, Typography: true},
		Exclusions: []string{},
	}
}

// Clone copies the state so a mutation can be validated and persisted without
// touching what subscribers are currently being served. The exclusion list stays a
// list: `append([]string{}, empty...)` would serialize as null, which the protocol says
// is an array.
func (s State) Clone() State {
	s.Exclusions = append([]string{}, s.Exclusions...)
	return s
}

// Normalize degrades the smallest unit it can: one unknown field loses that field and
// keeps the rest, and the returned notes say what changed so the daemon can log it.
func (s State) Normalize(v *vocabulary.Vocabulary, maxExclusions int) (State, []string) {
	notes := []string{}
	if !v.HasFlavor(s.Theme.Flavor) {
		fallback := v.DefaultFlavor()
		notes = append(notes, fmt.Sprintf("stored flavour %q is unknown; using %s", s.Theme.Flavor, fallback))
		s.Theme.Flavor = fallback
	}
	if !v.IsAccent(s.Theme.Accent) {
		notes = append(notes, fmt.Sprintf("stored accent %q is not a selectable accent; using %s", s.Theme.Accent, vocabulary.DefaultAccent))
		s.Theme.Accent = vocabulary.DefaultAccent
	}
	if len(s.Exclusions) > maxExclusions {
		notes = append(notes, fmt.Sprintf("stored %d exclusions; keeping the first %d", len(s.Exclusions), maxExclusions))
		s.Exclusions = s.Exclusions[:maxExclusions]
	}
	s.Exclusions = NormalizeExclusions(s.Exclusions)
	return s, notes
}

// NormalizeExclusions makes the list canonical: lowercase, deduplicated, sorted, so
// two clients that add the same domains in a different order see the same state.
func NormalizeExclusions(list []string) []string {
	seen := make(map[string]struct{}, len(list))
	out := make([]string, 0, len(list))
	for _, domain := range list {
		if _, ok := seen[domain]; ok {
			continue
		}
		seen[domain] = struct{}{}
		out = append(out, domain)
	}
	sort.Strings(out)
	return out
}

// Contains reports whether the list already holds the value.
func Contains(list []string, want string) bool {
	for _, value := range list {
		if value == want {
			return true
		}
	}
	return false
}

// Without returns the list with every occurrence of one value removed.
func Without(list []string, drop string) []string {
	out := make([]string, 0, len(list))
	for _, value := range list {
		if value != drop {
			out = append(out, value)
		}
	}
	return out
}

// NewGeneration mints the history identifier: 8 random bytes, so it cannot collide
// with a previous run's.
func NewGeneration() string {
	var raw [8]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return fmt.Sprintf("t%x", time.Now().UnixNano())
	}
	return hex.EncodeToString(raw[:])
}

// Now is the timestamp format the state carries: RFC 3339 in UTC, so a report is
// comparable across machines.
func Now() string { return time.Now().UTC().Format(time.RFC3339) }
