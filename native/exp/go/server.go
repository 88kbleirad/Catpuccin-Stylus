package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"log"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

// server is the state authority: it serialises every mutation, persists it before
// it is acknowledged, and fans the new revision out to every subscriber. A native
// messaging host is one client; the CLI is another.
type server struct {
	store     *Store
	names     *Names
	idle      time.Duration
	socket    string
	activated bool
	started   time.Time
	lastAct   atomic.Int64

	mu      sync.Mutex
	state   State
	clients map[*client]struct{}
	seq     uint64
}

type client struct {
	id   uint64
	conn net.Conn
	srv  *server

	out       chan *Event
	done      chan struct{}
	closeOnce sync.Once
	wmu       sync.Mutex

	mu         sync.Mutex
	subscribed bool
	role       string
	profile    string
}

const sourceUnknown = "unknown"

var knownSources = map[string]bool{"cli": true, "host": true, "system": true, "test": true}

func sourceOf(requested string) string {
	if knownSources[requested] {
		return requested
	}
	return sourceUnknown
}

func runDaemon(socketOverride, stateOverride, flavorsPath string, idle time.Duration) error {
	paths := defaultPaths(socketOverride, stateOverride)
	if flavorsPath == "" {
		flavorsPath = os.Getenv("CATPPUCCIN_STYLUS_FLAVORS")
	}
	names, err := loadNames(flavorsPath)
	if err != nil {
		return err
	}
	store := &Store{path: paths.state}
	state, notes := store.Load(defaultState(), names)
	for _, note := range notes {
		log.Printf("state: %s", note)
	}

	listener, activated, err := openListener(paths.socket)
	if err != nil {
		return err
	}
	if activated {
		// The unit that created the socket knows where it is; the daemon reads the
		// address back from the descriptor instead of assuming the default path.
		if addr := listener.Addr(); addr != nil {
			paths.socket = addr.String()
		}
	}
	srv := &server{
		store:     store,
		names:     names,
		idle:      idle,
		socket:    paths.socket,
		activated: activated,
		started:   time.Now(),
		state:     state,
		clients:   map[*client]struct{}{},
	}
	srv.touch()
	origin := "bound"
	if activated {
		origin = "inherited from systemd socket activation"
	}
	log.Printf("listening on %s (%s, protocol %d, generation %s, revision %d, %d flavour(s))",
		paths.socket, origin, protocolVersion, state.Generation, state.Revision, len(names.flavorsList()))
	if idle > 0 {
		go srv.reap()
	}
	for {
		conn, err := listener.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return nil
			}
			return err
		}
		srv.touch()
		if uid, ok := peerUID(conn); !ok || uid != uint32(os.Getuid()) {
			log.Printf("refusing connection: peer uid %d (check ok=%v), ours %d", uid, ok, os.Getuid())
			conn.Close()
			continue
		}
		srv.admit(conn)
	}
}

func (s *server) admit(conn net.Conn) {
	id := atomic.AddUint64(&s.seq, 1)
	c := &client{id: id, conn: conn, srv: s, out: make(chan *Event, 1), done: make(chan struct{}), role: "unset"}
	s.mu.Lock()
	full := len(s.clients) >= maxClients
	if !full {
		s.clients[c] = struct{}{}
	}
	s.mu.Unlock()
	if full {
		_ = c.send(errorResponse("", codeTooManyClients, "the daemon serves at most "+strconv.Itoa(maxClients)+" clients"))
		conn.Close()
		return
	}
	go c.writer()
	go c.reader()
}

// --- listener ----------------------------------------------------------------

// systemd socket activation hands the listening socket over as fd 3 with
// LISTEN_FDS/LISTEN_PID set; nothing else changes about the process.
func activatedFD() (uintptr, bool) {
	if os.Getenv("LISTEN_FDS") == "" {
		return 0, false
	}
	if pid := os.Getenv("LISTEN_PID"); pid != "" && pid != strconv.Itoa(os.Getpid()) {
		return 0, false
	}
	count, err := strconv.Atoi(os.Getenv("LISTEN_FDS"))
	if err != nil || count < 1 {
		return 0, false
	}
	return 3, true
}

