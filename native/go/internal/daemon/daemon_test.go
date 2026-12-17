package daemon_test

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"strings"
	"syscall"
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

var testVocabulary = loadVocabulary()

func loadVocabulary() *vocabulary.Vocabulary {
	voc, err := vocabulary.Load(generated)
	if err != nil {
		panic(err)
	}
	return voc
}

func quietLogger() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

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

// instance is one daemon in one temporary sandbox, started the way the unit starts it
// and stopped the way a signal stops it.
type instance struct {
	t      *testing.T
	paths  state.Paths
	daemon *daemon.Daemon
	done   chan error
	cancel context.CancelFunc
	exited bool
}

func start(t *testing.T, tweak ...func(*daemon.Options)) *instance {
	t.Helper()
	dir := shortTempDir(t)
	paths, _ := state.ResolvePaths(state.Overrides{
		Config: filepath.Join(dir, "config", "config.json"),
		State:  filepath.Join(dir, "state", "state.json"),
		Data:   filepath.Join(dir, "data"),
		Socket: filepath.Join(dir, "run", "control.sock"),
	})
	options := daemon.Options{
		Paths:      paths,
		Vocabulary: testVocabulary,
		Config:     config.Default(),
		Logger:     quietLogger(),
	}
	for _, apply := range tweak {
		apply(&options)
	}
	started, err := daemon.New(options)
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- started.Run(ctx) }()
	waitForSocket(t, paths.Socket)
	subject := &instance{t: t, paths: paths, daemon: started, done: done, cancel: cancel}
	t.Cleanup(subject.stop)
	return subject
}

func (i *instance) waitExit(timeout time.Duration) error {
	select {
	case err := <-i.done:
		i.exited = true
		return err
	case <-time.After(timeout):
		return errors.New("the daemon did not exit in time")
	}
}

// reload exercises SIGHUP's path without a signal.
func (i *instance) reload(policy config.Config) error { return i.daemon.Reload(policy, true) }

func (i *instance) stop() {
	i.cancel()
	if i.exited {
		return
	}
	if err := i.waitExit(5 * time.Second); err != nil {
		i.t.Errorf("shutdown: %v", err)
	}
}

func (i *instance) connect() *client.Client {
	i.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	connection, err := client.Dial(ctx, client.Options{Socket: i.paths.Socket, Source: protocol.SourceCLI, Logger: quietLogger()})
	if err != nil {
		i.t.Fatalf("dial: %v", err)
	}
	i.t.Cleanup(func() { connection.Close() })
	return connection
}

func (i *instance) raw() net.Conn {
	i.t.Helper()
	connection, err := net.DialTimeout("unix", i.paths.Socket, 2*time.Second)
	if err != nil {
		i.t.Fatalf("raw dial: %v", err)
	}
	i.t.Cleanup(func() { connection.Close() })
	return connection
}

func request(t *testing.T, connection *client.Client, method string, params any, out any) error {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return connection.Call(ctx, method, params, out)
}

func mustState(t *testing.T, connection *client.Client) protocol.StateView {
	t.Helper()
	var view protocol.StateView
	if err := request(t, connection, protocol.MethodGetState, nil, &view); err != nil {
		t.Fatalf("get-state: %v", err)
	}
	return view
}

func mustStatus(t *testing.T, connection *client.Client) protocol.StatusResult {
	t.Helper()
	var status protocol.StatusResult
	if err := request(t, connection, protocol.MethodStatus, nil, &status); err != nil {
		t.Fatalf("status: %v", err)
	}
	return status
}

