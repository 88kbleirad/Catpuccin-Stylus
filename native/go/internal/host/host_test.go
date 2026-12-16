package host

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/client"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/config"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/daemon"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/protocol"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/state"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/vocabulary"
)

const generated = "../../../shared/flavors.json"

func quiet() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

// shortTempDir keeps the socket path under the kernel's 108-byte limit: t.TempDir() is
// as long as the test's name, and a Unix socket path that long cannot be bound at all.
func shortTempDir(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "catp-")
	if err != nil {
		return t.TempDir()
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	return dir
}

// --- fixtures -----------------------------------------------------------------

// stageData writes the smallest data directory the host can work from: a routing table
// with one supported and one experimental adapter, and a compiled sheet per flavour.
func stageData(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	routing := `{"adapters":[
		{"slug":"supported.example","domains":["supported.example"],"status":"supported"},
		{"slug":"experimental.example","domains":["experimental.example"],"status":"experimental"}
	]}`
	if err := os.WriteFile(filepath.Join(dir, "routing.json"), []byte(routing), 0o600); err != nil {
		t.Fatalf("routing: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "generic.json"), []byte(`{"domains":["generic.example"]}`), 0o600); err != nil {
		t.Fatalf("generic.json: %v", err)
	}
	for _, flavor := range []string{"latte", "frappe", "macchiato", "mocha"} {
		flavorDir := filepath.Join(dir, "generated", flavor)
		if err := os.MkdirAll(flavorDir, 0o700); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		for _, name := range []string{"supported.example", "experimental.example", "generic"} {
			css := fmt.Sprintf("/* %s %s */\nbody { background: #111111 !important }\n", flavor, name)
			if err := os.WriteFile(filepath.Join(flavorDir, name+".css"), []byte(css), 0o600); err != nil {
				t.Fatalf("css: %v", err)
			}
		}
	}
	return dir
}

// startDaemon runs the real state authority on a temporary socket.
func startDaemon(t *testing.T) (state.Paths, func()) {
	t.Helper()
	voc, err := vocabulary.Load(generated)
	if err != nil {
		t.Fatalf("vocabulary: %v", err)
	}
	root := shortTempDir(t)
	paths, _ := state.ResolvePaths(state.Overrides{
		Config: filepath.Join(root, "config", "config.json"),
		State:  filepath.Join(root, "state", "state.json"),
		Data:   filepath.Join(root, "data"),
		Socket: filepath.Join(root, "run", "control.sock"),
	})
	instance, err := daemon.New(daemon.Options{Paths: paths, Vocabulary: voc, Config: config.Default(), Logger: quiet()})
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- instance.Run(ctx) }()
	deadline := time.Now().Add(5 * time.Second)
	for {
		if connection, err := client.Dial(context.Background(), client.Options{Socket: paths.Socket, Logger: quiet()}); err == nil {
			connection.Close()
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the daemon never started on %s", paths.Socket)
		}
		select {
		case err := <-done:
			t.Fatalf("the daemon stopped before it served anybody: %v", err)
		default:
		}
		time.Sleep(5 * time.Millisecond)
	}
	stopped := false
	return paths, func() {
		if stopped {
			return
		}
		stopped = true
		cancel()
		select {
		case err := <-done:
			if err != nil {
				t.Errorf("daemon stopped with an error: %v", err)
			}
		case <-time.After(5 * time.Second):
			t.Error("the daemon did not stop")
		}
	}
}

// fakeExtension plays the browser: it reads the host's frames, records them, and answers
// the ones that carry a request, exactly like the real background page.
type fakeExtension struct {
	// in is what the extension writes, out is what it reads; hostIn and hostOut are the
	// two ends the Host was given.
	in      *io.PipeWriter
	out     *io.PipeReader
	hostIn  io.Reader
	hostOut io.Writer
	mu      sync.Mutex

	frames     []message
	exclusions []string
	windows    int
	debugValue any
	arrived    chan message
	broken     error
}

func newFakeExtension() *fakeExtension {
	hostIn, extensionWrites := io.Pipe()
	extensionReads, hostOut := io.Pipe()
	return &fakeExtension{
		in:      extensionWrites,
		out:     extensionReads,
		hostIn:  hostIn,
		hostOut: hostOut,
		windows: 1,
		arrived: make(chan message, 128),
	}
}

