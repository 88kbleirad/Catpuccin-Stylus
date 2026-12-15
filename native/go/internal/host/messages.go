package host

import (
	"encoding/json"
	"fmt"
)

// The message types of the two protocols the host joins. The left column is what the
// extension sends and expects (unchanged since Phase 13); the right column is what the
// daemon speaks (docs/native/ipc-protocol.md).
const (
	MessageHello           = "hello"
	MessageSetTheme        = "set-theme"
	MessageGetState        = "get-state"
	MessageInjectCSS       = "inject-css"
	MessageSetExclusion    = "set-exclusion"
	MessageRemoveExclusion = "remove-exclusion"
	MessageAck             = "ack"
	MessageState           = "state"
	MessageError           = "error"
	// MessageCSSFor is the one request the extension makes of the host: the compiled
	// sheet for a flavour and a slug, so a sheet inserted before the background context
	// was suspended can be removed by the exact bytes that were inserted.
	MessageCSSFor = "css-for"
	MessageCSS    = "css"

	// DebugPrefix marks the test-only messages the Phase 13 gates use. They are refused
	// unless the host was started with --allow-debug (or CATPPUCCIN_STYLUS_DEBUG=1), so a
	// shipped host has no way to be asked to run a page script.
	DebugPrefix = "debug-"
)

// message is one JSON object of either protocol. It stays a map because the two
// protocols disagree about their fields and the host only touches a few of them: type,
// request, flavor, domain.
type message = map[string]any

// decodeMessage validates one payload: it must be a JSON object with a non-empty string
// "type". Anything else is refused without disturbing the stream.
func decodeMessage(payload []byte) (message, error) {
	var decoded map[string]any
	if err := json.Unmarshal(payload, &decoded); err != nil {
		return nil, fmt.Errorf("the message is not a JSON object: %w", err)
	}
	if _, ok := messageType(decoded); !ok {
		return nil, fmt.Errorf("the message carries no string \"type\"")
	}
	return decoded, nil
}

func messageType(value message) (string, bool) {
	raw, ok := value["type"]
	if !ok {
		return "", false
	}
	text, ok := raw.(string)
	if !ok || text == "" {
		return "", false
	}
	return text, true
}

func stringField(value message, name string) (string, bool) {
	raw, ok := value[name]
	if !ok {
		return "", false
	}
	text, ok := raw.(string)
	return text, ok
}

func errorMessage(reason string) message {
	return message{"type": MessageError, "reason": reason}
}
