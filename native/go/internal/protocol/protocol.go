// Package protocol is the daemon's half of the wire contract in
// docs/native/ipc-protocol.md: the envelope, the six methods, the error codes and
// every limit a request is held to. The daemon validates before it can change
// anything, so this package is also the reason an invalid request cannot move the
// revision.
package protocol

import (
	"encoding/json"
	"fmt"
	"regexp"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/config"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/state"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/version"
)

// Version is the wire version this binary speaks. It is not the binary's version:
// `status` reports both, and a client compares `v`.
const Version = version.Protocol

const (
	// MaxLineBytes caps one newline-delimited request. A longer line is refused and
	// the connection is closed, so a client cannot make the daemon buffer without
	// bound.
	MaxLineBytes = 64 << 10
	// MaxExclusions bounds the persisted exclusion list.
	MaxExclusions = 2048
	// MaxProfileLen bounds the opaque profile identity a host reports.
	MaxProfileLen = 32
	// SubscribeEventBuffer is what a subscriber's writer keeps: one unsent event, so a
	// newer revision supersedes one that has not been written yet.
	SubscribeEventBuffer = 1
)

// Wire error codes. A client switches on these and never on message text.
const (
	CodeBadRequest         = "bad-request"
	CodeUnsupportedVersion = "unsupported-version"
	CodeUnknownMethod      = "unknown-method"
	CodeInvalidParams      = "invalid-params"
	CodeUnknownFlavor      = "unknown-flavor"
	CodeUnknownAccent      = "unknown-accent"
	CodeNotADomain         = "not-a-domain"
	CodeTooManyClients     = "too-many-clients"
	CodeInternal           = "internal"
)

// Methods the daemon implements. The order is the documentation's.
const (
	MethodGetState      = "get-state"
	MethodStatus        = "status"
	MethodSetTheme      = "set-theme"
	MethodSubscribe     = "subscribe"
	MethodExcludeDomain = "exclude-domain"
	MethodIncludeDomain = "include-domain"
)

// Event names the daemon emits.
const EventState = "state"

// Sources label who asked. They are recorded in the state's updatedBy and never
// trusted: anything else becomes SourceUnknown.
const (
	SourceCLI     = "cli"
	SourceHost    = "host"
	SourceSystem  = "system"
	SourceUnknown = "unknown"
)

// Error is both a Go error and the wire object, so a handler can return one and the
// writer can serialize it unchanged.
type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

// Errorf builds a wire error with a formatted message.
func Errorf(code, format string, args ...any) *Error {
	return &Error{Code: code, Message: fmt.Sprintf(format, args...)}
}

// SourceOf validates the source label of a request.
func SourceOf(requested string) string {
	switch requested {
	case SourceCLI, SourceHost, SourceSystem:
		return requested
	default:
		return SourceUnknown
	}
}

// --- envelope -----------------------------------------------------------------

// Request is one line from a client.
type Request struct {
	Version *int            `json:"v"`
	ID      string          `json:"id"`
	Method  string          `json:"method"`
	Source  string          `json:"source"`
	Params  json.RawMessage `json:"params"`
}

// Response answers exactly one request and echoes its id.
type Response struct {
	Version int    `json:"v"`
	ID      string `json:"id"`
	OK      bool   `json:"ok"`
	Result  any    `json:"result,omitempty"`
	Error   *Error `json:"error,omitempty"`
}

// StateView is the state a client applies: the persisted selection plus the policy the
// daemon merged from config.json. The two travel together so the terminal and the
// browser can never disagree about what may be themed.
type StateView struct {
	Generation string         `json:"generation"`
	Revision   uint64         `json:"revision"`
	State      *state.State   `json:"state"`
	Policy     *config.Policy `json:"policy,omitempty"`
}

// Event is an unsolicited state push to a subscriber. It carries no id: it answers
// nothing.
type Event struct {
	Version int    `json:"v"`
	Event   string `json:"event"`
	Source  string `json:"source"`
	StateView
}

// SubscribeResult answers a subscribe request: the current state, whether the caller
// has to re-apply everything, and the role the connection was labelled with.
type SubscribeResult struct {
	StateView
	Resynced bool   `json:"resynced"`
	Role     string `json:"role"`
}