func (f *fakeExtension) send(payload message) error {
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	return WriteFrame(f.in, raw)
}

func (f *fakeExtension) sendRaw(payload []byte) error { return WriteFrame(f.in, payload) }

// pump runs in a goroutine for the life of the test.
func (f *fakeExtension) pump(t *testing.T) {
	for {
		payload, err := ReadFrame(f.out)
		if err != nil {
			if !errors.Is(err, io.ErrClosedPipe) && !errors.Is(err, io.EOF) {
				f.mu.Lock()
				f.broken = err
				f.mu.Unlock()
			}
			close(f.arrived)
			return
		}
		var incoming message
		if err := json.Unmarshal(payload, &incoming); err != nil {
			f.mu.Lock()
			f.broken = err
			f.mu.Unlock()
			continue
		}
		f.mu.Lock()
		f.frames = append(f.frames, incoming)
		f.mu.Unlock()
		f.arrived <- incoming
		if request, ok := incoming["request"]; ok {
			_ = f.send(f.answer(incoming, request))
		}
	}
}

// hostIn/hostOut are the two ends the Host reads and writes (the extension's view).
func (f *fakeExtension) answer(incoming message, request any) message {
	kind, _ := messageType(incoming)
	reply := message{"type": MessageAck, "request": request}
	switch kind {
	case MessageInjectCSS:
		reply["flavor"] = incoming["flavor"]
		if adapters, ok := incoming["adapters"].([]any); ok {
			reply["styles"] = len(adapters)
		}
		reply["tabs"] = []any{}
	case MessageSetTheme:
		reply["flavor"] = incoming["flavor"]
		f.mu.Lock()
		reply["windows"] = f.windows
		f.mu.Unlock()
	case MessageSetExclusion:
		f.mu.Lock()
		f.exclusions = append(f.exclusions, fmt.Sprint(incoming["domain"]))
		reply["exclusions"] = append([]string{}, f.exclusions...)
		f.mu.Unlock()
	case MessageRemoveExclusion:
		domain := fmt.Sprint(incoming["domain"])
		f.mu.Lock()
		kept := []string{}
		for _, existing := range f.exclusions {
			if existing != domain {
				kept = append(kept, existing)
			}
		}
		f.exclusions = kept
		reply["exclusions"] = append([]string{}, f.exclusions...)
		f.mu.Unlock()
	case "debug-eval":
		f.mu.Lock()
		value := f.debugValue
		f.mu.Unlock()
		reply = message{"type": "debug", "request": request, "result": []any{value}}
	default:
		reply = message{"type": MessageError, "request": request, "reason": "unknown " + kind}
	}
	return reply
}

func (f *fakeExtension) next(t *testing.T, timeout time.Duration) (message, bool) {
	t.Helper()
	select {
	case incoming, ok := <-f.arrived:
		return incoming, ok
	case <-time.After(timeout):
		return nil, false
	}
}

// waitFor consumes frames until one of the wanted type arrives.
func (f *fakeExtension) waitFor(t *testing.T, kind string, timeout time.Duration) message {
	t.Helper()
	deadline := time.After(timeout)
	for {
		select {
		case incoming, ok := <-f.arrived:
			if !ok {
				t.Fatalf("the host closed the stream while waiting for %s", kind)
			}
			if name, _ := messageType(incoming); name == kind {
				return incoming
			}
		case <-deadline:
			t.Fatalf("no %s frame arrived within %s", kind, timeout)
		}
	}
}

func framesOfType(frames []message, kind string) []message {
	found := []message{}
	for _, frame := range frames {
		if name, _ := messageType(frame); name == kind {
			found = append(found, frame)
		}
	}
	return found
}

func (f *fakeExtension) snapshot() []message {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]message{}, f.frames...)
}

