package systemd

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"strings"
	"time"
)

// The file-system half of the service unit's sandbox is not portable, and the platform
// does not always say so:
//
//   - where unprivileged user namespaces are restricted (Ubuntu 24.04+ ships
//     kernel.apparmor_restrict_unprivileged_userns=1), systemd-executor enters the
//     unprivileged_userns profile, loses CAP_SYS_ADMIN and either refuses the unit
//     (exit status 226 EXIT_NAMESPACE or 218 EXIT_CAPABILITIES) or skips the mounts and
//     reports success — leaving a unit that claims isolation it does not have;
//   - the mount set is applied or not per platform and per manager, so a static unit
//     cannot be correct everywhere.
//
// This package therefore measures it before the installer writes the unit. The probe
// starts one transient user unit carrying exactly the shipped file-system directives and
// reads back what the kernel actually did: a private /tmp is a tmpfs mount in the unit's
// own mountinfo, and ProtectSystem=strict remounts / read-only. A manager that accepts
// the unit and applies neither is not evidence of a sandbox.
//
// The evidence and the reasoning are recorded in docs/native/security.md §4 and
// docs/native/evidence/phase-24/.

// Set names the sandbox an installation carries.
type Set string

const (
	// SetFull is the shipped service unit: the privilege and seccomp restrictions plus the
	// file-system mounts.
	SetFull Set = "full"
	// SetPrivileges is the same unit without its file-system block, which is what a
	// platform whose user manager refuses or skips those mounts gets.
	SetPrivileges Set = "privileges"
)

// Sandbox is the probe's answer, with the observations that produced it. Every field is
// recorded in the install report: a reader has to be able to see what was measured, and
// which directives the installed unit therefore carries.
type Sandbox struct {
	Set      Set      `json:"set"`
	Probed   []string `json:"probed"`
	Observed string   `json:"observed"`
	Reason   string   `json:"reason,omitempty"`
}

// fileSystemProperties is the file-system block of native/systemd/catpuccin-stylus.service,
// as manager properties. The unit template carries the same directives between its
// `# sandbox:filesystem` and `# sandbox:end` markers; this list is what the probe asks the
// manager to apply, so the measurement is of the shipped set and not of an approximation.
func fileSystemProperties(writable string) []string {
	return []string{
		"PrivateTmp=yes",
		"ProtectSystem=strict",
		"ProtectHome=read-only",
		"ReadWritePaths=" + writable,
		"ProtectKernelTunables=yes",
		"ProtectKernelModules=yes",
		"ProtectControlGroups=yes",
		"ProtectClock=yes",
	}
}

// observation is what the probe unit reports about itself. mountinfo's field 5 is the mount
// point and field 6 the per-mount options, so a private /tmp shows up as its own mount and
// a read-only / shows up as `ro`: both are facts of the unit's namespace, not of the
// properties systemd was asked for.
const observation = `printf 'tmp=%s root=%s\n' "$(awk '$5=="/tmp"{print "private"; exit}' /proc/self/mountinfo)" "$(awk '$5=="/"{print $6; exit}' /proc/self/mountinfo)"`

// proberTimeout bounds one probe. A manager that does not answer must not hang an install.
const proberTimeout = 20 * time.Second

// Prober asks the user manager to start one probe unit. Run is the seam the tests replace.
type Prober struct {
	Run func(args ...string) (string, error)
}

// NewProber returns the prober of this session, talking to `systemd-run --user`.
func NewProber() *Prober {
	return &Prober{Run: func(args ...string) (string, error) {
		ctx, cancel := context.WithTimeout(context.Background(), proberTimeout)
		defer cancel()
		out, err := exec.CommandContext(ctx, "systemd-run", args...).Output()
		if err != nil {
			var exit *exec.ExitError
			if errors.As(err, &exit) {
				return string(out), fmt.Errorf("systemd-run: %s", strings.TrimSpace(string(exit.Stderr)))
			}
			return string(out), fmt.Errorf("systemd-run: %w", err)
		}
		return string(out), nil
	}}
}

// Sandbox measures whether this platform applies the shipped file-system directives, and
// names the set the installer may therefore write. writable is the path the probe's
// ReadWritePaths= names: the value itself does not decide applicability, so the caller can
// pass a directory of its own instead of pre-creating the installation's state directory
// during a plan.
func (p *Prober) Sandbox(writable string) Sandbox {
	probed := fileSystemProperties(writable)
	args := []string{"--user", "--wait", "--collect", "--pipe"}
	for _, property := range probed {
		args = append(args, "--property="+property)
	}
	args = append(args, "/bin/sh", "-c", observation)

	out, err := p.Run(args...)
	observed := strings.TrimSpace(out)
	answer := Sandbox{Probed: probed, Observed: observed}
	switch {
	case err != nil:
		answer.Set = SetPrivileges
		answer.Reason = err.Error()
	case strings.Contains(observed, "tmp=private") && strings.Contains(observed, "root=ro"):
		answer.Set = SetFull
	default:
		answer.Set = SetPrivileges
		answer.Reason = "the manager started the unit but applied no file-system mount"
	}
	return answer
}

// ApplySandbox removes the file-system block from a rendered unit when the platform cannot
// apply it. The block is delimited in the template so a unit never carries a directive the
// installation has measured as unenforceable, and a template that lost its markers is
// refused rather than installed with an unexamined sandbox.
func ApplySandbox(unit string, set Set) (string, error) {
	const open, close = "# sandbox:filesystem", "# sandbox:end"
	if !strings.Contains(unit, open) || !strings.Contains(unit, close) {
		return "", fmt.Errorf("the shipped service unit no longer marks its file-system sandbox with %q and %q", open, close)
	}
	if set == SetFull {
		return unit, nil
	}
	var kept []string
	inside := false
	for _, line := range strings.Split(unit, "\n") {
		switch strings.TrimSpace(line) {
		case open:
			inside = true
			continue
		case close:
			inside = false
			continue
		}
		if !inside {
			kept = append(kept, line)
		}
	}
	return strings.Join(kept, "\n"), nil
}
