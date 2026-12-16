// Package systemd owns the two shipped unit files and the questions the installer and
// the doctor ask the user manager.
//
// The templates in native/systemd/ are the single source of truth for the units, so this
// package never restates them: it substitutes the paths an installation actually uses and
// asks systemctl about the result. Two rules come from what systemd does with a unit file:
//
//   - Specifiers (%h, %S, %t) are resolved by the *manager*, from the manager's own
//     environment, not by the client that wrote the file. An installation whose paths are
//     not the manager's defaults therefore cannot rely on them, so every path here is
//     substituted with an absolute one, taken from the installation's own resolution.
//   - The client never guesses an outcome: a unit that is not loaded, a manager that is not
//     running and a command that failed are three different answers.
package systemd

import (
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"
	"strings"
)

// The unit names an installation owns. They are also the names systemctl is asked about.
const (
	SocketUnit  = "catpuccin-stylus.socket"
	ServiceUnit = "catpuccin-stylus.service"
)

// Paths are the absolute paths a rendered unit names.
//
// The state directory and the state file are two different paths and both are needed: the
// unit's sandbox allows writes to the directory, while the daemon's own `--state` flag
// names the file inside it. Conflating them is how a unit ends up starting a daemon that
// refuses to read its own state.
type Paths struct {
	Binary    string // the executable the service runs
	Flavors   string // the generated flavor table the daemon validates against
	State     string // the state directory (the one path the daemon may write)
	StateFile string // the state file inside it (default: <State>/state.json)
	Config    string // the policy file
	Socket    string // the control socket the socket unit listens on
}

// The substitutions a template needs, in the order they are applied. The first four come
// from the shipped templates' default layout (native/systemd/README.md side notes); the
// last is the ExecStart the daemon needs to be path-exact under a manager whose HOME and
// XDG variables are not the installation's.
var replacements = [][2]string{
	{"%h/.local/bin/catpuccin-stylus", "\x00binary\x00"},
	{"%h/.local/share/catpuccin-stylus/flavors.json", "\x00flavors\x00"},
	{"%t/catpuccin-stylus/control.sock", "\x00socket\x00"},
	{"%S/catpuccin-stylus", "\x00state\x00"},
}

// Render substitutes the paths of an installation into a shipped unit template.
//
// A template that carries no path of one kind is not an error — the socket unit names no
// executable, the service unit no socket — so a substitution is applied where its
// placeholder is and skipped where it is not. What the function does refuse is a
// placeholder *left* in the result: a unit that still says %h would run somebody else's
// binary, and the failure would only surface at activation time.
func Render(template string, paths Paths) (string, error) {
	values := map[string]string{
		"\x00binary\x00":  paths.Binary,
		"\x00flavors\x00": paths.Flavors,
		"\x00socket\x00":  paths.Socket,
		"\x00state\x00":   paths.State,
	}
	rendered := template
	for _, pair := range replacements {
		if !strings.Contains(rendered, pair[0]) {
			continue
		}
		rendered = strings.ReplaceAll(rendered, pair[0], values[pair[1]])
	}
	// The daemon resolves its paths from its environment, and the manager's environment is
	// not the installation's: name them — but only in the unit that starts the daemon. A
	// template whose ExecStart no longer says `daemon --systemd` is refused rather than
	// rendered without them, because that unit would run the daemon with whatever the
	// manager's environment happens to hold.
	if strings.Contains(rendered, "ExecStart=") {
		if !strings.Contains(rendered, "daemon --systemd\n") {
			return "", fmt.Errorf("the shipped service unit no longer starts `daemon --systemd`; the installer cannot name the installation's own paths in it")
		}
		stateFile := paths.StateFile
		if stateFile == "" {
			stateFile = filepath.Join(paths.State, "state.json")
		}
		rendered = strings.Replace(rendered, "daemon --systemd\n",
			fmt.Sprintf("daemon --systemd --socket %s --state %s --config %s --flavors %s\n",
				paths.Socket, stateFile, paths.Config, paths.Flavors), 1)
	}
	if line, survives := firstSpecifier(rendered); survives {
		return "", fmt.Errorf("a specifier survived the substitution: %s", line)
	}
	return rendered, nil
}

