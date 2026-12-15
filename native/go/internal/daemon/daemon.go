// Package daemon is the state authority: it owns the state file, the revision, the
// fan-out to subscribers, and the socket the user's CLI speaks to.
//
// Responsibilities, boundaries and lifecycle are specified in
// docs/native/architecture.md, ipc-protocol.md, lifecycle.md and security.md. This
// package implements exactly those: it never touches a browser API, never runs a
// command, never opens a network socket, and holds no state outside the file it owns.
package daemon

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/config"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/notify"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/protocol"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/state"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/version"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/vocabulary"
)

// Options configures one daemon process.
type Options struct {
	Paths        state.Paths
	Vocabulary   *vocabulary.Vocabulary
	Config       config.Config
	ConfigLoaded bool
	Logger       *slog.Logger
	// IdleExit is how long the daemon may sit with no client before it exits; zero
	// means it stays until it is asked to stop. A socket unit keeps the socket either
	// way, so this is a memory-versus-latency choice, not a correctness one.
	IdleExit time.Duration
	// RequireActivation makes a missing inherited socket fatal, for the shipped unit
	// where binding our own socket would silently bypass the unit's permissions.
	RequireActivation bool
}

// Daemon is the runtime state of one process.
type Daemon struct {
	options Options
	store   *state.Store
	logger  *slog.Logger

	mu        sync.Mutex
	selection state.State
	policy    *config.Policy
	clients   map[*connection]struct{}
	sequence  uint64

	socket        string
	activated     bool
	ownSocketPath string
	started       time.Time
	lastActivity  atomic.Int64
	tooMany       atomic.Uint64

	done   chan struct{}
	closer sync.Once
	wg     sync.WaitGroup
}

// New loads the persisted selection and prepares the daemon. It does not listen: a
// caller can install its signal handlers first, so a stop request during start-up is
// never lost.
func New(options Options) (*Daemon, error) {
	if options.Vocabulary == nil {
		return nil, errors.New("daemon needs the generated vocabulary")
	}
	if options.Logger == nil {
		options.Logger = slog.Default()
	}
	base := state.NewStore(options.Paths.State)
	defaultFlavor := options.Vocabulary.DefaultFlavor()
	settings, notes, err := base.Load(state.New(state.NewGeneration(), defaultFlavor), options.Vocabulary, protocol.MaxExclusions)
	if err != nil {
		return nil, err
	}
	for _, note := range notes {
		options.Logger.Warn("state", "detail", note, "path", base.Path())
	}
	policy := options.Config.Policy()
	return &Daemon{
		options:   options,
		store:     base,
		logger:    options.Logger,
		selection: settings,
		policy:    &policy,
		clients:   map[*connection]struct{}{},
		started:   time.Now(),
		done:      make(chan struct{}),
	}, nil
}

// Socket is the path the daemon serves; it is only known after Run has listened.
func (d *Daemon) Socket() string { return d.socket }

// Reload applies a new policy without disturbing the selection or the subscribers. An
// invalid policy is refused and the previous one is kept, because a reload that failed
// must not change what the daemon may touch.
func (d *Daemon) Reload(cfg config.Config, loaded bool) error {
	if err := cfg.Validate(); err != nil {
		return err
	}
	policy := cfg.Policy()
	d.mu.Lock()
	d.policy = &policy
	d.options.Config = cfg
	d.options.ConfigLoaded = loaded
	selection := d.selection
	d.mu.Unlock()
	// Subscribers must be able to act on the new policy immediately.
	d.broadcast(selection, protocol.SourceSystem)
	d.logger.Info("policy reloaded", "genericFallback", cfg.GenericFallback, "experimentalAdapters", cfg.ExperimentalAdapters, "source", policySource(loaded))
	return nil
}

// Run listens, serves until the context is cancelled or the idle window passes, and
// then shuts down: stop accepting, close every client, wait for their goroutines, and
// remove the socket only if this process created it.
func (d *Daemon) Run(ctx context.Context) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	if stale := d.store.CleanStaleTemp(); len(stale) > 0 {
		d.logger.Info("removed a state file a previous run left behind", "count", len(stale), "first", stale[0])
	}

	listener, err := d.listen()
	if err != nil {
		return err
	}
	d.socket = listener.Addr().String()
	d.touch()

	d.logger.Info("listening",
		"path", d.socket,
		"socketActivated", d.activated,
		"protocol", version.Protocol,
		"generation", d.selection.Generation,
		"revision", d.selection.Revision,
		"flavours", len(d.options.Vocabulary.Flavors()),
		"maxClients", d.options.Config.MaxClients,
		"idleExitMs", d.options.IdleExit.Milliseconds(),
	)
	if err := notify.Ready(); err != nil {
		d.logger.Warn("could not notify the service manager", "error", err)
	}
	_ = notify.Status(fmt.Sprintf("revision %d, %s", d.selection.Revision, d.selection.Theme.Flavor))

	go func() {
		<-ctx.Done()
		// Closing the listener is what unblocks Accept; it is the only signal the
		// accept loop needs.
		listener.Close()
	}()
	if d.options.IdleExit > 0 {
		go d.reapIdle(ctx, cancel)
	}

	for {
		socket, err := listener.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				break
			}
			d.logger.Error("accept failed", "error", err)
			break
		}
		d.touch()
		if err := d.admit(socket); err != nil {
			d.logger.Warn("refused a connection", "error", err)
		}
	}
	d.teardown()
	return nil
}

