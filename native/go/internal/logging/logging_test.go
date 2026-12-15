package logging_test

import (
	"encoding/json"
	"log/slog"
	"strings"
	"testing"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/logging"
)

func TestParseLevel(t *testing.T) {
	for name, want := range map[string]slog.Level{"debug": slog.LevelDebug, "info": slog.LevelInfo, "warn": slog.LevelWarn, "error": slog.LevelError, "ERROR": slog.LevelError} {
		level, err := logging.ParseLevel(name)
		if err != nil || level != want {
			t.Errorf("%s: got %v (%v), want %v", name, level, err, want)
		}
	}
	if _, err := logging.ParseLevel("loud"); err == nil {
		t.Error("an unknown level must be refused")
	}
}

func TestLogfmtCarriesTheSyslogPriority(t *testing.T) {
	var out strings.Builder
	logger, err := logging.Setup(&out, slog.LevelInfo, "logfmt")
	if err != nil {
		t.Fatalf("setup: %v", err)
	}
	logger.Info("listening", "path", "/run/user/1000/catpuccin-stylus/control.sock", "revision", 3)
	logger.Error("cannot persist the state", "error", "permission denied")
	logger.Debug("this must be filtered out at info level")

	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected two records, got %d: %q", len(lines), out.String())
	}
	if !strings.HasPrefix(lines[0], "<6>") {
		t.Errorf("an info record must carry the syslog priority <6>: %q", lines[0])
	}
	if !strings.HasPrefix(lines[1], "<3>") {
		t.Errorf("an error record must carry the syslog priority <3>: %q", lines[1])
	}
	if !strings.Contains(lines[0], "level=INFO") || !strings.Contains(lines[0], "msg=listening") {
		t.Errorf("the record must carry level and message: %q", lines[0])
	}
	if !strings.Contains(lines[0], "path=/run/user/1000/catpuccin-stylus/control.sock") {
		t.Errorf("a plain value stays unquoted: %q", lines[0])
	}
	if !strings.Contains(lines[1], `msg="cannot persist the state"`) {
		t.Errorf("a message with a space must be quoted: %q", lines[1])
	}
	if !strings.Contains(lines[0], "revision=3") {
		t.Errorf("numbers must stay unquoted: %q", lines[0])
	}
}

func TestJSONFormatIsMachineReadable(t *testing.T) {
	var out strings.Builder
	logger, err := logging.Setup(&out, slog.LevelWarn, "json")
	if err != nil {
		t.Fatalf("setup: %v", err)
	}
	logger.Info("filtered")
	logger.Warn("state", "detail", "stored flavour is unknown")
	var record map[string]any
	if err := json.Unmarshal([]byte(strings.TrimSpace(out.String())), &record); err != nil {
		t.Fatalf("one JSON object per record expected, got %q (%v)", out.String(), err)
	}
	if record["level"] != "WARN" || record["msg"] != "state" {
		t.Fatalf("unexpected record: %v", record)
	}
}

func TestSetupRefusesAnUnknownFormat(t *testing.T) {
	if _, err := logging.Setup(&strings.Builder{}, slog.LevelInfo, "xml"); err == nil {
		t.Error("an unknown format must be refused")
	}
}
