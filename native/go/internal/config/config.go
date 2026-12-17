// Package config is the policy file: a human's decision about what the collection may
// touch, kept apart from the selection in state.json
// (docs/native/state-management.md §6).
//
// Policy errors fail the start-up rather than falling back to defaults: silently
// ignoring an admin's `deny` would be worse than not starting.
package config

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"time"
)

// Schema is the document version of config.json.
const Schema = 1

const (
	FallbackOff   = "off"
	FallbackOptIn = "opt-in"

	ExperimentalAllow = "allow"
	ExperimentalDeny  = "deny"
)

const (
	// MaxClientsCeiling bounds what a policy may ask for; the connection cap is a
	// denial-of-service guard, not a knob without a limit.
	MaxClientsCeiling = 64
	// MaxIdleExitMs bounds the idle window: long enough to outlast a browser restart,
	// short enough that a workstation does not keep a process for a day.
	MaxIdleExitMs = 24 * 60 * 60 * 1000
)

// Config is config.json. Zero values are not meaningful: use Default.
type Config struct {
	Schema               int    `json:"schema"`
	GenericFallback      string `json:"genericFallback"`
	ExperimentalAdapters string `json:"experimentalAdapters"`
	IdleExitMs           int    `json:"idleExitMs"`
	MaxClients           int    `json:"maxClients"`
	LogLevel             string `json:"logLevel"`
}

// Default is what a machine with no config.json uses.
//
// Experimental adapters are denied by default: the collection's own classification says
// those six adapters are not yet trustworthy enough to paint without the user asking, and a
// default is the strongest thing a tool can say. `experimentalAdapters: "allow"` in
// config.json is the explicit opt-in (docs/native/state-management.md §policy).
func Default() Config {
	return Config{
		Schema:               Schema,
		GenericFallback:      FallbackOptIn,
		ExperimentalAdapters: ExperimentalDeny,
		IdleExitMs:           0,
		MaxClients:           16,
		LogLevel:             "info",
	}
}

// Load reads the policy file. A missing file is not an error — it means the defaults
// — but a malformed or out-of-range one is, with the field named.
func Load(path string) (Config, bool, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return Default(), false, nil
		}
		return Default(), false, fmt.Errorf("cannot read %s: %w", path, err)
	}
	loaded := Default()
	decoder := json.NewDecoder(bytes.NewReader(raw))
	// A typo in a hand-edited policy file must fail loudly rather than be ignored.
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&loaded); err != nil {
		return Default(), true, fmt.Errorf("%s is not a valid policy document: %w", path, err)
	}
	if err := loaded.Validate(); err != nil {
		return Default(), true, fmt.Errorf("%s: %w", path, err)
	}
	return loaded, true, nil
}

// Validate names the first field that is out of range or unknown, so a failed start-up
// points at the line to fix.
func (c Config) Validate() error {
	if c.Schema != Schema {
		return fmt.Errorf("schema is %d, this build speaks %d", c.Schema, Schema)
	}
	switch c.GenericFallback {
	case FallbackOff, FallbackOptIn:
	default:
		return fmt.Errorf("genericFallback is %q, expected %q or %q", c.GenericFallback, FallbackOff, FallbackOptIn)
	}
	switch c.ExperimentalAdapters {
	case ExperimentalAllow, ExperimentalDeny:
	default:
		return fmt.Errorf("experimentalAdapters is %q, expected %q or %q", c.ExperimentalAdapters, ExperimentalAllow, ExperimentalDeny)
	}
	if c.IdleExitMs < 0 || c.IdleExitMs > MaxIdleExitMs {
		return fmt.Errorf("idleExitMs is %d, expected 0..%d", c.IdleExitMs, MaxIdleExitMs)
	}
	if c.MaxClients < 1 || c.MaxClients > MaxClientsCeiling {
		return fmt.Errorf("maxClients is %d, expected 1..%d", c.MaxClients, MaxClientsCeiling)
	}
	switch c.LogLevel {
	case "debug", "info", "warn", "error":
	default:
		return fmt.Errorf("logLevel is %q, expected debug, info, warn or error", c.LogLevel)
	}
	return nil
}

// IdleExit is the configured idle window; zero means "never exit".
func (c Config) IdleExit() time.Duration { return time.Duration(c.IdleExitMs) * time.Millisecond }

// Policy is the part of the policy that reaches the browser with every state: the
// daemon broadcasts it so the terminal and the browser agree by construction.
type Policy struct {
	GenericFallback      string `json:"genericFallback"`
	ExperimentalAdapters string `json:"experimentalAdapters"`
}

func (c Config) Policy() Policy {
	return Policy{GenericFallback: c.GenericFallback, ExperimentalAdapters: c.ExperimentalAdapters}
}
