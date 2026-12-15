// Package client is the IPC client library: what a terminal, the native messaging host
// and any other local tool uses to speak to the daemon.
//
// It implements the client half of docs/native/ipc-protocol.md — one request per id, a
// reply route, and a subscription that keeps only the newest pending event, exactly
// like the daemon's side of the same contract.
package client

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"os"
	"sync"
	"time"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/protocol"
)

// Options configures a connection.
type Options struct {
	Socket string
	// Source labels every request this client sends: protocol.SourceCLI for a terminal,
	// protocol.SourceHost for the native messaging host.
	Source string
	Logger *slog.Logger
}

// Client is one connection to the daemon.
type Client struct {
	socket net.Conn
	source string
	logger *slog.Logger

	mu      sync.Mutex
	pending map[string]chan *protocol.Response
	nextID  uint64
	err     error

	events    chan protocol.Event
	done      chan struct{}
	closeOnce sync.Once
}

// Dial connects and starts the reader that routes replies and events.
func Dial(ctx context.Context, options Options) (*Client, error) {
	if options.Socket == "" {
		return nil, errors.New("client needs a socket path")
	}
	if options.Source == "" {
		options.Source = protocol.SourceCLI
	}
	if options.Logger == nil {
		options.Logger = slog.Default()
	}
	dialer := net.Dialer{Timeout: 5 * time.Second}
	socket, err := dialer.DialContext(ctx, "unix", options.Socket)
	if err != nil {
		return nil, fmt.Errorf("cannot reach the daemon at %s: %w", options.Socket, err)
	}
	client := &Client{
		socket:  socket,
		source:  options.Source,
		logger:  options.Logger,
		pending: map[string]chan *protocol.Response{},
		events:  make(chan protocol.Event, 64),
		done:    make(chan struct{}),
	}
	go client.read()
	return client, nil
}

// Err reports why the connection ended, once it has.
func (c *Client) Err() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.err
}

// Events is the stream of state pushes; it is closed when the connection ends, which is
// what tells a subscriber to reconnect.
func (c *Client) Events() <-chan protocol.Event { return c.events }

// Close shuts the connection down; it is safe to call more than once.
func (c *Client) Close() error {
	var err error
	c.closeOnce.Do(func() {
		close(c.done)
		err = c.socket.Close()
	})
	return err
}

// Call sends one request and decodes its result into out (which may be nil).
func (c *Client) Call(ctx context.Context, method string, params any, out any) error {
	request := struct {
		Version int    `json:"v"`
		ID      string `json:"id"`
		Method  string `json:"method"`
		Source  string `json:"source"`
		Params  any    `json:"params,omitempty"`
	}{
		Version: protocol.Version,
		ID:      c.nextRequestID(),
		Method:  method,
		Source:  c.source,
		Params:  params,
	}
	id := request.ID
	reply := make(chan *protocol.Response, 1)
	c.mu.Lock()
	if c.err != nil {
		err := c.err
		c.mu.Unlock()
		return fmt.Errorf("the connection is closed: %w", err)
	}
	c.pending[id] = reply
	c.mu.Unlock()

	line, err := json.Marshal(request)
	if err != nil {
		c.forget(id)
		return err
	}
	if _, err := c.socket.Write(append(line, '\n')); err != nil {
		c.forget(id)
		return fmt.Errorf("cannot send %s: %w", method, err)
	}

	select {
	case response := <-reply:
		if !response.OK {
			if response.Error != nil {
				return response.Error
			}
			return errors.New("the daemon refused the request without a reason")
		}
		if out == nil {
			return nil
		}
		return decodeResult(response.Result, out)
	case <-ctx.Done():
		c.forget(id)
		return ctx.Err()
	case <-c.done:
		c.forget(id)
		if err := c.Err(); err != nil {
			return fmt.Errorf("the connection ended: %w", err)
		}
		return errors.New("the connection ended")
	}
}

