// Package notify speaks the small part of the systemd notification protocol the
// daemon needs: telling the user manager that the listening socket is served
// (READY=1) and that the process is going away (STOPPING=1).
//
// It is deliberately tiny: one datagram to $NOTIFY_SOCKET, no libsystemd, no cgo. With
// no NOTIFY_SOCKET (a direct run, a test) every call is a no-op, which is what keeps
// the same binary usable both under systemd and from a shell.
package notify

import (
	"fmt"
	"net"
	"os"
	"time"
)

// Enabled reports whether a user manager asked to be notified.
func Enabled() bool { return os.Getenv("NOTIFY_SOCKET") != "" }

// Send writes one notification payload. An empty NOTIFY_SOCKET is not an error: it is
// the normal case outside systemd.
func Send(payload string) error {
	address := os.Getenv("NOTIFY_SOCKET")
	if address == "" {
		return nil
	}
	// An abstract socket name starts with '@' in systemd's convention; Go maps that
	// onto the Linux abstract namespace itself.
	socket, err := net.Dial("unixgram", address)
	if err != nil {
		return fmt.Errorf("cannot reach NOTIFY_SOCKET %s: %w", address, err)
	}
	defer socket.Close()
	if err := socket.SetWriteDeadline(time.Now().Add(2 * time.Second)); err != nil {
		return err
	}
	if _, err := socket.Write([]byte(payload)); err != nil {
		return fmt.Errorf("cannot notify %s: %w", address, err)
	}
	return nil
}

// Ready tells the manager the service is serving; a unit with Type=notify waits for
// it, so the first client is never served by a daemon that failed to load its state.
func Ready() error { return Send("READY=1\n") }

// Stopping is the courtesy notice before a clean exit.
func Stopping() error { return Send("STOPPING=1\n") }

// Status publishes a human-readable status line to `systemctl status`.
func Status(line string) error { return Send("STATUS=" + line + "\n") }