// startHost wires one host to the fake extension and returns a stop function.
func startHost(t *testing.T, daemonSocket, dataDir string, tweak ...func(*Options)) (*fakeExtension, *hostRun) {
	t.Helper()
	extension := newFakeExtension()
	options := Options{
		DaemonSocket: daemonSocket,
		DataDir:      dataDir,
		Logger:       quiet(),
		In:           extension.hostIn,
		Out:          extension.hostOut,
		// The fake extension answers in microseconds; anything longer here means the host is
		// waiting for something that will never come.
		PushTimeout: time.Second,
		CallTimeout: time.Second,
	}
	for _, apply := range tweak {
		apply(&options)
	}
	ctx, cancel := context.WithCancel(context.Background())
	run := &hostRun{done: make(chan struct{})}
	go func() {
		err := Run(ctx, options)
		run.mu.Lock()
		run.err = err
		run.mu.Unlock()
		close(run.done)
	}()
	go extension.pump(t)
	stopped := false
	stop := func() {
		if stopped {
			return
		}
		stopped = true
		already := run.alreadyObserved()
		cancel()
		err := run.wait(t, 15*time.Second)
		// A test that already looked at the outcome, and asked for a failure, must not be
		// told about it twice.
		if !already && err != nil && !errors.Is(err, context.Canceled) {
			t.Errorf("host stopped with an error: %v", err)
		}
	}
	t.Cleanup(stop)
	return extension, run
}

// hostRun is one Run call, so a test and the cleanup can both ask how it ended.
type hostRun struct {
	mu       sync.Mutex
	err      error
	done     chan struct{}
	observed bool
}

func (r *hostRun) wait(t *testing.T, timeout time.Duration) error {
	t.Helper()
	select {
	case <-r.done:
		r.mu.Lock()
		defer r.mu.Unlock()
		r.observed = true
		return r.err
	case <-time.After(timeout):
		t.Fatal("the host did not stop")
		return nil
	}
}

func (r *hostRun) alreadyObserved() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.observed
}

func testClient(t *testing.T, paths state.Paths) *client.Client {
	t.Helper()
	connection, err := client.Dial(context.Background(), client.Options{Socket: paths.Socket, Source: protocol.SourceCLI, Logger: quiet()})
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { connection.Close() })
	return connection
}

// --- tests ---------------------------------------------------------------------

func TestHelloPushesTheStateToTheExtension(t *testing.T) {
	paths, stopDaemon := startDaemon(t)
	defer stopDaemon()
	extension, _ := startHost(t, paths.Socket, stageData(t))

	if err := extension.send(message{"type": MessageHello, "flavor": "mocha", "exclusions": []string{}}); err != nil {
		t.Fatalf("hello: %v", err)
	}
	inject := extension.waitFor(t, MessageInjectCSS, 5*time.Second)
	if inject["flavor"] != "mocha" {
		t.Fatalf("the daemon's flavour must win, got %v", inject["flavor"])
	}
	adapters, _ := inject["adapters"].([]any)
	if len(adapters) != 1 {
		t.Fatalf("only the supported adapter must be offered by default, got %d", len(adapters))
	}
	if _, ok := inject["generic"]; !ok {
		t.Fatal("the generic fallback must travel with the defaults")
	}
	theme := extension.waitFor(t, MessageSetTheme, 5*time.Second)
	if theme["flavor"] != "mocha" {
		t.Fatalf("the chrome must follow the daemon too, got %v", theme["flavor"])
	}
	if windows := theme["windows"]; windows != nil {
		t.Fatalf("the host must not invent a paint result, got %v", windows)
	}
}

func TestDaemonChangeReachesTheExtension(t *testing.T) {
	paths, stopDaemon := startDaemon(t)
	defer stopDaemon()
	extension, _ := startHost(t, paths.Socket, stageData(t))
	connection := testClient(t, paths)
	if err := extension.send(message{"type": MessageHello, "flavor": "mocha"}); err != nil {
		t.Fatalf("hello: %v", err)
	}
	extension.waitFor(t, MessageInjectCSS, 5*time.Second)

	latte := "latte"
	if _, err := connection.SetTheme(context.Background(), protocol.SetThemeParams{Flavor: &latte}); err != nil {
		t.Fatalf("set-theme: %v", err)
	}
	inject := extension.waitFor(t, MessageInjectCSS, 5*time.Second)
	if inject["flavor"] != "latte" {
		t.Fatalf("the push must carry the new flavour, got %v", inject["flavor"])
	}
}

