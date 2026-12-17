// Package install owns the installation lifecycle of the native application: the layout
// it installs into, the record of what it wrote, and the two commands that add and remove
// those things (docs/native/implementation-plan.md §4, decisions 0007).
//
// Three properties are the point of this package, and every rule below serves one of them:
//
//   - **Nothing is written that is not recorded.** Every file, symlink, directory and
//     systemd unit this package creates is entered in one manifest before the next step
//     runs, so an interrupted installation is recoverable and an uninstall has an exact
//     list rather than a guess.
//   - **Nothing of the user's is replaced silently.** A destination that exists and is not
//     ours is a refusal unless --force, and with --force the file it replaced is kept under
//     a timestamped name and restored on uninstall.
//   - **No path is followed through a symlink.** A destination whose parent chain inside
//     its own base contains a symlink is refused: an installer that follows a symlink can
//     be talked into writing anywhere, and "anywhere" is not a thing it can check.
package install

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/state"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/systemd"
)

// The names this package owns. They are the interface with Firefox (the host name and the
// extension id are what the native messaging manifest allowlists) and with systemd.
const (
	App           = "catpuccin-stylus"
	HostName      = "catpuccin_stylus"
	ExtensionID   = "catpuccin-stylus@local"
	ManifestName  = "install.json"
	BackupSuffix  = ".catppuccin-backup-"
	GeneratedDir  = "generated"
	hostLinkName  = App + "-host"
	serviceUnit   = "catpuccin-stylus.service"
	socketUnit    = "catpuccin-stylus.socket"
	firefoxSubdir = ".mozilla/native-messaging-hosts"
)

// Layout is every path one installation owns, resolved from the environment: XDG for the
// directories the application uses, $HOME (or $XDG_BIN_HOME) for the executable.
//
// Bases are the directories a symlink check must not leave: a destination is only guarded
// from its own XDG base down, because a machine is allowed to reach its home through a
// symlink (and several do).
type Layout struct {
	Home       string
	BinDir     string
	Binary     string
	HostLink   string
	Paths      state.Paths
	UnitDir    string
	SocketUnit string

	ServiceUnit     string
	FirefoxDir      string
	FirefoxManifest string
	ManifestPath    string

	configBase  string
	stateBase   string
	dataBase    string
	runtimeBase string
}

// ResolveLayout reads the environment: state.ResolvePaths for the XDG directories and
// their overrides, and $XDG_BIN_HOME (or ~/.local/bin) for the executable.
func ResolveLayout() (Layout, error) {
	paths, _ := state.ResolvePaths(state.Overrides{})

	home, err := os.UserHomeDir()
	if err != nil {
		return Layout{}, fmt.Errorf("cannot resolve $HOME: %w", err)
	}
	binHome := os.Getenv("XDG_BIN_HOME")
	if binHome == "" || !filepath.IsAbs(binHome) {
		binHome = filepath.Join(home, ".local", "bin")
	}

	layout := Layout{
		Home:            home,
		BinDir:          binHome,
		Binary:          filepath.Join(binHome, App),
		HostLink:        filepath.Join(binHome, hostLinkName),
		Paths:           paths,
		UnitDir:         filepath.Join(filepath.Dir(paths.ConfigDir), "systemd", "user"),
		SocketUnit:      filepath.Join(filepath.Dir(paths.ConfigDir), "systemd", "user", socketUnit),
		ServiceUnit:     filepath.Join(filepath.Dir(paths.ConfigDir), "systemd", "user", serviceUnit),
		FirefoxDir:      filepath.Join(home, filepath.FromSlash(firefoxSubdir)),
		FirefoxManifest: filepath.Join(home, filepath.FromSlash(firefoxSubdir), HostName+".json"),
		ManifestPath:    filepath.Join(paths.DataDir, ManifestName),
		configBase:      filepath.Dir(paths.ConfigDir),
		stateBase:       filepath.Dir(paths.StateDir),
		dataBase:        filepath.Dir(paths.DataDir),
		runtimeBase:     filepath.Dir(paths.RuntimeDir),
	}
	return layout, nil
}

// Owned is one thing the installation owns: where it is, what it is and (for a file) the
// bytes it must still carry to be ours.
type Owned struct {
	Path   string `json:"path"`
	Kind   string `json:"kind"`
	SHA256 string `json:"sha256,omitempty"`
	Mode   uint32 `json:"mode,omitempty"`
	Link   string `json:"link,omitempty"`
	// Backups are the files this installation moved aside before writing here, oldest
	// first. An uninstall restores the *oldest* one — the file the user actually had
	// before this tool ever touched the path — and leaves the rest on disk rather than
	// deleting a copy of something the user wrote.
	Backups []string `json:"backups,omitempty"`
	// Created records a directory this installation created, so an uninstall removes it
	// when it is empty and never a directory that was already there.
	Created bool `json:"created,omitempty"`
}

// Kinds of owned things. The kind is what makes an error message actionable and what the
// uninstall uses to decide how to undo a step.
const (
	KindDir     = "directory"
	KindBinary  = "binary"
	KindLink    = "symlink"
	KindUnit    = "unit"
	KindFirefox = "native-messaging-manifest"
	KindData    = "data"
)

// The manifest's status. `installing` means a run is in progress and the entries are
// already true; a later install finds it and undoes exactly those entries before it starts
// again, which is what makes an interrupted installation recoverable rather than a trap.
const (
	StatusInstalling = "installing"
	StatusInstalled  = "installed"
)