// firstSpecifier returns the first non-comment line that still names a specifier, which is
// the line systemd would resolve from its own environment rather than from the
// installation's. Comments are skipped: a comment that mentions %t is documentation, and
// refusing a template over its own prose would be a rule nobody could satisfy.
func firstSpecifier(text string) (string, bool) {
	for _, line := range strings.Split(text, "\n") {
		if strings.HasPrefix(strings.TrimSpace(line), "#") {
			continue
		}
		if strings.Contains(line, "%h") || strings.Contains(line, "%S") || strings.Contains(line, "%t") {
			return line, true
		}
	}
	return "", false
}

// Manager is the user manager as this process can see it: either a usable systemctl, or
// the reason there is none. It never panics on a machine without systemd — a checkout on a
// container is the normal case for the gates.
type Manager struct {
	// Run is the seam the tests replace; it returns systemctl's stdout.
	Run func(args ...string) (string, error)
}

// New returns the manager of this session, talking to `systemctl --user`.
func New() *Manager {
	return &Manager{Run: func(args ...string) (string, error) {
		cmd := exec.Command("systemctl", append([]string{"--user"}, args...)...)
		out, err := cmd.Output()
		if err != nil {
			var exit *exec.ExitError
			if errors.As(err, &exit) {
				return string(out), fmt.Errorf("systemctl --user %s: %s", strings.Join(args, " "), strings.TrimSpace(string(exit.Stderr)))
			}
			return string(out), fmt.Errorf("systemctl: %w", err)
		}
		return string(out), nil
	}}
}

// Available reports whether a user manager is reachable at all, and why not when it is not.
func (m *Manager) Available() (bool, string) {
	out, err := m.Run("is-system-running")
	state := strings.TrimSpace(out)
	switch {
	case err != nil && state == "":
		return false, err.Error()
	case state == "offline" || state == "":
		return false, "the user manager is not running"
	default:
		// "degraded" still means a manager that can load units; it is reported as such.
		return true, state
	}
}

// Reload asks the manager to re-read the unit files on disk.
func (m *Manager) Reload() error {
	if _, err := m.Run("daemon-reload"); err != nil {
		return err
	}
	return nil
}

// EnableNow enables a unit and starts it, which for a socket unit is what arms activation.
func (m *Manager) EnableNow(unit string) error {
	if _, err := m.Run("enable", "--now", unit); err != nil {
		return err
	}
	return nil
}

// DisableNow disables a unit and stops it. A unit that is already gone is not an error:
// uninstall must be able to finish on a machine where someone stopped it by hand.
func (m *Manager) DisableNow(unit string) error {
	_, err := m.Run("disable", "--now", unit)
	if err != nil && !IsMissing(err) {
		return err
	}
	return nil
}

// Stop stops a unit without touching its enablement.
func (m *Manager) Stop(unit string) error {
	_, err := m.Run("stop", unit)
	if err != nil && !IsMissing(err) {
		return err
	}
	return nil
}

// IsActive reports the unit's ActiveState, and whether systemctl could tell us at all.
func (m *Manager) IsActive(unit string) (string, error) {
	out, err := m.Run("is-active", unit)
	state := strings.TrimSpace(out)
	if state == "" && err != nil {
		return "", err
	}
	return state, nil
}

// IsEnabled reports whether the unit is enabled, and whether systemctl could tell us.
func (m *Manager) IsEnabled(unit string) (string, error) {
	out, err := m.Run("is-enabled", unit)
	state := strings.TrimSpace(out)
	if state == "" && err != nil {
		return "", err
	}
	return state, nil
}

// Loaded reports whether the manager knows a unit file by that name right now.
func (m *Manager) Loaded(unit string) (bool, error) {
	out, err := m.Run("show", "-p", "LoadState", "--value", unit)
	state := strings.TrimSpace(out)
	if err != nil && state == "" {
		return false, err
	}
	return state == "loaded", nil
}

// IsMissing recognises the answers that mean "this unit is not there", which is a state an
// uninstall must accept rather than fail on.
func IsMissing(err error) bool {
	if err == nil {
		return false
	}
	text := err.Error()
	for _, phrase := range []string{"not found", "No such file", "not loaded", "does not exist"} {
		if strings.Contains(text, phrase) {
			return true
		}
	}
	return false
}