func openListener(path string) (net.Listener, bool, error) {
	if fd, ok := activatedFD(); ok {
		file := os.NewFile(fd, "systemd-listen-fd")
		if file == nil {
			return nil, false, errors.New("socket activation was requested but fd 3 is not open")
		}
		listener, err := net.FileListener(file)
		file.Close()
		if err != nil {
			return nil, false, errors.New("inherited listener is not usable: " + err.Error())
		}
		return listener, true, nil
	}
	dir := filepath.Dir(path)
	fresh := false
	if _, err := os.Stat(dir); os.IsNotExist(err) {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, false, err
		}
		fresh = true
	}
	if fresh {
		if err := os.Chmod(dir, 0o700); err != nil {
			return nil, false, err
		}
	}
	if _, err := os.Lstat(path); err == nil {
		// A socket file with a live peer is another daemon; a stale file is not.
		if conn, derr := net.DialTimeout("unix", path, 500*time.Millisecond); derr == nil {
			conn.Close()
			return nil, false, errors.New("another daemon already listens on " + path)
		}
		if rerr := os.Remove(path); rerr != nil {
			return nil, false, rerr
		}
	}
	listener, err := net.Listen("unix", path)
	if err != nil {
		return nil, false, err
	}
	if err := os.Chmod(path, 0o600); err != nil {
		listener.Close()
		return nil, false, err
	}
	return listener, false, nil
}

// peerUID reads the kernel's own record of who connected, so the daemon does not
// rely on the socket's mode alone.
func peerUID(conn net.Conn) (uint32, bool) {
	unixConn, ok := conn.(*net.UnixConn)
	if !ok {
		return 0, false
	}
	raw, err := unixConn.SyscallConn()
	if err != nil {
		return 0, false
	}
	var uid uint32
	var inner error
	if err := raw.Control(func(fd uintptr) {
		cred, cerr := syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
		if cerr != nil {
			inner = cerr
			return
		}
		uid = cred.Uid
	}); err != nil || inner != nil {
		return 0, false
	}
	return uid, true
}

// --- idle --------------------------------------------------------------------

func (s *server) touch() {
	s.lastAct.Store(time.Now().UnixNano())
}

func (s *server) reap() {
	for {
		time.Sleep(50 * time.Millisecond)
		s.mu.Lock()
		live := len(s.clients)
		s.mu.Unlock()
		if live == 0 && time.Duration(time.Now().UnixNano()-s.lastAct.Load()) >= s.idle {
			log.Printf("no client for %s; exiting (the socket unit keeps accepting)", s.idle)
			os.Exit(0)
		}
	}
}

// --- per-connection ----------------------------------------------------------

func (c *client) send(value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	data = append(data, '\n')
	c.wmu.Lock()
	defer c.wmu.Unlock()
	_, err = c.conn.Write(data)
	return err
}

func (c *client) writer() {
	for {
		select {
		case event := <-c.out:
			if err := c.send(event); err != nil {
				c.close()
				return
			}
		case <-c.done:
			return
		}
	}
}

// push keeps at most one unsent event per client: a newer revision supersedes one
// that has not been written yet, so a burst of switches cannot queue a stale state
// behind a fresh one.
func (c *client) push(event *Event) {
	select {
	case c.out <- event:
		return
	default:
	}
	select {
	case <-c.out:
	default:
	}
	select {
	case c.out <- event:
	default:
	}
}

func (c *client) close() {
	c.closeOnce.Do(func() {
		close(c.done)
		c.conn.Close()
		c.srv.mu.Lock()
		delete(c.srv.clients, c)
		c.srv.mu.Unlock()
		c.srv.touch()
	})
}

func (c *client) reader() {
	defer c.close()
	scan := bufio.NewScanner(c.conn)
	scan.Buffer(make([]byte, 0, 8192), maxLineBytes)
	for scan.Scan() {
		c.srv.touch()
		line := bytes.TrimSpace(scan.Bytes())
		if len(line) == 0 {
			continue
		}
		reply := c.srv.handle(c, line)
		if reply == nil {
			continue
		}
		if err := c.send(reply); err != nil {
			return
		}
	}
	if err := scan.Err(); err != nil && errors.Is(err, bufio.ErrTooLong) {
		_ = c.send(errorResponse("", codeBadRequest, "request line exceeds "+strconv.Itoa(maxLineBytes)+" bytes"))
	}
}