// teardown is the shutdown path, shared by a signal, an idle exit and an accept
// failure, so every route out of Run cleans up the same things.
func (d *Daemon) teardown() {
	d.closer.Do(func() { close(d.done) })
	_ = notify.Stopping()

	d.mu.Lock()
	open := make([]*connection, 0, len(d.clients))
	for client := range d.clients {
		open = append(open, client)
	}
	revision := d.selection.Revision
	d.mu.Unlock()
	for _, client := range open {
		client.close("daemon is shutting down")
	}
	d.wg.Wait()

	// net.UnixListener already unlinks the node it created on Close; this covers the
	// case where the listener was replaced or the node survived something else.
	socketGone := d.ownSocketPath == ""
	if d.ownSocketPath != "" {
		_ = os.Remove(d.ownSocketPath)
		if _, err := os.Lstat(d.ownSocketPath); errors.Is(err, fs.ErrNotExist) {
			socketGone = true
		}
	}
	d.logger.Info("stopped",
		"clients", len(open),
		"revision", revision,
		"ownSocketRemoved", socketGone,
		"tooManyClientsRefused", d.tooMany.Load(),
	)
}

// reapIdle exits the process once nobody has been connected for the configured window.
func (d *Daemon) reapIdle(ctx context.Context, cancel context.CancelFunc) {
	ticker := time.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			d.mu.Lock()
			live := len(d.clients)
			d.mu.Unlock()
			if live > 0 {
				continue
			}
			if d.idleFor() >= d.options.IdleExit {
				d.logger.Info("no client for the idle window; exiting", "idleExit", d.options.IdleExit, "theSocketStays", d.activated)
				cancel()
				return
			}
		}
	}
}

func (d *Daemon) idleFor() time.Duration {
	return time.Duration(time.Now().UnixNano() - d.lastActivity.Load())
}

func (d *Daemon) touch() { d.lastActivity.Store(time.Now().UnixNano()) }

// listen takes the socket from the service manager when there is one, and only
// otherwise binds it itself. The two paths differ in who owns the file: an inherited
// socket is never unlinked by this process (systemd's socket unit owns it), while a
// self-bound one is removed on the way out so the next run starts clean.
func (d *Daemon) listen() (net.Listener, error) {
	if fd, ok := activationFD(); ok {
		file := os.NewFile(fd, "systemd-listen-fd")
		if file == nil {
			return nil, errors.New("socket activation was requested but file descriptor 3 is not open")
		}
		listener, err := net.FileListener(file)
		file.Close()
		if err != nil {
			return nil, fmt.Errorf("the inherited listening socket is not usable: %w", err)
		}
		d.activated = true
		return listener, nil
	}
	if d.options.RequireActivation {
		return nil, errors.New("no listening socket was inherited (LISTEN_FDS is unset) and --systemd forbids binding one")
	}

	path := d.options.Paths.Socket
	if err := state.EnsureDir(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	if _, err := os.Lstat(path); err == nil {
		// A node somebody answers on is another daemon; a node nobody answers on is a
		// left-over from a crash and is ours to replace.
		if probe, dialErr := net.DialTimeout("unix", path, 500*time.Millisecond); dialErr == nil {
			probe.Close()
			return nil, fmt.Errorf("another daemon is already listening on %s", path)
		}
		if err := os.Remove(path); err != nil {
			return nil, fmt.Errorf("cannot replace the stale socket %s: %w", path, err)
		}
	}
	listener, err := net.Listen("unix", path)
	if err != nil {
		return nil, fmt.Errorf("cannot listen on %s: %w", path, err)
	}
	if err := os.Chmod(path, 0o600); err != nil {
		listener.Close()
		return nil, err
	}
	d.ownSocketPath = path
	return listener, nil
}

// activationFD implements the socket-activation contract: the manager passes the
// listening socket as descriptor 3 with LISTEN_FDS/LISTEN_PID set.
func activationFD() (uintptr, bool) {
	if os.Getenv("LISTEN_FDS") == "" {
		return 0, false
	}
	if pid := os.Getenv("LISTEN_PID"); pid != "" && pid != fmt.Sprint(os.Getpid()) {
		return 0, false
	}
	return 3, os.Getenv("LISTEN_FDS") != "0"
}

// admit accepts one connection, after the kernel has told us who it is.
func (d *Daemon) admit(socket net.Conn) error {
	uid, ok := peerUID(socket)
	if !ok {
		socket.Close()
		return errors.New("cannot read the peer credentials; closing")
	}
	if uid != uint32(os.Getuid()) {
		socket.Close()
		return fmt.Errorf("peer uid %d is not ours (%d)", uid, os.Getuid())
	}

	d.mu.Lock()
	full := len(d.clients) >= d.options.Config.MaxClients
	var client *connection
	if !full {
		d.sequence++
		client = newConnection(d, d.sequence, socket)
		d.clients[client] = struct{}{}
	}
	d.mu.Unlock()
	if full {
		d.tooMany.Add(1)
		// The reply is best-effort: the client is being refused, not served.
		_ = writeLine(socket, protocol.Response{
			Version: protocol.Version,
			OK:      false,
			Error:   protocol.Errorf(protocol.CodeTooManyClients, "this daemon serves at most %d clients", d.options.Config.MaxClients),
		})
		socket.Close()
		return fmt.Errorf("connection cap of %d reached", d.options.Config.MaxClients)
	}
	d.wg.Add(1)
	go func() {
		defer d.wg.Done()
		client.writer()
	}()
	d.wg.Add(1)
	go func() {
		defer d.wg.Done()
		client.reader()
	}()
	return nil
}

func (d *Daemon) remove(client *connection) {
	d.mu.Lock()
	delete(d.clients, client)
	d.mu.Unlock()
	d.touch()
}

func policySource(loaded bool) string {
	if loaded {
		return "config.json"
	}
	return "built-in defaults"
}