// Subscribe asks for the current state and then every change, which is how a native
// messaging host follows the revision.
func (c *Client) Subscribe(ctx context.Context, params protocol.SubscribeParams) (*protocol.SubscribeResult, error) {
	var result protocol.SubscribeResult
	if err := c.Call(ctx, protocol.MethodSubscribe, params, &result); err != nil {
		return nil, err
	}
	return &result, nil
}

// State asks for the current selection.
func (c *Client) State(ctx context.Context) (*protocol.StateView, error) {
	var view protocol.StateView
	if err := c.Call(ctx, protocol.MethodGetState, nil, &view); err != nil {
		return nil, err
	}
	return &view, nil
}

// Status asks the daemon about itself.
func (c *Client) Status(ctx context.Context) (*protocol.StatusResult, error) {
	var status protocol.StatusResult
	if err := c.Call(ctx, protocol.MethodStatus, nil, &status); err != nil {
		return nil, err
	}
	return &status, nil
}

// SetTheme changes at least one field of the appearance group.
func (c *Client) SetTheme(ctx context.Context, params protocol.SetThemeParams) (*protocol.StateView, error) {
	var view protocol.StateView
	if err := c.Call(ctx, protocol.MethodSetTheme, params, &view); err != nil {
		return nil, err
	}
	return &view, nil
}

// SetExclusion adds or removes one domain.
func (c *Client) SetExclusion(ctx context.Context, domain string, exclude bool) (*protocol.ExclusionsResult, error) {
	method := protocol.MethodIncludeDomain
	if exclude {
		method = protocol.MethodExcludeDomain
	}
	var result protocol.ExclusionsResult
	if err := c.Call(ctx, method, protocol.DomainParams{Domain: domain}, &result); err != nil {
		return nil, err
	}
	return &result, nil
}

func (c *Client) nextRequestID() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.nextID++
	return fmt.Sprintf("c%d.%d", os.Getpid(), c.nextID)
}

func (c *Client) forget(id string) {
	c.mu.Lock()
	delete(c.pending, id)
	c.mu.Unlock()
}

// read is the single reader: replies go to the caller that is waiting for their id,
// events go to the subscriber's channel. A full event buffer drops the oldest event,
// because a state is complete and only the newest one matters.
func (c *Client) read() {
	defer func() {
		close(c.events)
		c.Close()
	}()
	scanner := bufio.NewScanner(c.socket)
	scanner.Buffer(make([]byte, 0, 8192), protocol.MaxLineBytes*4)
	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}
		var envelope struct {
			Event *string `json:"event"`
			ID    string  `json:"id"`
		}
		if err := json.Unmarshal(line, &envelope); err != nil {
			c.logger.Debug("ignoring an unparseable line from the daemon", "error", err)
			continue
		}
		if envelope.Event != nil {
			var event protocol.Event
			if err := json.Unmarshal(line, &event); err != nil {
				c.logger.Debug("ignoring an unparseable event", "error", err)
				continue
			}
			c.deliver(event)
			continue
		}
		var response protocol.Response
		if err := json.Unmarshal(line, &response); err != nil {
			c.logger.Debug("ignoring an unparseable reply", "error", err)
			continue
		}
		c.mu.Lock()
		waiter, ok := c.pending[response.ID]
		if ok {
			delete(c.pending, response.ID)
		}
		c.mu.Unlock()
		if !ok {
			c.logger.Debug("ignoring a reply nobody is waiting for", "id", response.ID)
			continue
		}
		waiter <- &response
	}
	c.mu.Lock()
	c.err = scanner.Err()
	c.mu.Unlock()
}

func (c *Client) deliver(event protocol.Event) {
	select {
	case c.events <- event:
		return
	default:
	}
	// Keep the newest state: drop the one that has been overtaken.
	select {
	case <-c.events:
	default:
	}
	select {
	case c.events <- event:
	default:
	}
}

func decodeResult(raw any, out any) error {
	data, err := json.Marshal(raw)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("the daemon's reply does not match what this client expects: %w", err)
	}
	return nil
}
