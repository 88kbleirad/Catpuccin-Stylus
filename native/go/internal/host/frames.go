// Package host is the native messaging host: the process Firefox starts when the
// extension calls runtime.connectNative.
//
// Its whole job is translation. Firefox frames arrive on stdin, the daemon's state
// arrives over the control socket, and the host turns the second into the messages the
// extension understands (docs/native/ipc-protocol.md §7). It owns no state: the daemon
// is the single source of truth, and the extension keeps its own copy only so the
// chrome is never unthemed for the moment before the first push.
//
// stdout carries frames and nothing else; every diagnostic goes to stderr, which is
// what makes the stream safe to parse on the other side.
package host

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
)

const (
	// MaxFrameInbound bounds one frame from the extension. Firefox's own ceiling for an
	// extension-to-application message is 4 GiB, and a theme message is a few hundred
	// bytes, so this is a sanity bound rather than the protocol's limit: a frame that
	// claims more is a desynchronized stream, not a big request.
	MaxFrameInbound = 8 << 20
	// MaxFrameOutbound is Firefox's documented 1 MB ceiling for an
	// application-to-extension message. One flavour's compiled stylesheets are ~40 KB
	// today; a future adapter set must not cross this silently.
	MaxFrameOutbound = 1 << 20
)

// ErrEmptyFrame is a zero-length frame: the stream is aligned, the message is not.
var ErrEmptyFrame = errors.New("the extension sent an empty frame")

// ReadFrame reads one length-prefixed message: a 32-bit little-endian length followed by
// that many bytes of UTF-8 JSON. io.EOF means the port closed, which is how Firefox
// tells the host the browser is going away.
func ReadFrame(r io.Reader) ([]byte, error) {
	var header [4]byte
	if _, err := io.ReadFull(r, header[:]); err != nil {
		return nil, err // io.EOF when the port closed, ErrUnexpectedEOF on a partial header
	}
	length := binary.LittleEndian.Uint32(header[:])
	if length == 0 {
		return nil, ErrEmptyFrame
	}
	if length > MaxFrameInbound {
		return nil, fmt.Errorf("the extension announced a %d-byte frame; this host reads at most %d", length, MaxFrameInbound)
	}
	payload := make([]byte, length)
	if _, err := io.ReadFull(r, payload); err != nil {
		return nil, fmt.Errorf("the frame was cut short after %d of %d bytes: %w", len(payload), length, err)
	}
	return payload, nil
}

// WriteFrame writes one length-prefixed message in a single Write, so two writers cannot
// interleave a header with somebody else's payload.
func WriteFrame(w io.Writer, payload []byte) error {
	if len(payload) == 0 {
		return ErrEmptyFrame
	}
	if len(payload) > MaxFrameOutbound {
		return fmt.Errorf("refusing to send a %d-byte frame; the extension accepts at most %d", len(payload), MaxFrameOutbound)
	}
	frame := make([]byte, 4+len(payload))
	binary.LittleEndian.PutUint32(frame, uint32(len(payload)))
	copy(frame[4:], payload)
	_, err := w.Write(frame)
	return err
}
