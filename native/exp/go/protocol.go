package main

import (
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"sort"
	"sync"
)

const (
	// maxLineBytes caps one newline-delimited request. The PoC had no cap, so a
	// local client could ask the host to buffer without bound.
	maxLineBytes  = 64 * 1024
	maxClients    = 16
	maxExclusions = 2048
	maxProfileLen = 32
)

// The wire contract's error codes. A client switches on these, never on message
// text (docs/native/ipc-protocol.md).
const (
	codeBadRequest     = "bad-request"
	codeUnsupported    = "unsupported-version"
	codeUnknownMethod  = "unknown-method"
	codeInvalidParams  = "invalid-params"
	codeUnknownFlavor  = "unknown-flavor"
	codeUnknownAccent  = "unknown-accent"
	codeNotADomain     = "not-a-domain"
	codeTooManyClients = "too-many-clients"
	codeInternal       = "internal"
)

var (
	idRe     = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,64}$`)
	domainRe = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$`)
)

// accentNames mirrors native/build/build-css.mjs (ACCENTS): the 15 palette colours
// the collection lets a user select as @accent. Phase 15 promotes this list into
// native/shared/flavors.json so nothing restates it; until then the daemon asserts
// every name is a palette role at start-up instead of trusting the copy.
var accentNames = []string{
	"rosewater", "flamingo", "pink", "mauve", "red", "maroon", "peach", "yellow",
	"green", "teal", "sky", "sapphire", "blue", "lavender", "subtext0",
}

// Names is the validated vocabulary: the four flavours and the palette roles, both
// read from the generated native/shared/flavors.json (whose single source of truth
// is src/lib/palette.less).
type Names struct {
	mu      sync.RWMutex
	flavors []string
	roles   map[string]bool
}

type flavorsFile struct {
	Source  string                       `json:"source"`
	Flavors map[string]map[string]string `json:"flavors"`
}

func loadNames(path string) (*Names, error) {
	if path == "" {
		return nil, fmt.Errorf("--flavors is required: the daemon validates flavour and accent names against the generated palette")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("cannot read %s: %w", path, err)
	}
	var file flavorsFile
	if err := json.Unmarshal(raw, &file); err != nil {
		return nil, fmt.Errorf("%s is not valid JSON: %w", path, err)
	}
	if len(file.Flavors) == 0 {
		return nil, fmt.Errorf("%s declares no flavour", path)
	}
	names := &Names{roles: map[string]bool{}}
	for flavor, colors := range file.Flavors {
		names.flavors = append(names.flavors, flavor)
		for role := range colors {
			names.roles[role] = true
		}
	}
	sort.Strings(names.flavors)
	for _, accent := range accentNames {
		if !names.roles[accent] {
			return nil, fmt.Errorf("accent %q is not a palette role in %s", accent, path)
		}
	}
	return names, nil
}

func (n *Names) flavorsList() []string {
	n.mu.RLock()
	defer n.mu.RUnlock()
	return append([]string(nil), n.flavors...)
}

func (n *Names) hasFlavor(flavor string) bool {
	n.mu.RLock()
	defer n.mu.RUnlock()
	for _, name := range n.flavors {
		if name == flavor {
			return true
		}
	}
	return false
}

func (n *Names) hasAccent(accent string) bool {
	n.mu.RLock()
	defer n.mu.RUnlock()
	return n.roles[accent]
}

func (n *Names) isAccent(accent string) bool {
	for _, name := range accentNames {
		if name == accent {
			return true
		}
	}
	return false
}

// Check normalises a state read back from disk against the known vocabulary and
// reports what it had to change, so a stale or hand-edited file degrades into
// defaults instead of reaching the browser.
func (n *Names) Check(st State) (State, []string) {
	notes := []string{}
	if !n.hasFlavor(st.Theme.Flavor) {
		notes = append(notes, fmt.Sprintf("stored flavour %q is unknown; using %s", st.Theme.Flavor, defaultFlavor))
		st.Theme.Flavor = defaultFlavor
	}
	if !n.isAccent(st.Theme.Accent) {
		notes = append(notes, fmt.Sprintf("stored accent %q is not an accent; using %s", st.Theme.Accent, defaultAccent))
		st.Theme.Accent = defaultAccent
	}
	if st.Theme.Accent != "" && !n.hasAccent(st.Theme.Accent) {
		notes = append(notes, fmt.Sprintf("stored accent %q is not a palette role; using %s", st.Theme.Accent, defaultAccent))
		st.Theme.Accent = defaultAccent
	}
	if len(st.Exclusions) > maxExclusions {
		notes = append(notes, fmt.Sprintf("stored %d exclusions; keeping the first %d", len(st.Exclusions), maxExclusions))
		st.Exclusions = st.Exclusions[:maxExclusions]
	}
	return st, notes
}

// --- envelope -----------------------------------------------------------------

type Request struct {
	V      *int   `json:"v"`
	ID     string `json:"id"`
	Method string `json:"method"`
	// Source labels who asked, for `status` and the change log. It is never
	// trusted: an unknown label becomes "unknown".
	Source string          `json:"source"`
	Params json.RawMessage `json:"params"`
}

type ErrorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type Response struct {
	V      int        `json:"v"`
	ID     string     `json:"id"`
	OK     bool       `json:"ok"`
	Result any        `json:"result,omitempty"`
	Error  *ErrorBody `json:"error,omitempty"`
}

type Event struct {
	V          int    `json:"v"`
	Event      string `json:"event"`
	Source     string `json:"source"`
	Generation string `json:"generation"`
	Revision   uint64 `json:"revision"`
	State      *State `json:"state"`
}

type SetThemeParams struct {
	Flavor     *string `json:"flavor"`
	Accent     *string `json:"accent"`
	SquareUI   *bool   `json:"squareUI"`
	Typography *bool   `json:"typography"`
}

type DomainParams struct {
	Domain string `json:"domain"`
}

type SubscribeParams struct {
	Since   *uint64 `json:"since"`
	Role    string  `json:"role"`
	Profile string  `json:"profile"`
}

func newError(code, message string) *ErrorBody {
	return &ErrorBody{Code: code, Message: message}
}

func errorResponse(id, code, message string) *Response {
	return &Response{V: protocolVersion, ID: id, OK: false, Error: newError(code, message)}
}

func safeID(id string) string {
	if idRe.MatchString(id) {
		return id
	}
	return ""
}

// validDomain accepts the same shape the collection's routing table uses: a
// lowercase DNS name of at most 253 bytes with labels of at most 63, at least one
// dot. No wildcard, no scheme, no path, no port, no IP literal.
func validDomain(domain string) bool {
	return len(domain) <= 253 && domainRe.MatchString(domain)
}