func eventually(t *testing.T, what string, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if condition() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

// waitForDaemon waits until something answers on the path, which is what
// distinguishes a daemon that has just bound it from a node a crash left behind.
func waitForDaemon(t *testing.T, path string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		connection, err := net.DialTimeout("unix", path, 200*time.Millisecond)
		if err == nil {
			connection.SetDeadline(time.Now().Add(time.Second))
			if _, err := connection.Write([]byte(`{"v":1,"id":"probe","method":"status"}` + "\n")); err == nil {
				reply, err := bufio.NewReader(connection).ReadString('\n')
				connection.Close()
				if err == nil && strings.Contains(reply, `"ok":true`) {
					return
				}
			}
			connection.Close()
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("no daemon answered on %s", path)
}

// waitForSocket waits for the socket node, not for a connection: a probe connection
// would be counted as a client until its close is noticed, which is exactly the
// bookkeeping the cap is about.
func waitForSocket(t *testing.T, path string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if info, err := os.Stat(path); err == nil && info.Mode()&os.ModeSocket != 0 {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("nothing is listening on %s", path)
}

// --- the contract the daemon must keep ---------------------------------------

func TestDefaultsAndNoStateFileUntilSomethingChanges(t *testing.T) {
	subject := start(t)
	connection := subject.connect()

	view := mustState(t, connection)
	if view.State.Theme.Flavor != "mocha" || view.State.Theme.Accent != vocabulary.DefaultAccent {
		t.Fatalf("defaults are wrong: %+v", view.State.Theme)
	}
	if !view.State.UI.SquareUI || !view.State.UI.Typography {
		t.Fatalf("both switches default on: %+v", view.State.UI)
	}
	if view.Revision != 0 || len(view.State.Exclusions) != 0 {
		t.Fatalf("a fresh history starts at revision 0 with no exclusion: %+v", view)
	}
	if view.Policy == nil || view.Policy.GenericFallback != config.FallbackOptIn {
		t.Fatalf("the policy must travel with the state: %+v", view.Policy)
	}
	if _, err := os.Stat(subject.paths.State); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("reading the state must not create the file: %v", err)
	}
}

func TestSetThemePersistsBeforeItAcknowledges(t *testing.T) {
	subject := start(t)
	connection := subject.connect()

	flavor := "latte"
	view, err := connection.SetTheme(context.Background(), protocol.SetThemeParams{Flavor: &flavor})
	if err != nil {
		t.Fatalf("set-theme: %v", err)
	}
	if view.Revision != 1 || view.State.Theme.Flavor != "latte" {
		t.Fatalf("unexpected result: %+v", view)
	}
	raw, err := os.ReadFile(subject.paths.State)
	if err != nil {
		t.Fatalf("the acknowledgement arrived before the file: %v", err)
	}
	var onDisk state.State
	if err := json.Unmarshal(raw, &onDisk); err != nil {
		t.Fatalf("the written state is not JSON: %v", err)
	}
	if onDisk.Revision != 1 || onDisk.Theme.Flavor != "latte" || onDisk.UpdatedBy != protocol.SourceCLI {
		t.Fatalf("the file does not match the acknowledgement: %+v", onDisk)
	}
	info, err := os.Stat(subject.paths.State)
	if err != nil {
		t.Fatalf("stat: %v", err)
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		t.Fatalf("state file mode is %o", mode)
	}

	square := false
	view, err = connection.SetTheme(context.Background(), protocol.SetThemeParams{SquareUI: &square})
	if err != nil {
		t.Fatalf("set-theme switch: %v", err)
	}
	if view.Revision != 2 || view.State.UI.SquareUI {
		t.Fatalf("the second change must be its own revision: %+v", view)
	}
}

func TestInvalidRequestsCannotModifyState(t *testing.T) {
	subject := start(t)
	connection := subject.connect()

	cases := []struct {
		name string
		line string
		code string
	}{
		{"no version", `{"id":"a","method":"status"}`, protocol.CodeUnsupportedVersion},
		{"wrong version", `{"v":2,"id":"a","method":"status"}`, protocol.CodeUnsupportedVersion},
		{"not an object", `["status"]`, protocol.CodeBadRequest},
		{"not json", `{oops`, protocol.CodeBadRequest},
		{"bad id", `{"v":1,"id":"a b","method":"status"}`, protocol.CodeBadRequest},
		{"unknown method", `{"v":1,"id":"a","method":"shell-out"}`, protocol.CodeUnknownMethod},
		{"unknown flavor", `{"v":1,"id":"a","method":"set-theme","params":{"flavor":"nord"}}`, protocol.CodeUnknownFlavor},
		{"wrong flavor type", `{"v":1,"id":"a","method":"set-theme","params":{"flavor":7}}`, protocol.CodeInvalidParams},
		{"unknown accent", `{"v":1,"id":"a","method":"set-theme","params":{"accent":"chartreuse"}}`, protocol.CodeUnknownAccent},
		{"empty patch", `{"v":1,"id":"a","method":"set-theme","params":{}}`, protocol.CodeInvalidParams},
		{"uppercase domain", `{"v":1,"id":"a","method":"exclude-domain","params":{"domain":"Example.com"}}`, protocol.CodeNotADomain},
		{"bare label", `{"v":1,"id":"a","method":"exclude-domain","params":{"domain":"example"}}`, protocol.CodeNotADomain},
		{"url", `{"v":1,"id":"a","method":"exclude-domain","params":{"domain":"https://example.com/x"}}`, protocol.CodeNotADomain},
		{"empty domain", `{"v":1,"id":"a","method":"include-domain","params":{"domain":""}}`, protocol.CodeNotADomain},
	}
	for _, testCase := range cases {
		probe := subject.raw()
		if _, err := probe.Write([]byte(testCase.line + "\n")); err != nil {
			t.Fatalf("%s: write: %v", testCase.name, err)
		}
		reader := bufio.NewReader(probe)
		reply, err := reader.ReadString('\n')
		if err != nil {
			t.Fatalf("%s: read: %v", testCase.name, err)
		}
		var response protocol.Response
		if err := json.Unmarshal([]byte(reply), &response); err != nil {
			t.Fatalf("%s: the reply is not JSON: %q", testCase.name, reply)
		}
		if response.OK || response.Error == nil || response.Error.Code != testCase.code {
			t.Errorf("%s: expected %s, got %s", testCase.name, testCase.code, strings.TrimSpace(reply))
		}
	}

	if view := mustState(t, connection); view.Revision != 0 {
		t.Fatalf("a refused request moved the revision to %d", view.Revision)
	}
	if _, err := os.Stat(subject.paths.State); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a refused request created the state file: %v", err)
	}
}

func TestOversizeLineIsRefused(t *testing.T) {
	subject := start(t)
	connection := subject.raw()

	legal := fmt.Sprintf(`{"v":1,"id":"big","method":"status","params":{"pad":%q}}`, strings.Repeat("x", 60000))
	if _, err := connection.Write([]byte(legal + "\n")); err != nil {
		t.Fatalf("write: %v", err)
	}
	reader := bufio.NewReader(connection)
	reply, err := reader.ReadString('\n')
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	var response protocol.Response
	if err := json.Unmarshal([]byte(reply), &response); err != nil || !response.OK {
		t.Fatalf("a 60 KiB request must be served: %q (%v)", reply, err)
	}

	huge := subject.raw()
	if _, err := huge.Write([]byte(fmt.Sprintf(`{"v":1,"id":"huge","method":"status","params":{"pad":%q}}`, strings.Repeat("x", 70000)) + "\n")); err != nil {
		t.Fatalf("write: %v", err)
	}
	reply, err = bufio.NewReader(huge).ReadString('\n')
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if err := json.Unmarshal([]byte(reply), &response); err != nil || response.Error == nil || response.Error.Code != protocol.CodeBadRequest {
		t.Fatalf("a 70 KiB request must be refused with bad-request: %q", reply)
	}
}

func TestSubscribersShareOneRevisionAndNeverGoBackwards(t *testing.T) {
	subject := start(t)
	reader := subject.connect()
	writer := subject.connect()

	first, err := reader.Subscribe(context.Background(), protocol.SubscribeParams{Role: protocol.SourceHost, Profile: "profile-a"})
	if err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	if !first.Resynced || first.Role != protocol.SourceHost {
		t.Fatalf("a fresh subscription must ask for a resync: %+v", first)
	}
	already := first.Revision
	second, err := reader.Subscribe(context.Background(), protocol.SubscribeParams{Role: protocol.SourceHost, Profile: "profile-b", Since: &already})
	if err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	if second.Resynced {
		t.Fatal("a client that already has this revision must not be asked to resync")
	}

	if status := mustStatus(t, writer); status.Subscribers != 1 {
		t.Fatalf("one connection subscribed once, got %d", status.Subscribers)
	}

	other, err := subject.connect().Subscribe(context.Background(), protocol.SubscribeParams{Role: protocol.SourceHost, Profile: "profile-c"})
	if err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	if other.Revision != first.Revision {
		t.Fatalf("two subscribers must see the same revision: %d vs %d", other.Revision, first.Revision)
	}

	var revisions []uint64
	collect := make(chan struct{})
	go func() {
		defer close(collect)
		for event := range reader.Events() {
			revisions = append(revisions, event.Revision)
		}
	}()

	for index, flavor := range []string{"latte", "frappe", "macchiato", "mocha"} {
		choice := flavor
		if _, err := writer.SetTheme(context.Background(), protocol.SetThemeParams{Flavor: &choice}); err != nil {
			t.Fatalf("set-theme %d: %v", index, err)
		}
	}
	final := mustStatus(t, writer).Revision
	eventually(t, "the subscriber to catch up", func() bool {
		return lastRevision(revisions) >= final
	})

	// A client that is behind the daemon must be told to re-apply everything.
	behind, err := writer.Subscribe(context.Background(), protocol.SubscribeParams{Role: protocol.SourceHost, Since: &first.Revision})
	if err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	if !behind.Resynced {
		t.Fatalf("a client at revision %d while the daemon is at %d must resync", first.Revision, behind.Revision)
	}

	previous := uint64(0)
	for _, revision := range revisions {
		if revision <= previous {
			t.Fatalf("revisions must strictly increase, got %v", revisions)
		}
		previous = revision
	}
	reader.Close()
	<-collect
}

func lastRevision(revisions []uint64) uint64 {
	if len(revisions) == 0 {
		return 0
	}
	return revisions[len(revisions)-1]
}

func TestRapidChangesConvergeOnTheNewestState(t *testing.T) {
	subject := start(t)
	subscriber := subject.connect()
	writer := subject.connect()

	if _, err := subscriber.Subscribe(context.Background(), protocol.SubscribeParams{Role: protocol.SourceHost}); err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	for index := range 20 {
		if index%2 == 0 {
			flavor := "mocha"
			if _, err := writer.SetTheme(context.Background(), protocol.SetThemeParams{Flavor: &flavor}); err != nil {
				t.Fatalf("set-theme: %v", err)
			}
			continue
		}
		accent := "blue"
		if _, err := writer.SetTheme(context.Background(), protocol.SetThemeParams{Accent: &accent}); err != nil {
			t.Fatalf("set-theme: %v", err)
		}
	}
	final := mustStatus(t, writer).Revision

	var seen []uint64
	deadline := time.After(5 * time.Second)
	for {
		select {
		case event, ok := <-subscriber.Events():
			if !ok {
				t.Fatal("the subscription ended")
			}
			if len(seen) > 0 && event.Revision <= seen[len(seen)-1] {
				t.Fatalf("an event arrived out of order: %v then %d", seen, event.Revision)
			}
			seen = append(seen, event.Revision)
			if event.Revision == final {
				if len(seen) > 20 {
					t.Fatalf("more events than changes: %v", seen)
				}
				if event.State.Theme.Accent != "blue" {
					t.Fatalf("the newest state must win: %+v", event.State.Theme)
				}
				return
			}
		case <-deadline:
			t.Fatalf("the subscriber never reached revision %d (it saw %v)", final, seen)
		}
	}
}

func TestDisconnectedSubscriberIsForgotten(t *testing.T) {
	subject := start(t)
	writer := subject.connect()
	subscriber := subject.connect()
	if _, err := subscriber.Subscribe(context.Background(), protocol.SubscribeParams{Role: protocol.SourceHost}); err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	if status := mustStatus(t, writer); status.Subscribers != 1 {
		t.Fatalf("expected one subscriber, got %d", status.Subscribers)
	}
	subscriber.Close()
	eventually(t, "the subscriber to be forgotten", func() bool {
		return mustStatus(t, writer).Subscribers == 0
	})
	if status := mustStatus(t, writer); status.Clients != 1 {
		t.Fatalf("the writer must still be connected, %d client(s)", status.Clients)
	}
}

func TestConnectionCapRefusesTheNextClient(t *testing.T) {
	subject := start(t, func(options *daemon.Options) { options.Config.MaxClients = 2 })
	first := subject.connect()
	second := subject.connect()
	eventually(t, "both clients to be counted", func() bool {
		return mustStatus(t, first).Clients == 2
	})
	// The refusal is the daemon's answer to the connection, not to a request: it writes
	// the reason the moment it takes the connection and closes it right after
	// (docs/native/ipc-protocol.md §4). Reading before writing is what makes that reason
	// observable every time; a client that writes first races the close and sees the same
	// refusal as a closed socket (EPIPE), which is why the write below is asserted as the
	// close it is instead of as a round trip the daemon never promised.
	third := subject.raw()
	reader := bufio.NewReader(third)
	reply, err := reader.ReadString('\n')
	if err != nil {
		t.Fatalf("the refusal must arrive on the connection the daemon closes: %v", err)
	}
	var response protocol.Response
	if err := json.Unmarshal([]byte(reply), &response); err != nil {
		t.Fatalf("the refusal is not JSON: %q", reply)
	}
	if response.Error == nil || response.Error.Code != protocol.CodeTooManyClients {
		t.Fatalf("expected too-many-clients, got %q", reply)
	}
	if _, err := reader.ReadString('\n'); !errors.Is(err, io.EOF) {
		t.Fatalf("the refusal must be the whole conversation, then the close: %v", err)
	}
	switch _, err := third.Write([]byte(`{"v":1,"id":"cap","method":"status"}` + "\n")); {
	case errors.Is(err, syscall.EPIPE), errors.Is(err, syscall.ECONNRESET):
	case err == nil:
		t.Fatal("the refused connection is still writable, so the daemon never closed it")
	default:
		t.Fatalf("the refused connection must fail with the close it was given, got %v", err)
	}
	if status := mustStatus(t, first); status.Clients != 2 {
		t.Fatalf("a refused connection must not be counted as a client: %d", status.Clients)
	}
	// Freeing a slot must let the next client in, and the cap still holds.
	second.Close()
	eventually(t, "a freed slot to be reusable", func() bool {
		fresh := subject.connect()
		defer fresh.Close()
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		status, err := fresh.Status(ctx)
		return err == nil && status.Clients == 2
	})
}

func TestExclusionsAreCanonicalAndBroadcast(t *testing.T) {
	subject := start(t)
	writer := subject.connect()
	subscriber := subject.connect()
	if _, err := subscriber.Subscribe(context.Background(), protocol.SubscribeParams{Role: protocol.SourceHost}); err != nil {
		t.Fatalf("subscribe: %v", err)
	}

	for _, step := range []struct {
		domain string
		want   string
	}{{"b.example", "b.example"}, {"a.example", "a.example,b.example"}, {"b.example", "a.example,b.example"}} {
		result, err := writer.SetExclusion(context.Background(), step.domain, true)
		if err != nil {
			t.Fatalf("exclude %s: %v", step.domain, err)
		}
		if joined := strings.Join(result.Exclusions, ","); joined != step.want {
			t.Fatalf("after excluding %s expected %q, got %q", step.domain, step.want, joined)
		}
	}
	result, err := writer.SetExclusion(context.Background(), "a.example", false)
	if err != nil {
		t.Fatalf("include: %v", err)
	}
	if joined := strings.Join(result.Exclusions, ","); joined != "b.example" {
		t.Fatalf("include must remove one entry, got %s", joined)
	}

	deadline := time.After(5 * time.Second)
	for {
		select {
		case event := <-subscriber.Events():
			if event.Revision == result.Revision {
				if joined := strings.Join(event.State.Exclusions, ","); joined != "b.example" {
					t.Fatalf("the event must carry the exclusions, got %s", joined)
				}
				return
			}
		case <-deadline:
			t.Fatal("the exclusion change was never broadcast")
		}
	}
}

func TestPolicyReloadReachesSubscribers(t *testing.T) {
	subject := start(t)
	subscriber := subject.connect()
	if _, err := subscriber.Subscribe(context.Background(), protocol.SubscribeParams{Role: protocol.SourceHost}); err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	policy := config.Default()
	policy.ExperimentalAdapters = config.ExperimentalDeny
	policy.GenericFallback = config.FallbackOff
	if err := subject.reload(policy); err != nil {
		t.Fatalf("reload: %v", err)
	}

	deadline := time.After(5 * time.Second)
	for {
		select {
		case event := <-subscriber.Events():
			if event.Policy != nil && event.Policy.ExperimentalAdapters == config.ExperimentalDeny {
				if event.Policy.GenericFallback != config.FallbackOff {
					t.Fatalf("both policy fields must travel: %+v", event.Policy)
				}
				return
			}
		case <-deadline:
			t.Fatal("the reload was not broadcast")
		}
	}
}

func TestInvalidPolicyReloadIsRefused(t *testing.T) {
	subject := start(t)
	if err := subject.reload(config.Config{Schema: config.Schema, GenericFallback: "maybe", ExperimentalAdapters: config.ExperimentalAllow, MaxClients: 1, LogLevel: "info"}); err == nil {
		t.Fatal("an invalid policy must be refused")
	}
	connection := subject.connect()
	if view := mustState(t, connection); view.Policy.GenericFallback != config.FallbackOptIn {
		t.Fatalf("a refused reload must keep the previous policy: %+v", view.Policy)
	}
}

func TestStatusReportsTheInstallation(t *testing.T) {
	subject := start(t)
	status := mustStatus(t, subject.connect())

	if status.Daemon != "catpuccin-stylusd" || status.Protocol != protocol.Version {
		t.Fatalf("unexpected identity: %+v", status)
	}
	if status.Socket != subject.paths.Socket || status.StateFile != subject.paths.State {
		t.Fatalf("status must report where it works: %+v", status)
	}
	if status.SocketActivated {
		t.Fatal("this daemon bound its own socket")
	}
	if len(status.Flavors) != 4 || len(status.Accents) != 15 {
		t.Fatalf("the generated vocabulary must be reported: %d / %d", len(status.Flavors), len(status.Accents))
	}
	if status.MaxClients != config.Default().MaxClients {
		t.Fatalf("the cap must be reported: %d", status.MaxClients)
	}

	// If the caller passed a config file, status says so.
	second := start(t, func(options *daemon.Options) { options.ConfigLoaded = true })
	if !mustStatus(t, second.connect()).ConfigLoaded {
		t.Fatal("ConfigLoaded must reflect whether a policy file was read")
	}
}

func TestGracefulShutdownEndsSubscriptionsAndRemovesItsSocket(t *testing.T) {
	subject := start(t)
	subscriber := subject.connect()
	if _, err := subscriber.Subscribe(context.Background(), protocol.SubscribeParams{Role: protocol.SourceHost}); err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	socket := subject.paths.Socket
	subject.cancel()
	if err := subject.waitExit(5 * time.Second); err != nil {
		t.Fatalf("shutdown: %v", err)
	}
	eventually(t, "the subscription to end", func() bool {
		select {
		case _, ok := <-subscriber.Events():
			return !ok
		default:
			return false
		}
	})
	if _, err := os.Stat(socket); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a self-bound socket must be removed on the way out: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if _, err := client.Dial(ctx, client.Options{Socket: socket, Logger: quietLogger()}); err == nil {
		t.Fatal("a new connection must not be accepted after shutdown")
	}
}

func TestIdleExitKeepsNothingRunning(t *testing.T) {
	subject := start(t, func(options *daemon.Options) { options.IdleExit = 200 * time.Millisecond })
	connection := subject.connect()
	if status := mustStatus(t, connection); status.IdleExitMs != 200 {
		t.Fatalf("status must report the effective idle window, got %d", status.IdleExitMs)
	}
	connection.Close()
	if err := subject.waitExit(5 * time.Second); err != nil {
		t.Fatalf("the daemon must leave after its idle window: %v", err)
	}
	if _, err := os.Stat(subject.paths.Socket); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("with no socket unit the node goes too: %v", err)
	}
}

