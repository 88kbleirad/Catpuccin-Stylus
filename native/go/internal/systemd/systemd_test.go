package systemd_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/systemd"
)

var testPaths = systemd.Paths{
	Binary:  "/opt/bin/catpuccin-stylus",
	Flavors: "/data/flavors.json",
	State:   "/state",
	Config:  "/state/config.json",
	Socket:  "/run/control.sock",
}

func TestRenderSubstitutesPlaceholdersAndAppendsFlags(t *testing.T) {
	template := "[Service]\n" +
		"ExecStart=%h/.local/bin/catpuccin-stylus daemon --systemd\n" +
		"Environment=%h/.local/share/catpuccin-stylus/flavors.json\n" +
		"ListenStream=%t/catpuccin-stylus/control.sock\n" +
		"ReadWritePaths=%S/catpuccin-stylus\n"
	want := "[Service]\n" +
		"ExecStart=/opt/bin/catpuccin-stylus daemon --systemd --socket /run/control.sock --state /state/state.json --config /state/config.json --flavors /data/flavors.json\n" +
		"Environment=/data/flavors.json\n" +
		"ListenStream=/run/control.sock\n" +
		"ReadWritePaths=/state\n"

	got, err := systemd.Render(template, testPaths)
	if err != nil {
		t.Fatalf("Render: %v", err)
	}
	if got != want {
		t.Errorf("Render =\n%s\nwant\n%s", got, want)
	}
	for _, flag := range []string{"--socket /run/control.sock", "--state /state/state.json", "--config /state/config.json", "--flavors /data/flavors.json"} {
		if !strings.Contains(got, flag) {
			t.Errorf("rendered service unit is missing %q", flag)
		}
	}
}

func TestRenderToleratesMissingPlaceholderAndComments(t *testing.T) {
	// The socket unit names no executable and no daemon line; the comment mentioning
	// %t is documentation and must not be rewritten or refused.
	template := "# %t is the user's runtime directory.\n[Socket]\nListenStream=%t/catpuccin-stylus/control.sock\n"

	got, err := systemd.Render(template, testPaths)
	if err != nil {
		t.Fatalf("Render: %v", err)
	}
	if !strings.Contains(got, "# %t is the user's runtime directory.") {
		t.Errorf("the comment changed:\n%s", got)
	}
	if !strings.Contains(got, "ListenStream=/run/control.sock") {
		t.Errorf("the socket path was not substituted:\n%s", got)
	}
}

func TestRenderRefusesSurvivingSpecifier(t *testing.T) {
	cases := map[string]string{
		"%h outside a replaced path": "[Service]\nEnvironment=%h/elsewhere\n",
		"%S outside a replaced path": "[Service]\nReadWritePaths=%S/elsewhere\n",
		"%t outside a replaced path": "[Service]\nListenStream=%t/elsewhere.sock\n",
		"%h in a non-comment line":   "ReadWritePaths=%h\n",
	}
	for name, template := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := systemd.Render(template, testPaths)
			if err == nil {
				t.Fatalf("Render accepted a template that still names a specifier:\n%s", template)
			}
			if !strings.Contains(err.Error(), "specifier") {
				t.Errorf("error = %v, want it to name the surviving specifier", err)
			}
		})
	}
}

// The shipped socket unit carries no ExecStart at all, so it renders without a daemon
// line. A unit that does carry one but no longer says `daemon --systemd` is refused:
// it would run the daemon with the manager's environment instead of the
// installation's own paths.
func TestRenderWithoutExecStartIsRendered(t *testing.T) {
	template := "[Socket]\nListenStream=%t/catpuccin-stylus/control.sock\n"

	got, err := systemd.Render(template, testPaths)
	if err != nil {
		t.Fatalf("Render: %v", err)
	}
	if got != "[Socket]\nListenStream=/run/control.sock\n" {
		t.Errorf("Render = %q", got)
	}
}

