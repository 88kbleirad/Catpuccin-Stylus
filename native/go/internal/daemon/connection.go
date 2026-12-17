package daemon

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"sync"
	"syscall"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/protocol"
)

// connection is one accepted client: a reader that validates and answers, and a writer
// that drains at most one pending event.
type connection struct {
	daemon *Daemon
	id     uint64
	socket net.Conn

	out       chan *protocol.Event
	done      chan struct{}
	closeOnce sync.Once
	writeMu   sync.Mutex

	mu         sync.Mutex
	subscribed bool
	role       string
	profile    string
}

func newConnection(d *Daemon, id uint64, socket net.Conn) *connection {
	return &connection{
		daemon: d,
		id:     id,
		socket: socket,
		out:    make(chan *protocol.Event, protocol.SubscribeEventBuffer),
		done:   make(chan struct{}),
		role:   "unset",
	}
}

func (c *connection) send(value any) error {
	line, err := marshalLine(value)
	if err != nil {
		return err
	}
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_, err = c.socket.Write(line)
	return err
}

// writer serialises events for this client. Because at most one event is pending,
// a burst of changes collapses into the newest state: the client applies what it
// receives and never has to replay intermediate revisions.
func (c *connection) writer() {
	for {
		select {
		case event := <-c.out:
			if err := c.send(event); err != nil {
				c.close("the event could not be written")
				return
			}
		case <-c.done:
			return
		}
	}
}

func (c *connection) push(event *protocol.Event) {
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

// reader turns lines into replies until the client goes away.
func (c *connection) reader() {
	defer c.close("the client disconnected")
	scanner := bufio.NewScanner(c.socket)
	scanner.Buffer(make([]byte, 0, 8192), protocol.MaxLineBytes)
	for scanner.Scan() {
		c.daemon.touch()
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		reply := c.daemon.handle(c, line)
		if reply == nil {
			continue
		}
		if err := c.send(reply); err != nil {
			return
		}
	}
	if err := scanner.Err(); err != nil && errors.Is(err, bufio.ErrTooLong) {
		// A scanner cannot resume after this, so the refusal is the last thing the
		// client hears on this connection.
		_ = c.send(protocol.Response{
			Version: protocol.Version,
			OK:      false,
			Error:   protocol.Errorf(protocol.CodeBadRequest, "request line exceeds %d bytes", protocol.MaxLineBytes),
		})
	}
}

func (c *connection) close(reason string) {
	c.closeOnce.Do(func() {
		close(c.done)
		_ = c.socket.Close()
		c.daemon.remove(c)
		c.daemon.logger.Debug("client closed", "connection", c.id, "reason", reason)
	})
}

func (c *connection) subscription() (bool, string, string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.subscribed, c.role, c.profile
}

func marshalLine(value any) ([]byte, error) {
	line, err := json.Marshal(value)
	if err != nil {
		return nil, fmt.Errorf("cannot serialize the reply: %w", err)
	}
	return append(line, '\n'), nil
}

// writeLine is the unshared path, used only to refuse a connection that was never
// admitted.
func writeLine(socket net.Conn, value any) error {
	line, err := marshalLine(value)
	if err != nil {
		return err
	}
	_, err = socket.Write(line)
	return err
}

// peerUID asks the kernel who connected, so the socket's mode is not the only thing
// standing between another user and the theme.
func peerUID(socket net.Conn) (uint32, bool) {
	unixSocket, ok := socket.(*net.UnixConn)
	if !ok {
		return 0, false
	}
	raw, err := unixSocket.SyscallConn()
	if err != nil {
		return 0, false
	}
	var uid uint32
	var inner error
	if err := raw.Control(func(fd uintptr) {
		credentials, credErr := syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
		if credErr != nil {
			inner = credErr
			return
		}
		uid = credentials.Uid
	}); err != nil || inner != nil {
		return 0, false
	}
	return uid, true
}
