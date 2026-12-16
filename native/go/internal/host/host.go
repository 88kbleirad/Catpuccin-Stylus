package host

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/client"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/config"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/protocol"
)

// Options configures one host process.
type Options struct {
	// DaemonSocket is the control socket of the state authority.
	DaemonSocket string
	// DataDir holds routing.json, generic.json and generated/<flavor>/<slug>.css.
	DataDir string
	Logger  *slog.Logger
	// Debug enables the test-only bridge the Phase 13 gates speak, and the forwarding of
	// debug-* messages to the extension. A shipped host leaves both off.
	Debug       bool
	DebugSocket string
	// Profile is an opaque label for `status`; the host cannot see a Firefox profile.
	Profile string
	// In/Out are the native messaging streams (os.Stdin/os.Stdout in production).
	In  io.Reader
	Out io.Writer
	// PushTimeout bounds one round trip to the extension, CallTimeout one to the daemon.
	PushTimeout time.Duration
	CallTimeout time.Duration
}

// Host is one process bridging one browser to one daemon.
type Host struct {
	options Options
	logger  *slog.Logger
	ctx     context.Context

	writeMu sync.Mutex

	mu      sync.Mutex
	pending map[string]chan message
	latest  protocol.StateView
	applied *protocol.StateView
	// exclusions is what the extension currently knows, seeded from its hello and
	// reconciled against the daemon on every push.
	exclusions []string

	requestSeq atomic.Uint64
	ready      chan struct{}
	readyOnce  sync.Once
	// work is the ordered queue of commands. The frame reader must never run one itself:
	// the reply to a command arrives as another frame on the same stream, so a reader that
	// blocked here would be waiting for a reply it is the only one able to deliver.
	work chan func()
	// finished is closed when the frame reader stops, and drained when the worker has
	// answered everything that was already queued: a browser that quits right after a
	// command must still get that command's answer.
	finished chan struct{}
	drained  chan struct{}
	// applyMu serialises pushes so a slow stylesheet injection cannot be overtaken by a
	// newer revision and end up painting the older one last.
	applyMu sync.Mutex
}

// Run bridges the extension on In/Out to the daemon at DaemonSocket until the port
// closes (stdin EOF, which is what Firefox does when the browser goes away) or ctx is
// cancelled (a unit stop).
func Run(ctx context.Context, options Options) error {
	options = withDefaults(options)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	bridge := &Host{
		options:  options,
		logger:   options.Logger,
		ctx:      ctx,
		pending:  map[string]chan message{},
		ready:    make(chan struct{}),
		work:     make(chan func(), 64),
		finished: make(chan struct{}),
		drained:  make(chan struct{}),
	}

	// One worker keeps commands in the order the extension sent them, while the reader
	// stays free to deliver the replies they wait for.
	go bridge.workLoop(ctx)
	go bridge.watchDaemon(ctx)
	if debugAvailable && options.Debug {
		go bridge.serveDebug(ctx)
	}
	// A cancelled context must not leave the host blocked on a frame the browser will
	// never send.
	go func() {
		<-ctx.Done()
		if closer, ok := options.In.(io.Closer); ok {
			_ = closer.Close()
		}
	}()

	err := bridge.readFrames()
	close(bridge.finished)
	// Firefox can close the port immediately after sending a command, so an EOF drains the
	// queue before the host goes. A cancelled context is the opposite request — a stop —
	// and must not wait for anything.
	if bridge.ctx.Err() == nil {
		select {
		case <-bridge.drained:
		case <-time.After(bridge.options.PushTimeout):
			bridge.logger.Warn("gave up waiting for the last commands to be answered")
		}
	}
	return err
}

// workLoop runs queued commands in order and, once the reader has stopped, drains what is
// left before closing drained.
func (h *Host) workLoop(ctx context.Context) {
	for {
		select {
		case job := <-h.work:
			job()
		case <-h.finished:
			for {
				select {
				case job := <-h.work:
					job()
				default:
					close(h.drained)
					return
				}
			}
		case <-ctx.Done():
			return
		}
	}
}

func withDefaults(options Options) Options {
	if options.Logger == nil {
		options.Logger = slog.Default()
	}
	if options.In == nil {
		options.In = os.Stdin
	}
	if options.Out == nil {
		options.Out = os.Stdout
	}
	if options.PushTimeout <= 0 {
		options.PushTimeout = 20 * time.Second
	}
	if options.CallTimeout <= 0 {
		options.CallTimeout = 10 * time.Second
	}
	if options.Profile == "" {
		options.Profile = fmt.Sprintf("host-%d", os.Getpid())
	}
	return options
}

