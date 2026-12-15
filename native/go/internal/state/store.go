package state

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/vocabulary"
)

const (
	dirMode    = 0o700
	fileMode   = 0o600
	tempPrefix = ".state-"
	tempSuffix = ".tmp"
)

// Paths is the resolved XDG layout (docs/native/state-management.md §7). Every
// component is absolute; the notes from ResolvePaths say where a fallback was used.
type Paths struct {
	Config     string
	ConfigDir  string
	State      string
	StateDir   string
	Data       string
	DataDir    string
	Runtime    string
	RuntimeDir string
	Socket     string
}

// Overrides are the command-line paths that win over the environment and the XDG
// defaults.
type Overrides struct {
	Config string
	State  string
	Data   string
	Socket string
}

// ResolvePaths applies, in order: the override, the environment, the XDG default.
// An unset XDG_RUNTIME_DIR (a session without systemd) falls back to a per-uid
// directory under $TMPDIR and says so, because a socket in a shared /tmp is a weaker
// boundary than one in /run/user/<uid>.
func ResolvePaths(o Overrides) (Paths, []string) {
	notes := []string{}
	app := "catpuccin-stylus"

	home, homeErr := os.UserHomeDir()
	configHome := xdg("XDG_CONFIG_HOME", homeErr, home, ".config")
	stateHome := xdg("XDG_STATE_HOME", homeErr, home, ".local/state")
	dataHome := xdg("XDG_DATA_HOME", homeErr, home, ".local/share")
	runtime := os.Getenv("XDG_RUNTIME_DIR")
	if runtime == "" || !filepath.IsAbs(runtime) {
		fallback := filepath.Join(os.TempDir(), fmt.Sprintf("%s-%d", app, os.Getuid()))
		notes = append(notes, fmt.Sprintf("XDG_RUNTIME_DIR is unset or relative; using %s (mode 0700)", fallback))
		runtime = fallback
	}

	paths := Paths{
		ConfigDir:  filepath.Join(configHome, app),
		StateDir:   filepath.Join(stateHome, app),
		DataDir:    filepath.Join(dataHome, app),
		Runtime:    runtime,
		RuntimeDir: filepath.Join(runtime, app),
	}
	paths.Config = filepath.Join(paths.ConfigDir, "config.json")
	paths.State = filepath.Join(paths.StateDir, "state.json")
	paths.Data = paths.DataDir
	paths.Socket = filepath.Join(paths.RuntimeDir, "control.sock")

	// The environment overrides exist for the tests and for a run from a checkout;
	// the flags win over them.
	if value := os.Getenv("CATPPUCCIN_STYLUS_CONFIG"); value != "" {
		paths.Config = value
	}
	if value := os.Getenv("CATPPUCCIN_STYLUS_STATE"); value != "" {
		paths.State = value
	}
	if value := os.Getenv("CATPPUCCIN_STYLUS_DATA"); value != "" {
		paths.Data = value
	}
	// The daemon socket has its own variable on purpose. Phase 13's host owned a socket
	// named by CATPPUCCIN_STYLUS_SOCKET, and the Phase 13 gates still set that variable to
	// mean "the socket I talk to"; if the daemon and the host also read it, a browser
	// started from a shell that sources the gates' environment makes its own host dial
	// itself. The legacy name therefore means nothing to a production process.
	if value := os.Getenv("CATPPUCCIN_STYLUS_DAEMON_SOCKET"); value != "" {
		paths.Socket = value
	}
	if o.Config != "" {
		paths.Config = o.Config
	}
	if o.State != "" {
		paths.State = o.State
	}
	if o.Data != "" {
		paths.Data = o.Data
	}
	if o.Socket != "" {
		paths.Socket = o.Socket
	}
	paths.ConfigDir = filepath.Dir(paths.Config)
	paths.StateDir = filepath.Dir(paths.State)
	paths.DataDir = paths.Data
	paths.RuntimeDir = filepath.Dir(paths.Socket)
	return paths, notes
}

func xdg(name string, homeErr error, home, suffix string) string {
	if value := os.Getenv(name); value != "" && filepath.IsAbs(value) {
		return value
	}
	if homeErr == nil && home != "" {
		return filepath.Join(home, filepath.FromSlash(suffix))
	}
	return filepath.Join(os.TempDir(), fmt.Sprintf("catpuccin-stylus-%d", os.Getuid()), filepath.Base(suffix))
}

// List is the `paths` output: the four locations, in the order the documentation
// presents them.
func (p Paths) List() [][2]string {
	return [][2]string{
		{"config", p.Config},
		{"state", p.State},
		{"data", p.Data},
		{"runtime", p.RuntimeDir},
		{"socket", p.Socket},
	}
}