func TestSecondDaemonRefusesALiveSocket(t *testing.T) {
	subject := start(t)
	second, err := daemon.New(daemon.Options{
		Paths:      subject.paths,
		Vocabulary: testVocabulary,
		Config:     config.Default(),
		Logger:     quietLogger(),
	})
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := second.Run(ctx); err == nil {
		t.Fatal("a second daemon must not take over a live socket")
	}
}

func TestStaleSocketNodeIsReplaced(t *testing.T) {
	subject := start(t)
	subject.cancel()
	if err := subject.waitExit(5 * time.Second); err != nil {
		t.Fatalf("shutdown: %v", err)
	}

	// Leaving the node behind is what a crash looks like.
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: subject.paths.Socket, Net: "unix"})
	if err != nil {
		t.Fatalf("cannot leave a stale node: %v", err)
	}
	listener.SetUnlinkOnClose(false)
	listener.Close()
	if _, err := os.Stat(subject.paths.Socket); err != nil {
		t.Fatalf("the stale node should still be there: %v", err)
	}

	revived, err := daemon.New(daemon.Options{Paths: subject.paths, Vocabulary: testVocabulary, Config: config.Default(), Logger: quietLogger()})
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- revived.Run(ctx) }()
	waitForDaemon(t, subject.paths.Socket)
	connection, err := client.Dial(context.Background(), client.Options{Socket: subject.paths.Socket, Logger: quietLogger()})
	if err != nil {
		t.Fatalf("a stale node must not block a new daemon: %v", err)
	}
	defer connection.Close()
	if status, err := connection.Status(context.Background()); err != nil || status.Daemon != "catpuccin-stylusd" {
		t.Fatalf("unexpected status: %+v (%v)", status, err)
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatalf("shutdown: %v", err)
	}
}