// --- the extension side -------------------------------------------------------

// readFrames is the host's lifetime: one frame at a time, in order, until the port goes.
func (h *Host) readFrames() error {
	for {
		payload, err := ReadFrame(h.options.In)
		if err != nil {
			if errors.Is(err, io.EOF) {
				h.logger.Info("the extension closed the port; exiting")
				return nil
			}
			if h.ctx.Err() != nil {
				return nil
			}
			// A framing error leaves the stream aligned at an unknown place, so the host
			// cannot continue: it says why on stderr and exits, and Firefox restarts it on
			// the next connection.
			return err
		}
		if h.ctx.Err() != nil {
			return nil
		}
		h.handle(payload, h.respondFrame)
	}
}

// handle turns one message into either a reply to a pending request or a queued
// command. It never runs the command itself: see the comment on Host.work.
func (h *Host) handle(payload []byte, respond func(message)) {
	incoming, err := decodeMessage(payload)
	if err != nil {
		h.logger.Warn("refused a message from the extension", "error", err)
		// Even a refusal must use the worker: writing here can block on stdout
		// while the extension is sending an acknowledgement on stdin. The reader
		// must stay free to settle that acknowledgement and release the writer.
		select {
		case h.work <- func() { respond(errorMessage(err.Error())) }:
		case <-h.ctx.Done():
		}
		return
	}
	if request, ok := incoming["request"]; ok {
		// Every reply echoes the request it answers. The extension matches a reply to the call
		// it made with that id — css-for is the one request that travels the other way — and a
		// reply without it would be read as an unsolicited message instead.
		answer := respond
		respond = func(out message) {
			if _, set := out["request"]; !set {
				out["request"] = request
			}
			answer(out)
		}
		if h.settle(request, incoming) {
			return
		}
	}
	select {
	case h.work <- func() { h.dispatch(incoming, respond) }:
	case <-h.ctx.Done():
	}
}

// dispatch is shared by the native messaging stream and the debug bridge, so a command
// behaves the same however it arrived.
func (h *Host) dispatch(incoming message, respond func(message)) {
	kind, _ := messageType(incoming)
	switch kind {
	case MessageHello:
		flavor, _ := stringField(incoming, "flavor")
		first := h.markReady(stringSlice(incoming["exclusions"]))
		h.logger.Info("the extension is up", "flavor", flavor, "first", first)
		if !first {
			// The extension was reloaded while the host kept its subscription: repaint from
			// the state we already hold.
			go func() {
				if err := h.pushState(h.current(), true, true); err != nil {
					h.logger.Error("cannot repaint after the extension restarted", "error", err)
				}
			}()
		}

	case MessageSetTheme:
		flavor, ok := stringField(incoming, "flavor")
		if !ok {
			respond(errorMessage("set-theme needs a flavour"))
			return
		}
		var view protocol.StateView
		if err := h.callDaemon(protocol.MethodSetTheme, protocol.SetThemeParams{Flavor: &flavor}, &view); err != nil {
			h.logger.Warn("the daemon refused the theme", "error", err, "flavor", flavor)
			respond(errorMessage(err.Error()))
			return
		}
		// The extension owns the Theme API and the window count, so the visitor's
		// acknowledgement comes from it, not from the host.
		reply, err := h.ask(message{"type": MessageSetTheme, "flavor": flavor})
		if err != nil {
			respond(errorMessage(err.Error()))
			return
		}
		respond(reply)

	case MessageGetState:
		view := h.current()
		if view.State == nil {
			respond(errorMessage("the daemon has not reported a state yet"))
			return
		}
		respond(message{
			"type":       MessageState,
			"flavor":     view.State.Theme.Flavor,
			"accent":     view.State.Theme.Accent,
			"exclusions": view.State.Exclusions,
			"generation": view.Generation,
			"revision":   view.Revision,
		})

	case MessageSetExclusion, MessageRemoveExclusion:
		domain, ok := stringField(incoming, "domain")
		if !ok {
			respond(errorMessage(kind + " needs a domain"))
			return
		}
		method := protocol.MethodIncludeDomain
		if kind == MessageSetExclusion {
			method = protocol.MethodExcludeDomain
		}
		var result protocol.ExclusionsResult
		if err := h.callDaemon(method, protocol.DomainParams{Domain: domain}, &result); err != nil {
			respond(errorMessage(err.Error()))
			return
		}
		respond(message{"type": MessageAck, "exclusions": result.Exclusions, "revision": result.Revision})

	case "push-css":
		if !debugAvailable || !h.options.Debug {
			respond(errorMessage("debug messages are disabled"))
			return
		}
		// The debug hook the Phase 13 gates speak, kept faithful to the real path: a push
		// reconciles the exclusions the extension holds and only then offers the sheets, so
		// a gate never measures a page against a decision the extension has not heard yet.
		view := h.current()
		if view.State != nil {
			if err := h.syncExclusions(view.State.Exclusions); err != nil {
				respond(errorMessage(err.Error()))
				return
			}
		}
		flavor, _ := stringField(incoming, "flavor")
		if flavor == "" && view.State != nil {
			flavor = view.State.Theme.Flavor
		}
		payload, err := h.injectPayload(flavor, view, false)
		if err != nil {
			respond(errorMessage(err.Error()))
			return
		}
		reply, err := h.ask(payload)
		if err != nil {
			respond(errorMessage(err.Error()))
			return
		}
		respond(reply)

	case MessageCSSFor:
		// The extension asks for one compiled sheet to remove a stylesheet it inserted
		// before its background context went away: the sheet is a pure function of the
		// installed collection, so the host rebuilds it from disk rather than keeping a
		// history it would have to police.
		flavor, _ := stringField(incoming, "flavor")
		slug, _ := stringField(incoming, "slug")
		css, err := h.sheetFor(flavor, slug)
		if err != nil {
			respond(errorMessage(err.Error()))
			return
		}
		respond(message{"type": MessageCSS, "flavor": flavor, "slug": slug, "css": css})

	default:
		if strings.HasPrefix(kind, DebugPrefix) {
			if !debugAvailable || !h.options.Debug {
				respond(errorMessage("debug messages are disabled; start the host with --allow-debug"))
				return
			}
			reply, err := h.ask(incoming)
			if err != nil {
				respond(errorMessage(err.Error()))
				return
			}
			respond(reply)
			return
		}
		respond(errorMessage("unknown message type " + kind))
	}
}

