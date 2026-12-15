// Package logging builds the daemon's logger.
//
// The default format is one line per record with `key=value` fields, prefixed with the
// syslog priority in angle brackets. journald reads that prefix into PRIORITY and keeps
// the rest as MESSAGE, so a unit's log is queryable (`journalctl --user
// _SYSTEMD_USER_UNIT=… PRIORITY=3`) without the daemon linking against libsystemd. The
// JSON format exists for a terminal and for tooling.
package logging

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"strconv"
	"strings"
	"sync"
)

// Levels the policy file and the flags accept.
var Levels = []string{"debug", "info", "warn", "error"}

// ParseLevel maps a name to a slog level; an unknown name is an error so a typo is not
// silently ignored.
func ParseLevel(name string) (slog.Level, error) {
	switch strings.ToLower(name) {
	case "debug":
		return slog.LevelDebug, nil
	case "info":
		return slog.LevelInfo, nil
	case "warn":
		return slog.LevelWarn, nil
	case "error":
		return slog.LevelError, nil
	default:
		return slog.LevelInfo, fmt.Errorf("unknown log level %q; expected one of %s", name, strings.Join(Levels, ", "))
	}
}

// Setup returns a logger writing to w. format is "logfmt" (default) or "json".
func Setup(w io.Writer, level slog.Level, format string) (*slog.Logger, error) {
	switch format {
	case "", "logfmt", "text":
		return slog.New(&logfmtHandler{w: w, mu: &sync.Mutex{}, level: level}), nil
	case "json":
		return slog.New(slog.NewJSONHandler(w, &slog.HandlerOptions{Level: level})), nil
	default:
		return nil, fmt.Errorf("unknown log format %q; expected logfmt or json", format)
	}
}

// logfmtHandler writes `key=value` records on one line, in the shape journald expects
// from a stream: `<PRIORITY>` first, then a timestamp, the level, the message and the
// attributes.
type logfmtHandler struct {
	w io.Writer
	// The mutex is shared, not copied: WithAttrs and WithGroup return variations of
	// this handler and they all write to the same stream.
	mu     *sync.Mutex
	level  slog.Level
	attrs  []slog.Attr
	prefix string
}

func (h *logfmtHandler) Enabled(_ context.Context, level slog.Level) bool { return level >= h.level }

func (h *logfmtHandler) Handle(_ context.Context, record slog.Record) error {
	var line strings.Builder
	fmt.Fprintf(&line, "<%d>ts=%s level=%s msg=%s", priority(record.Level), record.Time.UTC().Format("2006-01-02T15:04:05.000Z"), levelName(record.Level), quote(record.Message))
	for _, attr := range h.attrs {
		writeAttr(&line, h.prefix, attr)
	}
	record.Attrs(func(attr slog.Attr) bool {
		writeAttr(&line, h.prefix, attr)
		return true
	})
	line.WriteByte('\n')

	h.mu.Lock()
	defer h.mu.Unlock()
	_, err := io.WriteString(h.w, line.String())
	return err
}

func (h *logfmtHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	if len(attrs) == 0 {
		return h
	}
	next := *h
	next.attrs = append(append([]slog.Attr(nil), h.attrs...), attrs...)
	return &next
}

func (h *logfmtHandler) WithGroup(name string) slog.Handler {
	if name == "" {
		return h
	}
	next := *h
	next.prefix = h.prefix + name + "."
	return &next
}

func writeAttr(line *strings.Builder, prefix string, attr slog.Attr) {
	if attr.Equal(slog.Attr{}) {
		return
	}
	value := attr.Value.Resolve()
	switch value.Kind() {
	case slog.KindGroup:
		for _, nested := range value.Group() {
			writeAttr(line, prefix+attr.Key+".", nested)
		}
		return
	case slog.KindString:
		fmt.Fprintf(line, " %s=%s", prefix+attr.Key, quote(value.String()))
	case slog.KindDuration:
		fmt.Fprintf(line, " %s=%s", prefix+attr.Key, value.Duration())
	default:
		fmt.Fprintf(line, " %s=%s", prefix+attr.Key, quote(value.String()))
	}
}

// quote keeps a value on one line and readable: journald stores the line as MESSAGE,
// so a newline would split one record into two.
func quote(value string) string {
	if value != "" && !strings.ContainsAny(value, " \t\n\"=") {
		return value
	}
	return strconv.Quote(value)
}

// priority maps a log level onto the syslog priority journald records.
func priority(level slog.Level) int {
	switch {
	case level >= slog.LevelError:
		return 3 // err
	case level >= slog.LevelWarn:
		return 4 // warning
	case level >= slog.LevelInfo:
		return 6 // info
	default:
		return 7 // debug
	}
}

func levelName(level slog.Level) string {
	switch {
	case level >= slog.LevelError:
		return "ERROR"
	case level >= slog.LevelWarn:
		return "WARN"
	case level >= slog.LevelInfo:
		return "INFO"
	default:
		return "DEBUG"
	}
}
