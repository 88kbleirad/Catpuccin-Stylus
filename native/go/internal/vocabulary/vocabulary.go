// Package vocabulary loads the flavour, accent and palette tables the collection
// generates into native/shared/flavors.json.
//
// The native side carries no list of its own: a flavour or accent name is valid here
// only if the repository's own generator put it in that file, which is what keeps
// `src/lib/palette.less` and `build/build.mjs` the single sources of truth
// (docs/native/architecture.md §5).
package vocabulary

import (
	"encoding/json"
	"fmt"
	"os"
	"sort"
)

// DefaultAccent is the collection's documented default accent; it is one of the 15
// names the generated file offers, and Load refuses a file where it is missing.
const DefaultAccent = "mauve"

// Vocabulary is the validated name space: the four flavours in their user-facing
// order, the 15 selectable accents, and every palette role (so a stored accent can be
// checked against the palette it came from, not only against the accent list).
type Vocabulary struct {
	order   []string
	flavors map[string]bool
	accents []string
	accent  map[string]bool
	roles   map[string]bool
	source  string
}

type document struct {
	Source  string                       `json:"source"`
	Order   []string                     `json:"order"`
	Accents []string                     `json:"accents"`
	Flavors map[string]map[string]string `json:"flavors"`
}

// Load reads the generated file. It fails loudly rather than falling back to a
// built-in list: a daemon that cannot tell which flavours exist would accept a
// selection nothing can paint.
func Load(path string) (*Vocabulary, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("cannot read the generated vocabulary %s: %w", path, err)
	}
	var doc document
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, fmt.Errorf("%s is not valid JSON: %w", path, err)
	}
	if len(doc.Flavors) == 0 || len(doc.Order) == 0 || len(doc.Accents) == 0 {
		return nil, fmt.Errorf("%s is missing one of order, accents or flavors; regenerate it with node native/build/build-flavors.mjs", path)
	}
	if len(doc.Order) != len(doc.Flavors) {
		return nil, fmt.Errorf("%s lists %d flavours in order but defines %d", path, len(doc.Order), len(doc.Flavors))
	}

	voc := &Vocabulary{
		order:   append([]string(nil), doc.Order...),
		flavors: make(map[string]bool, len(doc.Flavors)),
		accents: append([]string(nil), doc.Accents...),
		accent:  make(map[string]bool, len(doc.Accents)),
		roles:   map[string]bool{},
		source:  doc.Source,
	}
	for _, name := range doc.Order {
		if _, ok := doc.Flavors[name]; !ok {
			return nil, fmt.Errorf("%s orders flavour %q but defines no colours for it", path, name)
		}
		voc.flavors[name] = true
	}
	for flavor, colors := range doc.Flavors {
		if len(colors) == 0 {
			return nil, fmt.Errorf("%s defines flavour %q with no colour", path, flavor)
		}
		for role := range colors {
			voc.roles[role] = true
		}
	}
	for _, name := range doc.Accents {
		if !voc.roles[name] {
			return nil, fmt.Errorf("%s offers accent %q, which is not a palette role", path, name)
		}
		voc.accent[name] = true
	}
	if !voc.accent[DefaultAccent] {
		return nil, fmt.Errorf("%s does not offer the default accent %q", path, DefaultAccent)
	}
	return voc, nil
}

// Flavors is the user-facing order from build/build.mjs, not sorted: the CLI lists it
// as the project does.
func (v *Vocabulary) Flavors() []string { return append([]string(nil), v.order...) }

// Accents is the selectable accent list, in the project's order.
func (v *Vocabulary) Accents() []string { return append([]string(nil), v.accents...) }

// SortedFlavors is the alphabetical form used in error messages, so a message is
// stable whatever the generator's order happens to be.
func (v *Vocabulary) SortedFlavors() []string {
	out := append([]string(nil), v.order...)
	sort.Strings(out)
	return out
}

func (v *Vocabulary) HasFlavor(name string) bool { return v.flavors[name] }
func (v *Vocabulary) IsAccent(name string) bool  { return v.accent[name] }
func (v *Vocabulary) IsRole(name string) bool    { return v.roles[name] }
func (v *Vocabulary) Source() string             { return v.source }

// DefaultFlavor is the collection's documented default, the last entry of the
// generated order (build/build.mjs lists flavours from lightest to Mocha).
func (v *Vocabulary) DefaultFlavor() string {
	if len(v.order) == 0 {
		return ""
	}
	return v.order[len(v.order)-1]
}