func (h *Host) respondFrame(reply message) {
	payload, err := json.Marshal(reply)
	if err == nil {
		err = h.writeFrame(payload)
	}
	if err != nil {
		h.logger.Error("cannot answer the extension", "error", err)
	}
}

func (h *Host) writeFrame(payload []byte) error {
	h.writeMu.Lock()
	defer h.writeMu.Unlock()
	return WriteFrame(h.options.Out, payload)
}

// ask sends one message to the extension and waits for its reply. The request id is the
// host's, so a reply can never be mistaken for an answer to a later question.
func (h *Host) ask(outgoing message) (message, error) {
	id := h.requestSeq.Add(1)
	outgoing["request"] = id
	waiter := make(chan message, 1)
	key := fmt.Sprint(id)
	h.mu.Lock()
	h.pending[key] = waiter
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		delete(h.pending, key)
		h.mu.Unlock()
	}()

	payload, err := json.Marshal(outgoing)
	if err != nil {
		return nil, err
	}
	if err := h.writeFrame(payload); err != nil {
		return nil, err
	}

	kind, _ := messageType(outgoing)
	timer := time.NewTimer(h.options.PushTimeout)
	defer timer.Stop()
	select {
	case reply := <-waiter:
		return reply, nil
	case <-timer.C:
		return nil, fmt.Errorf("the extension did not answer %s within %s", kind, h.options.PushTimeout)
	case <-h.ctx.Done():
		return nil, h.ctx.Err()
	}
}

func (h *Host) settle(request any, reply message) bool {
	key := fmt.Sprint(request)
	h.mu.Lock()
	waiter, ok := h.pending[key]
	h.mu.Unlock()
	if !ok {
		return false
	}
	delete(reply, "request")
	select {
	case waiter <- reply:
	default:
	}
	return true
}

// --- the daemon side ----------------------------------------------------------

// watchDaemon keeps one subscription alive. Reconnection, backoff and resync are the
// client library's (Phase 15), so a daemon that exits on its idle window is not an
// event the host has to handle itself.
func (h *Host) watchDaemon(ctx context.Context) {
	watcher := client.NewWatcher(client.WatchOptions{
		Socket:     h.options.DaemonSocket,
		Source:     protocol.SourceHost,
		Role:       protocol.SourceHost,
		Profile:    h.options.Profile,
		Logger:     h.options.Logger,
		Backoff:    time.Second,
		MaxBackoff: 15 * time.Second,
	})
	if err := watcher.Watch(ctx, h.apply); err != nil && !errors.Is(err, context.Canceled) {
		h.logger.Error("the subscription ended", "error", err)
	}
}

