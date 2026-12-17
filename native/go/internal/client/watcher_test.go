package client_test

import (
	"context"
	"io"
	"log/slog"
	"os"
	"path/filepath"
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

func pathsFor(t *testing.T) state.Paths {
	t.Helper()
	dir := t.TempDir()
	paths, _ := state.ResolvePaths(state.Overrides{
		Config: filepath.Join(dir, "config", "config.json"),
		State:  filepath.Join(dir, "state", "state.json"),
		Data:   filepath.Join(dir, "data"),
		Socket: filepath.Join(dir, "run", "control.sock"),
	})
	return paths
}

// serve starts one daemon and returns a function that stops it.
func serve(t *testing.T, paths state.Paths) func() {
	t.Helper()
	voc, err := vocabulary.Load(generated)
	if err != nil {
		t.Fatalf("vocabulary: %v", err)
	}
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
			t.Fatal("the daemon never started")
		}
		time.Sleep(5 * time.Millisecond)
	}
	stopped := false
	return func() {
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

// TestWatcherRidesOutARestart is the reconnection contract: a daemon that exits (an
// idle window, a crash, a systemctl restart) must cost the subscriber nothing but a
// resync, and the change made while it was gone must be delivered exactly once.
func TestWatcherRidesOutARestart(t *testing.T) {
	paths := pathsFor(t)
	stop := serve(t, paths)

	updates := make(chan update, 64)
	watcher := client.NewWatcher(client.WatchOptions{
		Socket:     paths.Socket,
		Source:     protocol.SourceHost,
		Role:       protocol.SourceHost,
		Profile:    "profile-a",
		Logger:     quiet(),
		Backoff:    20 * time.Millisecond,
		MaxBackoff: 100 * time.Millisecond,
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		_ = watcher.Watch(ctx, func(view protocol.StateView, resynced bool, source string) {
			flavor := ""
			generation := view.Generation
			if view.State != nil {
				flavor = view.State.Theme.Flavor
			}
			updates <- update{revision: view.Revision, resynced: resynced, flavor: flavor, source: source, generation: generation}
		})
	}()

	first := waitUpdate(t, updates)
	if first.revision != 0 || !first.resynced || first.flavor != "mocha" {
		t.Fatalf("the first state must be a resync of the defaults: %+v", first)
	}
	generation := first.generation

	// One change while the daemon is up.
	connection, err := client.Dial(context.Background(), client.Options{Socket: paths.Socket, Source: protocol.SourceCLI, Logger: quiet()})
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	latte := "latte"
	if _, err := connection.SetTheme(context.Background(), protocol.SetThemeParams{Flavor: &latte}); err != nil {
		t.Fatalf("set-theme: %v", err)
	}
	connection.Close()
	applied := waitUpdate(t, updates)
	if applied.revision != 1 || applied.resynced || applied.flavor != "latte" || applied.source != protocol.SourceCLI {
		t.Fatalf("the change must arrive without a resync: %+v", applied)
	}

	// The daemon goes away, and a new one takes over the same state.
	stop()
	stop = serve(t, paths)
	defer stop()

	back := waitUpdate(t, updates)
	// The client already holds revision 1 of this generation, so reconnecting is not a
	// resync: the sheets in the browser are still the right ones.
	if back.resynced || back.revision != 1 || back.flavor != "latte" {
		t.Fatalf("a reconnect at the same revision must not ask for a resync: %+v", back)
	}
	if back.generation != generation {
		t.Fatalf("a clean restart must keep the generation: %s then %s", generation, back.generation)
	}

	// A change after the restart is delivered on the new connection.
	connection, err = client.Dial(context.Background(), client.Options{Socket: paths.Socket, Source: protocol.SourceCLI, Logger: quiet()})
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer connection.Close()
	frappe := "frappe"
	if _, err := connection.SetTheme(context.Background(), protocol.SetThemeParams{Flavor: &frappe}); err != nil {
		t.Fatalf("set-theme: %v", err)
	}
	after := waitUpdate(t, updates)
	if after.revision != 2 || after.resynced || after.flavor != "frappe" {
		t.Fatalf("the change after the restart must arrive as a change: %+v", after)
	}
	if after.generation != generation {
		t.Fatalf("the history must continue: %s then %s", generation, after.generation)
	}

	// Losing the history must force a resync even though the revision went backwards:
	// that is what the generation is for.
	stop()
	if err := os.WriteFile(paths.State, []byte("{ not json\n"), 0o600); err != nil {
		t.Fatalf("cannot damage the state file: %v", err)
	}
	stop = serve(t, paths)
	defer stop()
	lost := waitUpdate(t, updates)
	if !lost.resynced || lost.revision != 0 || lost.flavor != "mocha" {
		t.Fatalf("a lost history must resync the defaults: %+v", lost)
	}
	if lost.generation == generation {
		t.Fatalf("a lost history must have its own generation, still %s", lost.generation)
	}
}

// update is what the watcher reported: the revision to apply, whether the caller had
// to re-apply everything, and the flavour it carried.
type update struct {
	revision   uint64
	resynced   bool
	flavor     string
	source     string
	generation string
}

func waitUpdate(t *testing.T, updates <-chan update) update {
	t.Helper()
	select {
	case got := <-updates:
		return got
	case <-time.After(5 * time.Second):
		t.Fatal("the watcher reported nothing")
		return update{}
	}
}