func TestStateSurvivesARestart(t *testing.T) {
	subject := start(t)
	connection := subject.connect()
	flavor := "frappe"
	if _, err := connection.SetTheme(context.Background(), protocol.SetThemeParams{Flavor: &flavor}); err != nil {
		t.Fatalf("set-theme: %v", err)
	}
	if _, err := connection.SetExclusion(context.Background(), "example.com", true); err != nil {
		t.Fatalf("exclude: %v", err)
	}
	before := mustState(t, connection)
	connection.Close()
	subject.cancel()
	if err := subject.waitExit(5 * time.Second); err != nil {
		t.Fatalf("shutdown: %v", err)
	}

	revived, err := daemon.New(daemon.Options{Paths: subject.paths, Vocabulary: testVocabulary, Config: config.Default(), Logger: quietLogger()})
	if err != nil {
		t.Fatalf("daemon.New: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- revived.Run(ctx) }()
	waitForSocket(t, subject.paths.Socket)
	connection, err = client.Dial(context.Background(), client.Options{Socket: subject.paths.Socket, Logger: quietLogger()})
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer connection.Close()
	after := mustState(t, connection)
	if after.Revision != before.Revision || after.Generation != before.Generation {
		t.Fatalf("the history must survive: %+v then %+v", before, after)
	}
	if after.State.Theme.Flavor != "frappe" || len(after.State.Exclusions) != 1 {
		t.Fatalf("the selection must survive: %+v", after.State)
	}
	// The next change continues the same history rather than starting a new one.
	macchiato := "macchiato"
	updated, err := connection.SetTheme(context.Background(), protocol.SetThemeParams{Flavor: &macchiato})
	if err != nil {
		t.Fatalf("set-theme after restart: %v", err)
	}
	if updated.Revision != before.Revision+1 || updated.Generation != before.Generation {
		t.Fatalf("the revision must continue: %+v", updated)
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatalf("shutdown: %v", err)
	}
}