// --- request handling --------------------------------------------------------

func (s *server) handle(c *client, line []byte) *Response {
	var request Request
	if err := json.Unmarshal(line, &request); err != nil {
		return errorResponse("", codeBadRequest, "request must be a JSON object")
	}
	if request.V == nil || *request.V != protocolVersion {
		got := "absent"
		if request.V != nil {
			got = strconv.Itoa(*request.V)
		}
		return errorResponse(safeID(request.ID), codeUnsupported,
			"protocol version "+got+" is not supported; this daemon speaks "+strconv.Itoa(protocolVersion))
	}
	if !idRe.MatchString(request.ID) {
		return errorResponse("", codeBadRequest, "id must match [A-Za-z0-9_.:-] with 1..64 characters")
	}
	source := sourceOf(request.Source)

	switch request.Method {
	case "get-state":
		return &Response{V: protocolVersion, ID: request.ID, OK: true, Result: s.stateResult()}

	case "status":
		return &Response{V: protocolVersion, ID: request.ID, OK: true, Result: s.statusResult()}

	case "set-theme":
		var params SetThemeParams
		if err := decodeParams(request.Params, &params); err != nil {
			return errorResponse(request.ID, codeInvalidParams, err.Error())
		}
		if params.Flavor == nil && params.Accent == nil && params.SquareUI == nil && params.Typography == nil {
			return errorResponse(request.ID, codeInvalidParams, "set-theme needs at least one of flavor, accent, squareUI, typography")
		}
		if params.Flavor != nil && !s.names.hasFlavor(*params.Flavor) {
			return errorResponse(request.ID, codeUnknownFlavor,
				"unknown flavor "+strconv.Quote(*params.Flavor)+"; expected one of "+joinNames(s.names.flavorsList()))
		}
		if params.Accent != nil && !s.names.isAccent(*params.Accent) {
			return errorResponse(request.ID, codeUnknownAccent,
				"unknown accent "+strconv.Quote(*params.Accent)+"; expected one of "+joinNames(accentNames))
		}
		updated, problem := s.mutate(source, func(next *State) *ErrorBody {
			if params.Flavor != nil {
				next.Theme.Flavor = *params.Flavor
			}
			if params.Accent != nil {
				next.Theme.Accent = *params.Accent
			}
			if params.SquareUI != nil {
				next.UI.SquareUI = *params.SquareUI
			}
			if params.Typography != nil {
				next.UI.Typography = *params.Typography
			}
			return nil
		})
		if problem != nil {
			return &Response{V: protocolVersion, ID: request.ID, OK: false, Error: problem}
		}
		return &Response{V: protocolVersion, ID: request.ID, OK: true, Result: stateResultOf(updated)}

	case "exclude-domain", "include-domain":
		var params DomainParams
		if err := decodeParams(request.Params, &params); err != nil {
			return errorResponse(request.ID, codeInvalidParams, err.Error())
		}
		domain := params.Domain
		if !validDomain(domain) {
			return errorResponse(request.ID, codeNotADomain,
				"not a lowercase DNS name of at most 253 bytes: "+strconv.Quote(domain))
		}
		add := request.Method == "exclude-domain"
		updated, problem := s.mutate(source, func(next *State) *ErrorBody {
			if add {
				if contains(next.Exclusions, domain) {
					return nil
				}
				if len(next.Exclusions) >= maxExclusions {
					return newError(codeInternal, "at most "+strconv.Itoa(maxExclusions)+" exclusions are supported")
				}
				next.Exclusions = sortedUnique(append(next.Exclusions, domain))
				return nil
			}
			next.Exclusions = without(next.Exclusions, domain)
			return nil
		})
		if problem != nil {
			return &Response{V: protocolVersion, ID: request.ID, OK: false, Error: problem}
		}
		return &Response{V: protocolVersion, ID: request.ID, OK: true,
			Result: map[string]any{"generation": updated.Generation, "revision": updated.Revision, "exclusions": updated.Exclusions}}

	case "subscribe":
		var params SubscribeParams
		if err := decodeParams(request.Params, &params); err != nil {
			return errorResponse(request.ID, codeInvalidParams, err.Error())
		}
		role := params.Role
		if role != "cli" && role != "host" {
			role = "unset"
		}
		c.mu.Lock()
		c.subscribed = true
		c.role = role
		c.profile = truncate(params.Profile, maxProfileLen)
		c.mu.Unlock()
		s.mu.Lock()
		current := s.state
		s.mu.Unlock()
		resynced := params.Since == nil || *params.Since != current.Revision
		return &Response{V: protocolVersion, ID: request.ID, OK: true, Result: map[string]any{
			"generation": current.Generation,
			"revision":   current.Revision,
			"resynced":   resynced,
			"role":       role,
			"state":      &current,
		}}
	}
	return errorResponse(request.ID, codeUnknownMethod, "unknown method "+strconv.Quote(request.Method))
}

