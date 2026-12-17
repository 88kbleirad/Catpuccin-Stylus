package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const stateSchema = 1

const (
	defaultFlavor = "mocha"
	defaultAccent = "mauve"
)

// Theme is the flavour/accent pair the collection's own palette understands.
type Theme struct {
	Flavor string `json:"flavor"`
	Accent string `json:"accent"`
}

// UI carries the two collection-wide switches (src/lib/square.less,
// src/lib/typography.less).
type UI struct {
	SquareUI   bool `json:"squareUI"`
	Typography bool `json:"typography"`
}

// State is the persisted selection. Generation is stable across clean restarts and
// changes only when the persisted history is lost, so a client can tell "an older
// revision of the same history" from "a different history" (docs/native/state-management.md).
type State struct {
	Schema     int      `json:"schema"`
	Generation string   `json:"generation"`
	Revision   uint64   `json:"revision"`
	UpdatedAt  string   `json:"updatedAt"`
	UpdatedBy  string   `json:"updatedBy"`
	Theme      Theme    `json:"theme"`
	UI         UI       `json:"ui"`
	Exclusions []string `json:"exclusions"`
}

func defaultState() State {
	return State{
		Schema:     stateSchema,
		Generation: newGeneration(),
		Theme:      Theme{Flavor: defaultFlavor, Accent: defaultAccent},
		UI:         UI{SquareUI: true, Typography: true},
		Exclusions: []string{},
	}
}

func newGeneration() string {
	var raw [8]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return fmt.Sprintf("t%x", time.Now().UnixNano())
	}
	return hex.EncodeToString(raw[:])
}

// --- XDG paths ---------------------------------------------------------------

type Paths struct {
	runtimeDir string
	socket     string
	state      string
}

// defaultPaths resolves XDG-compliant locations: runtime for the socket (tmpfs,
// per-user, 0700), state for the persisted selection, and nothing in $HOME that is
// not covered by an XDG variable. A missing XDG_RUNTIME_DIR (no systemd session) or
// XDG_STATE_HOME falls back to a 0700 per-uid directory instead of failing.
func defaultPaths(socketOverride, stateOverride string) Paths {
	runtime := os.Getenv("XDG_RUNTIME_DIR")
	if runtime == "" {
		runtime = filepath.Join(os.TempDir(), fmt.Sprintf("catpuccin-stylus-%d", os.Getuid()))
	}
	stateHome := os.Getenv("XDG_STATE_HOME")
	if stateHome == "" {
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			stateHome = filepath.Join(home, ".local", "state")
		} else {
			stateHome = filepath.Join(os.TempDir(), fmt.Sprintf("catpuccin-stylus-%d", os.Getuid()))
		}
	}
	const app = "catpuccin-stylus"
	p := Paths{
		runtimeDir: filepath.Join(runtime, app),
		socket:     filepath.Join(runtime, app, "control.sock"),
		state:      filepath.Join(stateHome, app, "state.json"),
	}
	if v := os.Getenv("CATPPUCCIN_STYLUS_SOCKET"); v != "" {
		p.socket = v
	}
	if v := os.Getenv("CATPPUCCIN_STYLUS_STATE"); v != "" {
		p.state = v
	}
	if socketOverride != "" {
		p.socket = socketOverride
	}
	if stateOverride != "" {
		p.state = stateOverride
	}
	return p
}

// --- persistence -------------------------------------------------------------

// Store owns the one state file. Every write is a temp file in the same directory,
// fsynced, then renamed over the target, and the directory is fsynced too, so a
// reader (or a crash) never observes a half-written state and a rename either
// happened or did not.
type Store struct {
	path string
}

// Load returns the persisted state and the notes worth logging: a missing file is
// normal, a damaged one is kept aside and the history starts over under a new
// generation so no client mistakes it for the previous one.
func (s *Store) Load(fallback State, names *Names) (State, []string) {
	data, err := os.ReadFile(s.path)
	if err != nil {
		if os.IsNotExist(err) {
			return fallback, []string{"no state file yet; starting from defaults"}
		}
		return fallback, []string{fmt.Sprintf("state file unreadable (%v); starting from defaults", err)}
	}
	var st State
	if err := json.Unmarshal(data, &st); err != nil {
		notes := []string{fmt.Sprintf("state file is not valid JSON (%v)", err)}
		backup := fmt.Sprintf("%s.corrupt-%d", s.path, time.Now().Unix())
		if werr := os.WriteFile(backup, data, 0o600); werr == nil {
			notes = append(notes, fmt.Sprintf("kept the damaged file as %s and started a new history", backup))
		}
		fresh := fallback
		fresh.Generation = newGeneration()
		return fresh, notes
	}
	notes := []string{}
	if st.Schema != stateSchema {
		return fallback, append(notes, fmt.Sprintf("state schema %d is not %d; starting from defaults", st.Schema, stateSchema))
	}
	if st.Generation == "" {
		st.Generation = newGeneration()
		notes = append(notes, "state carried no generation; started a new one")
	}
	st, vocabularyNotes := names.Check(st)
	notes = append(notes, vocabularyNotes...)
	st.Exclusions = sortedUnique(st.Exclusions)
	return st, notes
}

func (s *Store) Save(st *State) error {
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	dir := filepath.Dir(s.path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".state-*.tmp")
	if err != nil {
		return err
	}
	tmp := f.Name()
	defer os.Remove(tmp) // no-op once the rename below succeeded
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, s.path); err != nil {
		return err
	}
	dirHandle, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer dirHandle.Close()
	return dirHandle.Sync()
}

// --- list helpers ------------------------------------------------------------

func sortedUnique(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	out := make([]string, 0, len(values))
	for _, value := range values {
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		out = append(out, value)
	}
	sort.Strings(out)
	return out
}

func without(values []string, drop string) []string {
	out := make([]string, 0, len(values))
	for _, value := range values {
		if value != drop {
			out = append(out, value)
		}
	}
	return out
}

func contains(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func truncate(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	return strings.TrimSpace(value[:limit])
}
