package config_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/config"
)

func TestDefaultsAreValid(t *testing.T) {
	defaults := config.Default()
	if err := defaults.Validate(); err != nil {
		t.Fatalf("the defaults must be valid: %v", err)
	}
	if defaults.MaxClients != 16 || defaults.GenericFallback != config.FallbackOptIn || defaults.ExperimentalAdapters != config.ExperimentalAllow {
		t.Fatalf("unexpected defaults: %+v", defaults)
	}
	if defaults.IdleExit() != 0 {
		t.Fatal("the default must keep the daemon running until it is asked to stop")
	}
}

func TestMissingFileMeansDefaults(t *testing.T) {
	loaded, found, err := config.Load(filepath.Join(t.TempDir(), "absent.json"))
	if err != nil {
		t.Fatalf("a missing policy file is not an error: %v", err)
	}
	if found {
		t.Fatal("a missing file must report loaded: false")
	}
	if loaded != config.Default() {
		t.Fatalf("a missing file must mean the defaults, got %+v", loaded)
	}
}

func TestLoadReadsAndValidates(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.json")
	body := `{"schema":1,"genericFallback":"off","experimentalAdapters":"deny","idleExitMs":30000,"maxClients":4,"logLevel":"debug"}`
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}
	loaded, found, err := config.Load(path)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if !found {
		t.Fatal("an existing file must report loaded: true")
	}
	if loaded.IdleExit() != 30*time.Second || loaded.MaxClients != 4 || loaded.LogLevel != "debug" {
		t.Fatalf("fields were lost: %+v", loaded)
	}
	policy := loaded.Policy()
	if policy.GenericFallback != config.FallbackOff || policy.ExperimentalAdapters != config.ExperimentalDeny {
		t.Fatalf("policy mapping is wrong: %+v", policy)
	}
}

func TestLoadRefusesTyposAndOutOfRangeValues(t *testing.T) {
	cases := map[string]string{
		"unknown field":    `{"schema":1,"genericFallback":"opt-in","experimentalAdapters":"allow","idleExitMs":0,"maxClients":16,"logLevel":"info","extra":1}`,
		"bad fallback":     `{"schema":1,"genericFallback":"maybe","experimentalAdapters":"allow","idleExitMs":0,"maxClients":16,"logLevel":"info"}`,
		"bad experimental": `{"schema":1,"genericFallback":"opt-in","experimentalAdapters":"sometimes","idleExitMs":0,"maxClients":16,"logLevel":"info"}`,
		"negative idle":    `{"schema":1,"genericFallback":"opt-in","experimentalAdapters":"allow","idleExitMs":-1,"maxClients":16,"logLevel":"info"}`,
		"huge idle":        `{"schema":1,"genericFallback":"opt-in","experimentalAdapters":"allow","idleExitMs":999999999,"maxClients":16,"logLevel":"info"}`,
		"no clients":       `{"schema":1,"genericFallback":"opt-in","experimentalAdapters":"allow","idleExitMs":0,"maxClients":0,"logLevel":"info"}`,
		"too many clients": `{"schema":1,"genericFallback":"opt-in","experimentalAdapters":"allow","idleExitMs":0,"maxClients":1000,"logLevel":"info"}`,
		"bad level":        `{"schema":1,"genericFallback":"opt-in","experimentalAdapters":"allow","idleExitMs":0,"maxClients":16,"logLevel":"loud"}`,
		"bad schema":       `{"schema":2,"genericFallback":"opt-in","experimentalAdapters":"allow","idleExitMs":0,"maxClients":16,"logLevel":"info"}`,
		"not json":         `{"schema":`,
	}
	for name, body := range cases {
		path := filepath.Join(t.TempDir(), "config.json")
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatalf("%s: write: %v", name, err)
		}
		if _, _, err := config.Load(path); err == nil {
			t.Errorf("%s: an invalid policy was accepted", name)
		} else if !strings.Contains(err.Error(), path) {
			t.Errorf("%s: the error must name the file, got %v", name, err)
		}
	}
}
