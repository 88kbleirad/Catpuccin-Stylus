package systemd

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// readTemplate reads one of the shipped units. The tests run in this package's directory,
// and native/systemd/ is three levels up from it.
func readTemplate(name string) (string, error) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "systemd", name))
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

// The probe's three answers: applied, skipped and refused. Each is a measurement a
// platform actually produced (docs/native/evidence/phase-24/): Debian 13 with a working
// file-system sandbox, Ubuntu 26.04 where the mounts are skipped, and a platform whose
// manager refuses the unit outright.
func TestSandboxDecision(t *testing.T) {
	cases := []struct {
		name     string
		out      string
		err      error
		want     Set
		contains string
	}{
		{name: "applied", out: "tmp=private root=ro\n", want: SetFull},
		{name: "mounts skipped", out: "tmp= root=rw\n", want: SetPrivileges, contains: "applied no file-system mount"},
		{name: "temporary only", out: "tmp=private root=rw\n", want: SetPrivileges, contains: "applied no file-system mount"},
		{name: "refused", err: errors.New("systemd-run: Failed to set up mount namespacing"), want: SetPrivileges, contains: "mount namespacing"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			prober := &Prober{Run: func(args ...string) (string, error) { return c.out, c.err }}
			got := prober.Sandbox("/tmp/probe")
			if got.Set != c.want {
				t.Fatalf("Sandbox() = %q, want %q", got.Set, c.want)
			}
			if c.contains != "" && !strings.Contains(got.Reason, c.contains) {
				t.Fatalf("reason %q does not name %q", got.Reason, c.contains)
			}
			if len(got.Probed) == 0 || got.Observed != strings.TrimSpace(c.out) {
				t.Fatalf("the probe recorded no evidence: %+v", got)
			}
		})
	}
}

// The probe has to ask for the shipped directives, passing the writable path through: a
// probe of a set the installer does not install would answer a different question.
func TestSandboxProbesTheShippedProperties(t *testing.T) {
	var seen []string
	prober := &Prober{Run: func(args ...string) (string, error) {
		seen = args
		return "tmp=private root=ro\n", nil
	}}
	prober.Sandbox("/var/tmp/rw")
	joined := strings.Join(seen, " ")
	for _, want := range []string{"--user", "--wait", "--pipe", "--property=PrivateTmp=yes", "--property=ProtectSystem=strict",
		"--property=ProtectHome=read-only", "--property=ReadWritePaths=/var/tmp/rw", "--property=ProtectKernelTunables=yes",
		"--property=ProtectKernelModules=yes", "--property=ProtectControlGroups=yes", "--property=ProtectClock=yes"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("probe did not ask for %s: %s", want, joined)
		}
	}
	if seen[len(seen)-3] != "/bin/sh" || seen[len(seen)-2] != "-c" {
		t.Fatalf("probe did not run its own observation script: %v", seen)
	}
}

const markedUnit = `[Service]
NoNewPrivileges=yes
SystemCallFilter=@system-service
# sandbox:filesystem
PrivateTmp=yes
ProtectSystem=strict
# sandbox:end
UMask=0077
`

func TestApplySandbox(t *testing.T) {
	full, err := ApplySandbox(markedUnit, SetFull)
	if err != nil {
		t.Fatalf("ApplySandbox(full) = %v", err)
	}
	if full != markedUnit {
		t.Fatalf("the full set was rewritten:\n%s", full)
	}

	reduced, err := ApplySandbox(markedUnit, SetPrivileges)
	if err != nil {
		t.Fatalf("ApplySandbox(privileges) = %v", err)
	}
	if strings.Contains(reduced, "PrivateTmp") || strings.Contains(reduced, "sandbox:") {
		t.Fatalf("the file-system block survived:\n%s", reduced)
	}
	for _, kept := range []string{"NoNewPrivileges=yes", "SystemCallFilter=@system-service", "UMask=0077"} {
		if !strings.Contains(reduced, kept) {
			t.Fatalf("the reduced unit lost %s:\n%s", kept, reduced)
		}
	}
}

// A template that lost its markers must stop the install: the alternative is a unit whose
// sandbox nobody examined.
func TestApplySandboxRefusesUnmarkedTemplate(t *testing.T) {
	if _, err := ApplySandbox("[Service]\nProtectSystem=strict\n", SetPrivileges); err == nil {
		t.Fatal("an unmarked template was accepted")
	}
}

// The shipped template is the thing this package reasons about, so it has to carry the
// directives the probe asks for and nothing the probe does not know about.
func TestShippedTemplateMatchesTheProbe(t *testing.T) {
	raw, err := readTemplate("catpuccin-stylus.service")
	if err != nil {
		t.Fatalf("cannot read the shipped service unit: %v", err)
	}
	settings := map[string]bool{}
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		// A comment may name a directive; only a setting line applies one.
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		settings[line] = true
	}
	for _, property := range fileSystemProperties("/x") {
		name := strings.SplitN(property, "=", 2)[0]
		if name == "ReadWritePaths" {
			continue
		}
		if !settings[property] {
			t.Fatalf("the template does not carry %s, which the probe measures", property)
		}
	}
	for _, gone := range []string{"CapabilityBoundingSet=", "AmbientCapabilities="} {
		if settings[gone] {
			t.Fatalf("the template carries %s again: a user service has no capabilities to drop, and the directive is fatal where unprivileged user namespaces are restricted", gone)
		}
	}
}