// apply is what a state change does: remember it, and push it to the extension once the
// extension has said hello.
func (h *Host) apply(view protocol.StateView, resynced bool, source string) {
	if view.State == nil {
		return
	}
	h.mu.Lock()
	h.latest = view
	h.mu.Unlock()

	select {
	case <-h.ready:
	case <-h.ctx.Done():
		return
	}
	if err := h.pushState(view, resynced, false); err != nil {
		h.logger.Error("cannot push the state to the extension", "error", err, "revision", view.Revision, "resynced", resynced)
	}
}

// pushState is the one path that paints: exclusions, then the stylesheets, then the
// chrome. It is idempotent — the extension skips a sheet it already has — so a resync
// after a daemon restart costs one no-op round trip per step. resynced is passed on to
// the extension, which must re-derive what each tab carries instead of trusting its
// own bookkeeping.
func (h *Host) pushState(view protocol.StateView, resynced bool, force bool) error {
	if view.State == nil {
		return nil
	}
	h.applyMu.Lock()
	defer h.applyMu.Unlock()

	if !force {
		h.mu.Lock()
		applied := h.applied
		h.mu.Unlock()
		if applied != nil && applied.Generation == view.Generation && applied.Revision == view.Revision &&
			((applied.Policy == nil && view.Policy == nil) || (applied.Policy != nil && view.Policy != nil && *applied.Policy == *view.Policy)) {
			return nil
		}
	}

	state := view.State
	if err := h.syncExclusions(state.Exclusions); err != nil {
		return err
	}
	payload, err := h.injectPayload(state.Theme.Flavor, view, resynced)
	if err != nil {
		return err
	}
	if _, err := h.ask(payload); err != nil {
		return err
	}
	if _, err := h.ask(message{"type": MessageSetTheme, "flavor": state.Theme.Flavor}); err != nil {
		return err
	}

	h.mu.Lock()
	applied := view
	h.applied = &applied
	h.mu.Unlock()
	h.logger.Info("applied",
		"revision", view.Revision,
		"flavor", state.Theme.Flavor,
		"accent", state.Theme.Accent,
		"exclusions", len(state.Exclusions),
	)
	return nil
}

// syncExclusions reconciles the extension's per-tab decision with the daemon's list: a
// domain the daemon excludes and the extension does not know about is added, one the
// daemon dropped is removed.
func (h *Host) syncExclusions(wanted []string) error {
	h.mu.Lock()
	known := append([]string{}, h.exclusions...)
	h.mu.Unlock()

	have := map[string]bool{}
	for _, domain := range known {
		have[domain] = true
	}
	want := map[string]bool{}
	for _, domain := range wanted {
		want[domain] = true
		if have[domain] {
			continue
		}
		if _, err := h.ask(message{"type": MessageSetExclusion, "domain": domain}); err != nil {
			return err
		}
	}
	for _, domain := range known {
		if want[domain] {
			continue
		}
		if _, err := h.ask(message{"type": MessageRemoveExclusion, "domain": domain}); err != nil {
			return err
		}
	}
	h.mu.Lock()
	h.exclusions = append([]string{}, wanted...)
	h.mu.Unlock()
	return nil
}