// Manifest is the ownership record: schema, version, what was installed where, and what
// was replaced along the way.
type Manifest struct {
	Schema      int    `json:"schema"`
	Status      string `json:"status"`
	AppVersion  string `json:"appVersion"`
	Protocol    int    `json:"protocol"`
	InstalledAt string `json:"installedAt"`
	UpdatedAt   string `json:"updatedAt"`
	Binary      string `json:"binary"`
	DataDir     string `json:"dataDir"`
	StateDir    string `json:"stateDir"`
	ConfigDir   string `json:"configDir"`
	Socket      string `json:"socket"`

	Entries []Owned `json:"entries"`

	// Sandbox is the sandbox the installed service unit actually carries, measured when it
	// was written (docs/native/security.md §4).
	Sandbox systemd.Sandbox `json:"sandbox"`
	Systemd SystemdRecord `json:"systemd"`
	Firefox FirefoxRecord `json:"firefox"`
	Chrome  *ChromeRecord `json:"chrome,omitempty"`

	// Notes are the facts a reader needs to understand the record: what was left alone
	// because it was not ours, and what needed a restart.
	Notes []string `json:"notes,omitempty"`
}

// SystemdRecord is what the installation did to the user manager. `Enabled` says the
// socket unit was enabled by this installation and is therefore ours to disable.
type SystemdRecord struct {
	UnitDir string   `json:"unitDir"`
	Units   []string `json:"units"`
	Socket  string   `json:"socket"`
	Enabled bool     `json:"enabled"`
	Active  bool     `json:"active"`
}

// FirefoxRecord is the native messaging manifest this installation wrote.
type FirefoxRecord struct {
	Manifest    string `json:"manifest"`
	Host        string `json:"host"`
	ExtensionID string `json:"extensionId"`
}

// ChromeRecord is the profile whose userChrome.css the `chrome` package owns on this
// installation's behalf. The install package does not reimplement that record; it points
// at it and calls the same install/rollback the `chrome` command calls.
type ChromeRecord struct {
	Profile string `json:"profile"`
	Record  string `json:"chromeRecord"`
	Backup  string `json:"backup,omitempty"`
}

// Problem is a refusal: something this installation will not do without --force, with the
// reason a user needs to decide.
type Problem struct {
	Path   string
	Reason string
}

func (p *Problem) Error() string {
	return fmt.Sprintf("%s: %s; pass --force to authorize", p.Path, p.Reason)
}

// Conflicts is every refusal a preflight found, as one error.
type Conflicts []Problem

func (c Conflicts) Error() string {
	parts := make([]string, 0, len(c))
	for _, problem := range c {
		parts = append(parts, problem.Error())
	}
	return strings.Join(parts, "\n")
}

// guard refuses to write through a symlink. Only the part of the path inside `base` is
// checked: a home directory reached through a symlink is the machine's business, but a
// symlink *inside* the tree this installation owns means the write would land somewhere
// the record does not describe.
func guard(base, path string, leafMayExistAsSymlink bool) error {
	if base == "" || !strings.HasPrefix(path, base+string(filepath.Separator)) {
		// Outside every base we know: check the parent only, which is what stops the
		// obvious attack (a symlinked parent directory) without refusing an unusual layout.
		return guardParents(filepath.Dir(path), filepath.Dir(base), 2)
	}
	relative, err := filepath.Rel(base, path)
	if err != nil {
		return err
	}
	parts := strings.Split(relative, string(filepath.Separator))
	current := base
	for index, part := range parts {
		current = filepath.Join(current, part)
		info, err := os.Lstat(current)
		if err != nil {
			if os.IsNotExist(err) {
				return nil
			}
			return err
		}
		leaf := index == len(parts)-1
		if info.Mode()&os.ModeSymlink != 0 {
			if leaf && leafMayExistAsSymlink {
				return nil
			}
			return &Problem{Path: current, Reason: "this is a symlink inside the installation's own tree"}
		}
	}
	return nil
}

// guardParents walks up at most `levels` existing directories and refuses a symlink.
func guardParents(dir, stop string, levels int) error {
	for i := 0; i < levels && dir != "" && dir != "/" && dir != stop; i++ {
		info, err := os.Lstat(dir)
		if err != nil {
			if os.IsNotExist(err) {
				dir = filepath.Dir(dir)
				continue
			}
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return &Problem{Path: dir, Reason: "this is a symlink in the destination's parent chain"}
		}
		dir = filepath.Dir(dir)
	}
	return nil
}

// baseFor picks the base a destination must be guarded from: the XDG directory it belongs
// to, so the check never leaves the tree the installation owns.
func (l Layout) baseFor(path string) string {
	for _, base := range []string{l.configBase, l.stateBase, l.dataBase, l.runtimeBase, l.Home} {
		if base != "" && strings.HasPrefix(path, base+string(filepath.Separator)) {
			return base
		}
	}
	return ""
}

// guardPath is guard() with the layout's own bases.
func (l Layout) guardPath(path string, leafMayExistAsSymlink bool) error {
	return guard(l.baseFor(path), path, leafMayExistAsSymlink)
}

// exists is the small helper the rest of the package uses instead of os.Stat + error
// juggling: a permission error is not "does not exist".
func exists(path string) (bool, error) {
	_, err := os.Lstat(path)
	if err == nil {
		return true, nil
	}
	if os.IsNotExist(err) {
		return false, nil
	}
	return false, err
}

// isEmptyDir reports whether a directory exists and has nothing in it, which is the only
// kind of directory an uninstall removes.
func isEmptyDir(path string) (bool, error) {
	entries, err := os.ReadDir(path)
	if err != nil {
		if os.IsNotExist(err) {
			return false, nil
		}
		return false, err
	}
	return len(entries) == 0, nil
}