func (s *server) stateResult() map[string]any {
	s.mu.Lock()
	current := s.state
	s.mu.Unlock()
	return stateResultOf(&current)
}

func stateResultOf(state *State) map[string]any {
	return map[string]any{"generation": state.Generation, "revision": state.Revision, "state": state}
}

type statusResult struct {
	Daemon      string   `json:"daemon"`
	Version     string   `json:"version"`
	Protocol    int      `json:"protocol"`
	Generation  string   `json:"generation"`
	Revision    uint64   `json:"revision"`
	UpdatedAt   string   `json:"updatedAt"`
	UpdatedBy   string   `json:"updatedBy"`
	Clients     int      `json:"clients"`
	Subscribers int      `json:"subscribers"`
	MaxClients  int      `json:"maxClients"`
	UptimeMs    int64    `json:"uptimeMs"`
	Socket      string   `json:"socket"`
	Activated   bool     `json:"socketActivated"`
	Flavors     []string `json:"flavors"`
}

func (s *server) statusResult() statusResult {
	s.mu.Lock()
	current := s.state
	subscribers := 0
	for c := range s.clients {
		c.mu.Lock()
		if c.subscribed {
			subscribers++
		}
		c.mu.Unlock()
	}
	clients := len(s.clients)
	s.mu.Unlock()
	return statusResult{
		Daemon:      "catpuccin-stylusd",
		Version:     implementationVersion,
		Protocol:    protocolVersion,
		Generation:  current.Generation,
		Revision:    current.Revision,
		UpdatedAt:   current.UpdatedAt,
		UpdatedBy:   current.UpdatedBy,
		Clients:     clients,
		Subscribers: subscribers,
		MaxClients:  maxClients,
		UptimeMs:    time.Since(s.started).Milliseconds(),
		Socket:      s.socket,
		Activated:   s.activated,
		Flavors:     s.names.flavorsList(),
	}
}

// mutate is the only path that changes state: validate the whole patch, persist it
// with a bumped revision, and only then tell the subscribers. A failed write is an
// error and no revision happens.
func (s *server) mutate(source string, apply func(*State) *ErrorBody) (*State, *ErrorBody) {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := s.state
	next.Exclusions = append([]string(nil), s.state.Exclusions...)
	if problem := apply(&next); problem != nil {
		return nil, problem
	}
	next.Revision = s.state.Revision + 1
	next.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	next.UpdatedBy = source
	if err := s.store.Save(&next); err != nil {
		return nil, newError(codeInternal, "state could not be persisted: "+err.Error())
	}
	s.state = next
	event := &Event{V: protocolVersion, Event: "state", Source: source, Generation: next.Generation, Revision: next.Revision, State: &next}
	for c := range s.clients {
		c.mu.Lock()
		subscribed := c.subscribed
		c.mu.Unlock()
		if subscribed {
			c.push(event)
		}
	}
	return &next, nil
}

func decodeParams(raw json.RawMessage, target any) error {
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil
	}
	if err := json.Unmarshal(raw, target); err != nil {
		return errors.New("params do not match the method's schema: " + err.Error())
	}
	return nil
}

func joinNames(names []string) string {
	out := ""
	for i, name := range names {
		if i > 0 {
			out += ", "
		}
		out += name
	}
	return out
}