func TestExtensionSetThemeWritesTheDaemon(t *testing.T) {
	paths, stopDaemon := startDaemon(t)
	defer stopDaemon()
	extension, _ := startHost(t, paths.Socket, stageData(t))
	connection := testClient(t, paths)
	if err := extension.send(message{"type": MessageHello}); err != nil {
		t.Fatalf("hello: %v", err)
	}
	extension.waitFor(t, MessageInjectCSS, 5*time.Second)

	if err := extension.send(message{"type": MessageSetTheme, "flavor": "frappe"}); err != nil {
		t.Fatalf("set-theme: %v", err)
	}
	// The acknowledgement the extension answers with reaches the original caller only if
	// the host forwarded it; the daemon is the writer either way. Frames from the daemon's
	// own pushes may arrive in between, so wait for the forwarded one by flavour.
	forwarded := false
	deadlineWait := time.After(5 * time.Second)
	for !forwarded {
		select {
		case frame, ok := <-extension.arrived:
			if !ok {
				t.Fatal("the host closed the stream")
			}
			if name, _ := messageType(frame); name == MessageSetTheme && frame["flavor"] == "frappe" {
				forwarded = true
			}
		case <-deadlineWait:
			t.Fatal("the host never forwarded the extension's theme, so the caller gets no acknowledgement")
		}
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		view, err := connection.State(context.Background())
		if err == nil && view.State.Theme.Flavor == "frappe" && view.Revision >= 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the daemon never recorded the extension's theme: %+v (%v)", view, err)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestExclusionsAreReconciledBothWays(t *testing.T) {
	paths, stopDaemon := startDaemon(t)
	defer stopDaemon()
	extension, _ := startHost(t, paths.Socket, stageData(t))
	connection := testClient(t, paths)
	if _, err := connection.SetExclusion(context.Background(), "new.example", true); err != nil {
		t.Fatalf("exclude: %v", err)
	}
	// The extension starts with a stale list of its own, as a PoC-era profile would.
	if err := extension.send(message{"type": MessageHello, "exclusions": []string{"old.example"}}); err != nil {
		t.Fatalf("hello: %v", err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		added := framesOfType(extension.snapshot(), MessageSetExclusion)
		removed := framesOfType(extension.snapshot(), MessageRemoveExclusion)
		if len(added) > 0 && len(removed) > 0 {
			if added[0]["domain"] != "new.example" {
				t.Fatalf("the daemon's exclusion must be added, got %v", added[0])
			}
			if removed[0]["domain"] != "old.example" {
				t.Fatalf("the extension's stale exclusion must be removed, got %v", removed[0])
			}
			extension.mu.Lock()
			current := strings.Join(extension.exclusions, ",")
			extension.mu.Unlock()
			if current != "new.example" {
				t.Fatalf("the extension's list is %q, want new.example", current)
			}
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("the reconciliation never completed: %v", extension.snapshot())
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestUnknownAndMalformedMessagesAreRefusedWithoutBreakingTheStream(t *testing.T) {
	paths, stopDaemon := startDaemon(t)
	defer stopDaemon()
	extension, _ := startHost(t, paths.Socket, stageData(t))
	if err := extension.send(message{"type": MessageHello}); err != nil {
		t.Fatalf("hello: %v", err)
	}
	extension.waitFor(t, MessageInjectCSS, 5*time.Second)

	// A message with no "type" has no request, so the refusal is a frame of its own.
	if err := extension.sendRaw([]byte(`{"flavor":"mocha"}`)); err != nil {
		t.Fatalf("send: %v", err)
	}
	refusal := extension.waitFor(t, MessageError, 5*time.Second)
	if !strings.Contains(fmt.Sprint(refusal["reason"]), "type") {
		t.Fatalf("the refusal must name the problem: %v", refusal["reason"])
	}
	if err := extension.sendRaw([]byte(`{not json`)); err != nil {
		t.Fatalf("send: %v", err)
	}
	extension.waitFor(t, MessageError, 5*time.Second)
	// The stream is still aligned: a debug message is refused by policy, not by framing.
	if err := extension.sendRaw([]byte(`{"type":"debug-eval","tabId":1,"code":"1"}`)); err != nil {
		t.Fatalf("send: %v", err)
	}
	refusal = extension.waitFor(t, MessageError, 5*time.Second)
	if !strings.Contains(fmt.Sprint(refusal["reason"]), "debug messages are disabled") {
		t.Fatalf("a shipped host must refuse debug messages: %v", refusal["reason"])
	}
	// And a good message still works.
	latte := "latte"
	connection := testClient(t, paths)
	if _, err := connection.SetTheme(context.Background(), protocol.SetThemeParams{Flavor: &latte}); err != nil {
		t.Fatalf("set-theme: %v", err)
	}
	extension.waitFor(t, MessageInjectCSS, 5*time.Second)
}

// firstWrite reports when a push holds the output lock, before it is read.
type firstWrite struct {
	io.Writer
	started chan struct{}
	once    sync.Once
}

func (w *firstWrite) Write(raw []byte) (int, error) {
	w.once.Do(func() { close(w.started) })
	return w.Writer.Write(raw)
}

func TestMalformedMessageDoesNotBlockReadingPushAcknowledgement(t *testing.T) {
	paths, stopDaemon := startDaemon(t)
	defer stopDaemon()
	extension := newFakeExtension()
	output := &firstWrite{Writer: extension.hostOut, started: make(chan struct{})}
	data := stageData(t)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		done <- Run(ctx, Options{DaemonSocket: paths.Socket, DataDir: data, Logger: quiet(),
			In: extension.hostIn, Out: output, PushTimeout: 3 * time.Second})
	}()
	t.Cleanup(func() {
		cancel()
		extension.out.Close()
		extension.in.Close()
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Error("host did not stop")
		}
	})
	if err := extension.send(message{"type": MessageHello}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-output.started:
	case <-time.After(time.Second):
		t.Fatal("host did not start its push")
	}
	if err := extension.sendRaw([]byte(`{not json`)); err != nil {
		t.Fatal(err)
	}
	payload, err := ReadFrame(extension.out)
	if err != nil {
		t.Fatal(err)
	}
	var push message
	if err := json.Unmarshal(payload, &push); err != nil {
		t.Fatal(err)
	}
	if _, ok := push["request"]; !ok {
		t.Fatalf("expected a push request, got %v", push)
	}
	acknowledged := make(chan error, 1)
	go func() { acknowledged <- extension.send(extension.answer(push, push["request"])) }()
	select {
	case err := <-acknowledged:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("malformed refusal blocked reading the push acknowledgement")
	}
}

func TestOversizedFrameIsFatal(t *testing.T) {
	paths, stopDaemon := startDaemon(t)
	defer stopDaemon()
	extension, run := startHost(t, paths.Socket, stageData(t))

	header := make([]byte, 4)
	binary.LittleEndian.PutUint32(header, MaxFrameInbound+1)
	if _, err := extension.in.Write(header); err != nil {
		t.Fatalf("write: %v", err)
	}
	if err := run.wait(t, 5*time.Second); err == nil || !strings.Contains(err.Error(), "at most") {
		t.Fatalf("an oversized frame must stop the host with the limit named, got %v", err)
	}
	_ = run.alreadyObserved()
	// Nothing is written for a frame that could not be read: stdout stays a frame stream.
	for _, frame := range extension.snapshot() {
		t.Fatalf("the host answered a frame it could not read: %v", frame)
	}
}

func TestDebugBridgeForwardsWhenEnabled(t *testing.T) {
	paths, stopDaemon := startDaemon(t)
	defer stopDaemon()
	debugSocket := filepath.Join(t.TempDir(), "run", "bridge.sock")
	extension, _ := startHost(t, paths.Socket, stageData(t), func(options *Options) {
		options.Debug = true
		options.DebugSocket = debugSocket
	})
	if err := extension.send(message{"type": MessageHello}); err != nil {
		t.Fatalf("hello: %v", err)
	}
	extension.waitFor(t, MessageInjectCSS, 5*time.Second)

	deadline := time.Now().Add(5 * time.Second)
	var bridge net.Conn
	for {
		connection, err := net.Dial("unix", debugSocket)
		if err == nil {
			bridge = connection
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the debug bridge never listened: %v", err)
		}
		time.Sleep(10 * time.Millisecond)
	}
	defer bridge.Close()

	extension.mu.Lock()
	extension.debugValue = "measured"
	extension.mu.Unlock()
	if _, err := io.WriteString(bridge, `{"type":"debug-eval","tabId":7,"code":"1"}`+"\n"); err != nil {
		t.Fatalf("bridge write: %v", err)
	}
	reply := readLine(t, bridge)
	if reply["type"] != "debug" || fmt.Sprint(reply["result"]) != "[measured]" {
		t.Fatalf("the bridge must return the extension's reply: %v", reply)
	}

	if _, err := io.WriteString(bridge, `{"type":"set-theme","flavor":"macchiato"}`+"\n"); err != nil {
		t.Fatalf("bridge write: %v", err)
	}
	ack := readLine(t, bridge)
	if ack["type"] != MessageAck {
		t.Fatalf("set-theme over the bridge must be acknowledged: %v", ack)
	}
	connection := testClient(t, paths)
	deadline = time.Now().Add(5 * time.Second)
	for {
		view, err := connection.State(context.Background())
		if err == nil && view.State.Theme.Flavor == "macchiato" {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("the bridge bypassed the daemon: %+v (%v)", view, err)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestPolicyReloadRepaintsAtTheSameSelectionRevision(t *testing.T) {
	extension := newFakeExtension()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	defer extension.in.Close()
	defer extension.out.Close()
	host := &Host{ctx: ctx, options: withDefaults(Options{DataDir: stageData(t), Out: extension.hostOut, PushTimeout: time.Second}), logger: quiet(), pending: make(map[string]chan message)}
	go extension.pump(t)
	go func() {
		for {
			raw, err := ReadFrame(extension.hostIn)
			if err != nil {
				return
			}
			var reply message
			if json.Unmarshal(raw, &reply) == nil {
				host.settle(reply["request"], reply)
			}
		}
	}()
	view := protocol.StateView{Generation: "g1", Revision: 7, State: &state.State{Theme: state.Theme{Flavor: "mocha"}}, Policy: &config.Policy{GenericFallback: config.FallbackOptIn, ExperimentalAdapters: config.ExperimentalDeny}}
	for _, fallback := range []string{config.FallbackOptIn, config.FallbackOff, config.FallbackOptIn} {
		view.Policy = &config.Policy{GenericFallback: fallback, ExperimentalAdapters: config.ExperimentalDeny}
		if err := host.pushState(view, false, false); err != nil {
			t.Fatal(err)
		}
		payload := extension.waitFor(t, MessageInjectCSS, time.Second)
		_, generic := payload["generic"]
		if generic != (fallback != config.FallbackOff) {
			t.Fatalf("fallback %s produced generic=%v", fallback, generic)
		}
		extension.waitFor(t, MessageSetTheme, time.Second)
	}
	extension.mu.Lock()
	before := len(extension.frames)
	extension.mu.Unlock()
	if err := host.pushState(view, false, false); err != nil {
		t.Fatal(err)
	}
	extension.mu.Lock()
	defer extension.mu.Unlock()
	if len(extension.frames) != before {
		t.Fatal("identical policy and selection must remain deduplicated")
	}
}

func TestInjectPayloadHonoursThePolicy(t *testing.T) {
	host := &Host{options: withDefaults(Options{DataDir: stageData(t), Logger: quiet()}), logger: quiet()}
	allow := protocol.StateView{
		Generation: "g1",
		Revision:   4,
		Policy:     &config.Policy{GenericFallback: config.FallbackOptIn, ExperimentalAdapters: config.ExperimentalAllow},
	}

	payload, err := host.injectPayload("mocha", allow, false)
	if err != nil {
		t.Fatalf("payload: %v", err)
	}
	if adapters := payload["adapters"].([]message); len(adapters) != 2 {
		t.Fatalf("both adapters expected by default, got %d", len(adapters))
	}
	if _, ok := payload["generic"]; !ok {
		t.Fatal("the generic sheet is allowed by default")
	}

	deny := allow
	deny.Policy = &config.Policy{GenericFallback: config.FallbackOff, ExperimentalAdapters: config.ExperimentalDeny}
	payload, err = host.injectPayload("mocha", deny, false)
	if err != nil {
		t.Fatalf("payload: %v", err)
	}
	adapters := payload["adapters"].([]message)
	if len(adapters) != 1 || adapters[0]["slug"] != "supported.example" {
		t.Fatalf("the policy must remove the experimental adapter, got %v", adapters)
	}
	if _, ok := payload["generic"]; ok {
		t.Fatal("genericFallback=off must remove the generic sheet")
	}

	if _, err := host.injectPayload("nord", protocol.StateView{}, false); err == nil {
		t.Fatal("a flavour with no compiled sheet must be an error")
	}
}

// The extension decides per tab, so the payload has to carry what the routing table knows
// and the policy decided: the status that makes an adapter experimental, the domains every
// adapter covers, the policy itself, and the (generation, revision) the sheets belong to.
func TestInjectPayloadCarriesTheExtensionsDecisionInputs(t *testing.T) {
	host := &Host{options: withDefaults(Options{DataDir: stageData(t), Logger: quiet()}), logger: quiet()}
	view := protocol.StateView{
		Generation: "5f2a",
		Revision:   11,
		Policy:     &config.Policy{GenericFallback: config.FallbackOptIn, ExperimentalAdapters: config.ExperimentalDeny},
	}

	payload, err := host.injectPayload("mocha", view, true)
	if err != nil {
		t.Fatalf("payload: %v", err)
	}
	if payload["generation"] != "5f2a" || payload["revision"] != uint64(11) || payload["resynced"] != true {
		t.Fatalf("the payload must name the state it paints: %v", payload)
	}
	policy, ok := payload["policy"].(message)
	if !ok || policy["experimentalAdapters"] != config.ExperimentalDeny || policy["genericFallback"] != config.FallbackOptIn {
		t.Fatalf("the payload must carry the policy: %v", payload["policy"])
	}

	// covered names both adapters, including the one the policy kept out of the payload:
	// that is how the extension refuses a generic fallback where an adapter exists.
	covered := payload["covered"].([]string)
	if len(covered) != 2 || !slices.Contains(covered, "experimental.example") {
		t.Fatalf("covered must name every routing-table domain, got %v", covered)
	}
	adapters := payload["adapters"].([]message)
	if len(adapters) != 1 || adapters[0]["status"] != "supported" {
		t.Fatalf("every pushed adapter must name its status, got %v", adapters)
	}
}

// css-for rebuilds one sheet by name, which is what lets the extension remove bytes it
// inserted before its background context was suspended.
func TestCSSForRebuildsOneSheet(t *testing.T) {
	dataDir := stageData(t)
	host := &Host{options: withDefaults(Options{DataDir: dataDir, Logger: quiet()}), logger: quiet()}

	css, err := host.sheetFor("frappe", "supported.example")
	if err != nil {
		t.Fatalf("sheetFor: %v", err)
	}
	want, err := os.ReadFile(filepath.Join(dataDir, "generated", "frappe", "supported.example.css"))
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if css != string(want) {
		t.Fatalf("css-for must answer with the compiled sheet, got %q", css)
	}
	if _, err := host.sheetFor("nord", "supported.example"); err == nil {
		t.Fatal("a flavour with no compiled sheet must be an error")
	}
	if _, err := host.sheetFor("mocha", "absent.example"); err == nil {
		t.Fatal("a slug with no compiled sheet must be an error")
	}
	for _, attempt := range []struct{ flavor, slug string }{
		{"mocha", "../../../etc/passwd"},
		{"..", "supported.example"},
		{"mocha", ""},
		{"", "supported.example"},
	} {
		if _, err := host.sheetFor(attempt.flavor, attempt.slug); err == nil {
			t.Fatalf("css-for accepted %q/%q", attempt.flavor, attempt.slug)
		}
	}
}

// The extension pairs the answer with the call it made by the request id, so the host has to
// echo it: without that, a css-for answer is indistinguishable from an unsolicited message.
func TestCSSForEchoesTheRequestIdOverTheWire(t *testing.T) {
	paths, stopDaemon := startDaemon(t)
	defer stopDaemon()
	extension, _ := startHost(t, paths.Socket, stageData(t))
	if err := extension.send(message{"type": MessageHello}); err != nil {
		t.Fatalf("hello: %v", err)
	}
	extension.waitFor(t, MessageInjectCSS, 5*time.Second)

	if err := extension.send(message{"type": MessageCSSFor, "flavor": "mocha", "slug": "supported.example", "request": "bg7"}); err != nil {
		t.Fatalf("css-for: %v", err)
	}
	reply := extension.waitFor(t, MessageCSS, 5*time.Second)
	if reply["request"] != "bg7" {
		t.Fatalf("the reply must echo the request it answers: %v", reply)
	}
	if !strings.Contains(fmt.Sprint(reply["css"]), "supported.example") {
		t.Fatalf("the answer must be the compiled sheet: %v", reply["css"])
	}
}

// css-for is the only request that travels the other way, so the arm that answers it is
// tested the way the extension reaches it: through dispatch.
func TestCSSForIsAnsweredThroughDispatch(t *testing.T) {
	host := &Host{options: withDefaults(Options{DataDir: stageData(t), Logger: quiet()}), logger: quiet()}

	var reply message
	host.dispatch(message{"type": MessageCSSFor, "flavor": "latte", "slug": "generic", "request": "r1"}, func(out message) { reply = out })
	if reply["type"] != MessageCSS || reply["flavor"] != "latte" || reply["slug"] != "generic" {
		t.Fatalf("css-for must answer with the sheet it names, got %v", reply)
	}
	if !strings.Contains(fmt.Sprint(reply["css"]), "latte generic") {
		t.Fatalf("the answer must be the compiled sheet, got %v", reply["css"])
	}

	reply = nil
	host.dispatch(message{"type": MessageCSSFor, "flavor": "mocha", "slug": "absent.example"}, func(out message) { reply = out })
	if reply["type"] != MessageError || !strings.Contains(fmt.Sprint(reply["reason"]), "absent.example") {
		t.Fatalf("an uncompiled slug must be refused with a reason, got %v", reply)
	}
}

func TestDecodeMessageRequiresAType(t *testing.T) {
	if _, err := decodeMessage([]byte(`[]`)); err == nil {
		t.Error("an array is not a message")
	}
	if _, err := decodeMessage([]byte(`{"flavor":"mocha"}`)); err == nil {
		t.Error("a message without a type is refused")
	}
	if _, err := decodeMessage([]byte(`{"type":7}`)); err == nil {
		t.Error("a non-string type is refused")
	}
	if _, err := decodeMessage([]byte(`{"type":"hello"}`)); err != nil {
		t.Errorf("a well-formed message was refused: %v", err)
	}
}

func TestFramesRejectBadLengths(t *testing.T) {
	var buffer bytesBuffer
	header := make([]byte, 4)
	binary.LittleEndian.PutUint32(header, 0)
	buffer.Write(header)
	if _, err := ReadFrame(&buffer); !errors.Is(err, ErrEmptyFrame) {
		t.Fatalf("a zero-length frame must be refused, got %v", err)
	}

	buffer.Reset()
	binary.LittleEndian.PutUint32(header, MaxFrameInbound+1)
	buffer.Write(header)
	if _, err := ReadFrame(&buffer); err == nil || !strings.Contains(err.Error(), "at most") {
		t.Fatalf("an oversized announcement must be refused, got %v", err)
	}

	buffer.Reset()
	binary.LittleEndian.PutUint32(header, 10)
	buffer.Write(header)
	buffer.Write([]byte("abc"))
	if _, err := ReadFrame(&buffer); err == nil {
		t.Fatal("a truncated frame must be an error")
	}

	if err := WriteFrame(&buffer, make([]byte, MaxFrameOutbound+1)); err == nil {
		t.Fatal("an oversized outgoing frame must be refused")
	}
}

func TestEOFStopsTheHost(t *testing.T) {
	paths, stopDaemon := startDaemon(t)
	defer stopDaemon()
	extension, run := startHost(t, paths.Socket, stageData(t))
	if err := extension.send(message{"type": MessageHello}); err != nil {
		t.Fatalf("hello: %v", err)
	}
	extension.waitFor(t, MessageInjectCSS, 5*time.Second)
	if err := extension.in.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	if err := run.wait(t, 5*time.Second); err != nil {
		t.Fatalf("EOF must be a clean stop, got %v", err)
	}
}

// --- tiny helpers -------------------------------------------------------------

type bytesBuffer struct {
	data []byte
	at   int
}

func (b *bytesBuffer) Write(p []byte) (int, error) {
	b.data = append(b.data, p...)
	return len(p), nil
}

func (b *bytesBuffer) Read(p []byte) (int, error) {
	if b.at >= len(b.data) {
		return 0, io.EOF
	}
	n := copy(p, b.data[b.at:])
	b.at += n
	return n, nil
}

func (b *bytesBuffer) Reset() { b.data = nil; b.at = 0 }

func readLine(t *testing.T, reader io.Reader) message {
	t.Helper()
	buffered := make([]byte, 1)
	var line []byte
	for {
		if _, err := reader.Read(buffered); err != nil {
			t.Fatalf("read: %v", err)
		}
		if buffered[0] == '\n' {
			break
		}
		line = append(line, buffered[0])
	}
	var decoded message
	if err := json.Unmarshal(line, &decoded); err != nil {
		t.Fatalf("the bridge wrote something that is not JSON: %q (%v)", line, err)
	}
	return decoded
}