// StatusResult is the daemon's own report: counts and paths, never a URL or a profile
// path.
type StatusResult struct {
	Daemon          string   `json:"daemon"`
	Version         string   `json:"version"`
	Build           string   `json:"build"`
	Protocol        int      `json:"protocol"`
	Generation      string   `json:"generation"`
	Revision        uint64   `json:"revision"`
	UpdatedAt       string   `json:"updatedAt,omitempty"`
	UpdatedBy       string   `json:"updatedBy,omitempty"`
	Clients         int      `json:"clients"`
	Subscribers     int      `json:"subscribers"`
	MaxClients      int      `json:"maxClients"`
	UptimeMs        int64    `json:"uptimeMs"`
	Socket          string   `json:"socket"`
	SocketActivated bool     `json:"socketActivated"`
	StateFile       string   `json:"stateFile"`
	ConfigFile      string   `json:"configFile"`
	ConfigLoaded    bool     `json:"configLoaded"`
	LogLevel        string   `json:"logLevel"`
	IdleExitMs      int      `json:"idleExitMs"`
	Flavors         []string `json:"flavors"`
	Accents         []string `json:"accents"`
}

// ExclusionsResult answers an exclusion change.
type ExclusionsResult struct {
	Generation string   `json:"generation"`
	Revision   uint64   `json:"revision"`
	Exclusions []string `json:"exclusions"`
}

// --- parameters ---------------------------------------------------------------

// SetThemeParams is a patch over the appearance group. A field that is absent is left
// alone; a patch with no field at all is refused.
type SetThemeParams struct {
	Flavor     *string `json:"flavor,omitempty"`
	Accent     *string `json:"accent,omitempty"`
	SquareUI   *bool   `json:"squareUI,omitempty"`
	Typography *bool   `json:"typography,omitempty"`
}

// DomainParams is one domain to exclude or include.
type DomainParams struct {
	Domain string `json:"domain"`
}

// SubscribeParams labels a subscription and asks for a resync when the caller already
// knows which revision it has.
type SubscribeParams struct {
	Since   *uint64 `json:"since,omitempty"`
	Role    string  `json:"role,omitempty"`
	Profile string  `json:"profile,omitempty"`
	// Origin is reserved for the one-shot migration of a Phase 13 profile's stored
	// selection (docs/native/state-management.md §9).
	Origin string `json:"origin,omitempty"`
}

// --- validation ---------------------------------------------------------------

var (
	idRe     = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,64}$`)
	domainRe = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$`)
)

// ValidID is the request id grammar: short, printable and safe to echo.
func ValidID(id string) bool { return idRe.MatchString(id) }

// SafeID echoes an id only when it matches the grammar; a refused request therefore
// cannot inject text back into a client's parser.
func SafeID(id string) string {
	if ValidID(id) {
		return id
	}
	return ""
}

// ValidDomain accepts the shape the collection's routing table uses: a lowercase DNS
// name of at most 253 bytes, labels of at most 63, at least one dot. No wildcard, no
// scheme, no path, no port, no IP literal.
func ValidDomain(domain string) bool {
	return len(domain) <= 253 && domainRe.MatchString(domain)
}

// Parse turns one line into a request, refusing anything this daemon does not speak.
//
// A refused request still comes back with its envelope when the envelope was readable,
// so a client that speaks another version can match the refusal to the call it made
// instead of waiting for a reply that never arrives. The id is echoed through SafeID,
// so an unusable id cannot be reflected.
func Parse(line []byte) (*Request, *Error) {
	var request Request
	if err := json.Unmarshal(line, &request); err != nil {
		return nil, Errorf(CodeBadRequest, "request must be a JSON object")
	}
	if request.Version == nil {
		return &request, Errorf(CodeUnsupportedVersion, "request carries no protocol version; this daemon speaks %d", Version)
	}
	if *request.Version != Version {
		return &request, Errorf(CodeUnsupportedVersion, "protocol version %d is not supported; this daemon speaks %d", *request.Version, Version)
	}
	if !ValidID(request.ID) {
		return nil, Errorf(CodeBadRequest, "id must match %s", idRe.String())
	}
	return &request, nil
}

// DecodeParams decodes a request's parameters into the method's own struct.
func (r *Request) DecodeParams(out any) *Error {
	if len(r.Params) == 0 {
		return nil
	}
	if err := json.Unmarshal(r.Params, out); err != nil {
		return Errorf(CodeInvalidParams, "params do not match %s: %v", r.Method, err)
	}
	return nil
}

// Methods lists what this daemon implements, for `--help` and for a client's own
// validation.
func Methods() []string {
	return []string{MethodGetState, MethodStatus, MethodSetTheme, MethodSubscribe, MethodExcludeDomain, MethodIncludeDomain}
}
