//go:build !production

package host

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/protocol"
)

// Production archives build with -tags production, which excludes this bridge entirely.
const debugAvailable = true

// serveDebug is the test-only bridge the Phase 13 gates speak: one JSON object per line
// on a 0600 Unix socket, one line back. It exists so the gates that proved the browser
// behaviour can run against this host unchanged; a shipped host has it behind
// --allow-debug and the shipped unit never passes that flag.
//
// The bridge adds no capability: every message it accepts goes through exactly the same
// dispatch as a frame from the extension, and debug-* messages are only forwarded when
// the host was started with debugging enabled.
func (h *Host) serveDebug(ctx context.Context) {
	path := h.options.DebugSocket
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		h.logger.Error("debug bridge: cannot create its directory", "error", err, "path", path)
		return
	}
	if _, err := os.Lstat(path); err == nil {
		if probe, dialErr := net.DialTimeout("unix", path, 500*time.Millisecond); dialErr == nil {
			probe.Close()
			h.logger.Error("debug bridge: another process owns the socket, so the bridge is off", "path", path)
			return
		}
		_ = os.Remove(path)
	}
	listener, err := net.Listen("unix", path)
	if err != nil {
		h.logger.Error("debug bridge: cannot listen", "error", err, "path", path)
		return
	}
	if err := os.Chmod(path, 0o600); err != nil {
		listener.Close()
		return
	}
	h.logger.Info("debug bridge listening", "path", path)
	defer func() {
		listener.Close()
		_ = os.Remove(path)
	}()
	go func() {
		<-ctx.Done()
		listener.Close()
	}()

	for {
		connection, err := listener.Accept()
		if err != nil {
			return
		}
		go h.serveDebugConnection(connection)
	}
}

func (h *Host) serveDebugConnection(connection net.Conn) {
	defer connection.Close()
	var writeMu sync.Mutex
	respond := func(reply message) {
		payload, err := json.Marshal(reply)
		if err != nil {
			return
		}
		writeMu.Lock()
		defer writeMu.Unlock()
		_, _ = connection.Write(append(payload, '\n'))
	}

	scanner := bufio.NewScanner(connection)
	scanner.Buffer(make([]byte, 0, 8192), protocol.MaxLineBytes)
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		h.handle(line, respond)
	}
}