func TestRenderRefusesExecStartWithoutDaemonSystemd(t *testing.T) {
	template := "[Service]\nExecStart=%h/.local/bin/catpuccin-stylus daemon\n"

	_, err := systemd.Render(template, testPaths)
	if err == nil {
		t.Fatal("Render accepted an ExecStart that does not say `daemon --systemd`")
	}
	if !strings.Contains(err.Error(), "daemon --systemd") {
		t.Errorf("error = %v, want it to mention `daemon --systemd`", err)
	}
}

func TestManagerAvailable(t *testing.T) {
	cases := []struct {
		name   string
		run    func(args ...string) (string, error)
		want   bool
		reason string
	}{
		{
			name:   "a run error is not offline",
			run:    func(args ...string) (string, error) { return "", errors.New("systemctl: boom") },
			want:   false,
			reason: "boom",
		},
		{
			name:   "offline",
			run:    func(args ...string) (string, error) { return "offline\n", nil },
			want:   false,
			reason: "not running",
		},
		{
			name:   "running",
			run:    func(args ...string) (string, error) { return "running\n", nil },
			want:   true,
			reason: "running",
		},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			manager := &systemd.Manager{Run: test.run}
			available, reason := manager.Available()
			if available != test.want {
				t.Errorf("Available = %v (%q), want %v", available, reason, test.want)
			}
			if !strings.Contains(reason, test.reason) {
				t.Errorf("reason = %q, want it to contain %q", reason, test.reason)
			}
		})
	}
}

func TestManagerMethodsReturnFakeAnswers(t *testing.T) {
	manager := &systemd.Manager{Run: func(args ...string) (string, error) {
		switch args[0] {
		case "daemon-reload", "enable", "disable", "stop":
			return "", nil
		case "is-active":
			return "active\n", nil
		case "is-enabled":
			return "enabled\n", nil
		case "show":
			return "loaded\n", nil
		}
		return "", nil
	}}

	if err := manager.Reload(); err != nil {
		t.Errorf("Reload: %v", err)
	}
	if err := manager.EnableNow("catpuccin-stylus.socket"); err != nil {
		t.Errorf("EnableNow: %v", err)
	}
	if err := manager.Stop("catpuccin-stylus.service"); err != nil {
		t.Errorf("Stop: %v", err)
	}
	if err := manager.DisableNow("catpuccin-stylus.socket"); err != nil {
		t.Errorf("DisableNow: %v", err)
	}
	if state, err := manager.IsActive("catpuccin-stylus.socket"); err != nil || state != "active" {
		t.Errorf("IsActive = %q, %v; want active", state, err)
	}
	if state, err := manager.IsEnabled("catpuccin-stylus.socket"); err != nil || state != "enabled" {
		t.Errorf("IsEnabled = %q, %v; want enabled", state, err)
	}
	if loaded, err := manager.Loaded("catpuccin-stylus.socket"); err != nil || !loaded {
		t.Errorf("Loaded = %v, %v; want true", loaded, err)
	}
}

func TestDisableNowToleratesMissingUnit(t *testing.T) {
	manager := &systemd.Manager{Run: func(args ...string) (string, error) {
		return "", errors.New("Failed to disable unit: Unit catpuccin-stylus.socket not found")
	}}
	if err := manager.DisableNow("catpuccin-stylus.socket"); err != nil {
		t.Errorf("DisableNow on a missing unit = %v, want nil", err)
	}
	if err := manager.Stop("catpuccin-stylus.service"); err != nil {
		t.Errorf("Stop on a missing unit = %v, want nil", err)
	}
}

func TestIsMissingRecognisesOnlyMissingPhrasings(t *testing.T) {
	for _, text := range []string{
		"Unit catpuccin-stylus.socket not found",
		"No such file or directory",
		"Unit is not loaded",
		"the unit does not exist",
	} {
		if !systemd.IsMissing(errors.New(text)) {
			t.Errorf("IsMissing(%q) = false, want true", text)
		}
	}
	if systemd.IsMissing(nil) {
		t.Error("IsMissing(nil) = true, want false")
	}
	for _, text := range []string{
		"permission denied",
		"the manager is not running",
		"failed to connect to bus",
	} {
		if systemd.IsMissing(errors.New(text)) {
			t.Errorf("IsMissing(%q) = true, want false", text)
		}
	}
}