// injectPayload compiles nothing: it hands the extension the stylesheets the build
// produced, filtered by the policy the daemon broadcast.
//
// It also hands over what the extension cannot see: which adapters are experimental, the
// domains every adapter in the routing table covers (so the generic fallback can be
// refused where a dedicated adapter exists even when the policy kept that adapter out of
// the payload), and the (generation, revision) pair the sheets belong to.
func (h *Host) injectPayload(flavor string, view protocol.StateView, resynced bool) (message, error) {
	if flavor == "" {
		return nil, errors.New("no flavour to inject")
	}
	raw, err := os.ReadFile(filepath.Join(h.options.DataDir, "routing.json"))
	if err != nil {
		return nil, fmt.Errorf("cannot read the routing table: %w", err)
	}
	var routing struct {
		Adapters []struct {
			Slug    string   `json:"slug"`
			Domains []string `json:"domains"`
			Status  string   `json:"status"`
		} `json:"adapters"`
	}
	if err := json.Unmarshal(raw, &routing); err != nil {
		return nil, fmt.Errorf("the routing table is not valid JSON: %w", err)
	}

	policy := view.Policy
	experimentalAllowed := policy == nil || policy.ExperimentalAdapters != config.ExperimentalDeny
	genericAllowed := policy == nil || policy.GenericFallback != config.FallbackOff

	adapters := make([]message, 0, len(routing.Adapters))
	// covered is every domain the routing table names, whatever the policy did with the
	// adapter: it is what tells the extension that a generic fallback must not apply.
	covered := make([]string, 0, len(routing.Adapters))
	skipped := 0
	for _, entry := range routing.Adapters {
		covered = append(covered, entry.Domains...)
		if entry.Status == "experimental" && !experimentalAllowed {
			skipped++
			continue
		}
		css, err := os.ReadFile(filepath.Join(h.options.DataDir, "generated", flavor, entry.Slug+".css"))
		if err != nil {
			// A slug the build has not compiled for this flavour is not offered; that is
			// the same rule the PoC used.
			continue
		}
		adapters = append(adapters, message{"slug": entry.Slug, "domains": entry.Domains, "status": entry.Status, "css": string(css)})
	}
	if skipped > 0 && policy != nil {
		h.logger.Info("the policy keeps experimental adapters out", "skipped", skipped, "policy", policy.ExperimentalAdapters)
	}

	payload := message{
		"type":       MessageInjectCSS,
		"flavor":     flavor,
		"generation": view.Generation,
		"revision":   view.Revision,
		"resynced":   resynced,
		"adapters":   adapters,
		"covered":    covered,
	}
	if policy != nil {
		payload["policy"] = message{
			"genericFallback":      policy.GenericFallback,
			"experimentalAdapters": policy.ExperimentalAdapters,
		}
	}
	if genericAllowed {
		if css, err := os.ReadFile(filepath.Join(h.options.DataDir, "generated", flavor, "generic.css")); err == nil {
			domains := []string{}
			if meta, err := os.ReadFile(filepath.Join(h.options.DataDir, "generic.json")); err == nil {
				var parsed struct {
					Domains []string `json:"domains"`
				}
				if json.Unmarshal(meta, &parsed) == nil {
					domains = parsed.Domains
				}
			}
			payload["generic"] = message{"domains": domains, "css": string(css)}
		}
	}
	if len(adapters) == 0 {
		if _, ok := payload["generic"]; !ok {
			return nil, fmt.Errorf("no compiled stylesheet for flavour %q in %s", flavor, h.options.DataDir)
		}
	}
	return payload, nil
}

// sheetFor reads one compiled stylesheet off disk. It serves the extension's css-for
// request, which exists because a sheet is inserted by exact bytes and removed by exact
// bytes: a background context that was suspended no longer holds the bytes it inserted,
// while the file it came from is still on disk under the same name.
func (h *Host) sheetFor(flavor, slug string) (string, error) {
	for _, part := range []string{flavor, slug} {
		if !sheetName.MatchString(part) {
			return "", fmt.Errorf("not a sheet name: %q", part)
		}
	}
	css, err := os.ReadFile(filepath.Join(h.options.DataDir, "generated", flavor, slug+".css"))
	if err != nil {
		return "", fmt.Errorf("no compiled stylesheet %s.css for flavour %q in %s", slug, flavor, h.options.DataDir)
	}
	return string(css), nil
}

// sheetName is the shape of a flavour or a slug the build produces: a lowercase DNS-ish
// name. It is what keeps a css-for request from naming a file outside generated/.
var sheetName = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]*$`)

// --- helpers ------------------------------------------------------------------

func (h *Host) markReady(seed []string) bool {
	h.mu.Lock()
	if h.exclusions == nil {
		h.exclusions = append([]string{}, seed...)
	}
	first := h.applied == nil
	h.mu.Unlock()
	h.readyOnce.Do(func() { close(h.ready) })
	return first
}

func (h *Host) current() protocol.StateView {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.latest
}

func (h *Host) callDaemon(method string, params any, out any) error {
	ctx, cancel := context.WithTimeout(h.ctx, h.options.CallTimeout)
	defer cancel()
	connection, err := client.Dial(ctx, client.Options{Socket: h.options.DaemonSocket, Source: protocol.SourceHost, Logger: h.logger})
	if err != nil {
		return fmt.Errorf("the daemon is not reachable: %w", err)
	}
	defer connection.Close()
	return connection.Call(ctx, method, params, out)
}

func stringSlice(raw any) []string {
	values, ok := raw.([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(values))
	for _, value := range values {
		if text, ok := value.(string); ok {
			out = append(out, text)
		}
	}
	return out
}