// Store owns the one state file. Every write is a temp file in the same directory,
// fsynced, then renamed over the target, and the directory is fsynced too, so a reader
// (or a crash) never observes a half-written state and a rename either happened or
// did not.
type Store struct {
	path string
}

func NewStore(path string) *Store { return &Store{path: path} }

func (s *Store) Path() string { return s.path }

// Load returns the persisted state and the notes worth logging.
//
//   - a missing file is normal: defaults, and the caller decides the generation;
//   - a damaged file is never overwritten silently: it is kept aside as
//     state.json.corrupt-<unix> and the history restarts under a new generation;
//   - a file that exists but cannot be read at all is an error, because starting from
//     defaults there would overwrite a selection we simply failed to read.
func (s *Store) Load(fallback State, v *vocabulary.Vocabulary, maxExclusions int) (State, []string, error) {
	raw, err := os.ReadFile(s.path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return fallback, []string{"no state file yet; starting from defaults"}, nil
		}
		return fallback, nil, fmt.Errorf("cannot read %s: %w", s.path, err)
	}
	var loaded State
	if err := json.Unmarshal(raw, &loaded); err != nil {
		notes := []string{fmt.Sprintf("state file is not valid JSON (%v)", err)}
		notes = append(notes, fmt.Sprintf("kept as %s; starting a new history", s.quarantine(raw)))
		fresh := fallback
		fresh.Generation = NewGeneration()
		return fresh, notes, nil
	}
	if loaded.Schema != Schema {
		return fallback, []string{fmt.Sprintf("state file declares schema %d, this build speaks %d; starting from defaults", loaded.Schema, Schema)}, nil
	}
	if loaded.Generation == "" {
		loaded.Generation = NewGeneration()
	}
	notes := []string{}
	loaded, normalizeNotes := loaded.Normalize(v, maxExclusions)
	return loaded, append(notes, normalizeNotes...), nil
}

// quarantine keeps a damaged file for the user to inspect and reports where it went.
func (s *Store) quarantine(raw []byte) string {
	backup := fmt.Sprintf("%s.corrupt-%d", s.path, time.Now().Unix())
	if err := os.WriteFile(backup, raw, fileMode); err != nil {
		return fmt.Sprintf("%s (could not be kept aside: %v)", s.path, err)
	}
	return backup
}

// Save writes the whole document atomically. A failure at any step leaves the previous
// file untouched and returns the error, so the caller can refuse the change instead of
// telling a client about a state that is not on disk.
func (s *Store) Save(next State) error {
	data, err := json.MarshalIndent(next, "", "  ")
	if err != nil {
		return fmt.Errorf("cannot serialize the state: %w", err)
	}
	data = append(data, '\n')
	dir := filepath.Dir(s.path)
	if err := EnsureDir(dir, dirMode); err != nil {
		return err
	}
	handle, err := os.CreateTemp(dir, tempPrefix+"*"+tempSuffix)
	if err != nil {
		return fmt.Errorf("cannot create a temporary state file in %s: %w", dir, err)
	}
	temp := handle.Name()
	defer os.Remove(temp) // no-op once the rename below succeeded
	if err := handle.Chmod(fileMode); err != nil {
		handle.Close()
		return err
	}
	if _, err := handle.Write(data); err != nil {
		handle.Close()
		return fmt.Errorf("cannot write %s: %w", temp, err)
	}
	if err := handle.Sync(); err != nil {
		handle.Close()
		return fmt.Errorf("cannot flush %s: %w", temp, err)
	}
	if err := handle.Close(); err != nil {
		return err
	}
	if err := os.Rename(temp, s.path); err != nil {
		return fmt.Errorf("cannot replace %s: %w", s.path, err)
	}
	return syncDir(dir)
}

// CleanStaleTemp removes temporary siblings a crash left behind. It only ever touches
// files this package created, matched by name, in the state directory.
func (s *Store) CleanStaleTemp() []string {
	dir := filepath.Dir(s.path)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	removed := []string{}
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasPrefix(name, tempPrefix) || !strings.HasSuffix(name, tempSuffix) {
			continue
		}
		full := filepath.Join(dir, name)
		if err := os.Remove(full); err == nil {
			removed = append(removed, full)
		}
	}
	return removed
}

func syncDir(dir string) error {
	handle, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer handle.Close()
	return handle.Sync()
}

// EnsureDir creates a directory with the given mode and never rewrites the mode of one
// that already exists (the XDG specification asks for exactly that).
func EnsureDir(path string, mode os.FileMode) error {
	info, err := os.Stat(path)
	if err == nil {
		if !info.IsDir() {
			return fmt.Errorf("%s exists and is not a directory", path)
		}
		return nil
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if err := os.MkdirAll(path, mode); err != nil {
		return fmt.Errorf("cannot create %s: %w", path, err)
	}
	return os.Chmod(path, mode)
}
