package install_test

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/install"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/systemd"
)

// The templates the fixture source ships. They carry the four placeholders the real
// units carry, a comment that mentions %t, and the `daemon --systemd` line the
// renderer rewrites; nothing here is read from the repository.
const socketFixture = `# %t is the user's runtime directory; the installer substitutes it.
[Unit]
Description=Catppuccin Stylus control socket

[Socket]
ListenStream=%t/catpuccin-stylus/control.sock
SocketMode=0600

[Install]
WantedBy=sockets.target
`

const serviceFixture = `# %h is the user's home and %S the state directory.
[Unit]
Description=Catppuccin Stylus state authority

[Service]
ExecStart=%h/.local/bin/catpuccin-stylus daemon --systemd
Environment=CATPPUCCIN_STYLUS_FLAVORS=%h/.local/share/catpuccin-stylus/flavors.json
NoNewPrivileges=yes
RestrictNamespaces=yes
MemoryDenyWriteExecute=yes
SystemCallFilter=@system-service
UMask=0077
# sandbox:filesystem
ReadWritePaths=%S/catpuccin-stylus
PrivateTmp=yes
# sandbox:end

[Install]
WantedBy=default.target
`

const cssFixture = "body { color: red; }\n"

// prober answers like a platform whose user manager applies the file-system sandbox, which
// is the set the fixture template carries. A test that wants the other answer replaces Run:
// no test starts a unit through the real prober.
func prober() *systemd.Prober {
	return &systemd.Prober{Run: func(...string) (string, error) { return "tmp=private root=ro\n", nil }}
}

// TestPlatformWithoutFileSystemSandboxInstallsTheReducedSet is the measurement's
// consequence: where the user manager cannot apply the file-system mounts, the installed
// unit must not carry them, the record must name the set it does carry, and the
// privilege/seccomp half must survive intact. A unit that claims a sandbox it does not
// have is the failure this whole path exists to prevent (docs/native/security.md §4).
func TestPlatformWithoutFileSystemSandboxInstallsTheReducedSet(t *testing.T) {
	layout, source := newLayout(t), fixtureSource(t)
	prober := &systemd.Prober{Run: func(...string) (string, error) { return "tmp= root=rw\n", nil }}

	result, err := install.Install(install.Options{Layout: layout, Source: source, Exe: fakeExe(t), Prober: prober})
	if err != nil {
		t.Fatalf("Install: %v", err)
	}
	if result.Sandbox.Set != systemd.SetPrivileges {
		t.Fatalf("Sandbox.Set = %q, want %q", result.Sandbox.Set, systemd.SetPrivileges)
	}
	if result.Sandbox.Reason == "" || len(result.Sandbox.Probed) == 0 {
		t.Fatalf("the refusal was not recorded: %+v", result.Sandbox)
	}

	raw, err := os.ReadFile(layout.ServiceUnit)
	if err != nil {
		t.Fatalf("read the installed unit: %v", err)
	}
	unit := string(raw)
	if strings.Contains(unit, "PrivateTmp") || strings.Contains(unit, "ProtectSystem") || strings.Contains(unit, "sandbox:") {
		t.Fatalf("the installed unit still carries the file-system block:\n%s", unit)
	}
	for _, kept := range []string{"NoNewPrivileges=yes", "RestrictNamespaces=yes", "MemoryDenyWriteExecute=yes", "SystemCallFilter=@system-service", "UMask=0077"} {
		if !strings.Contains(unit, kept) {
			t.Fatalf("the installed unit lost %s:\n%s", kept, unit)
		}
	}

	recorded, err := install.LoadManifest(layout.ManifestPath)
	if err != nil {
		t.Fatalf("LoadManifest: %v", err)
	}
	if recorded.Sandbox.Set != systemd.SetPrivileges || !strings.Contains(strings.Join(recorded.Notes, "\n"), "privileges only") {
		t.Fatalf("the record does not state the set: %+v %v", recorded.Sandbox, recorded.Notes)
	}
	reported := false
	for _, change := range result.Changes {
		if change.Action == "sandbox" {
			reported = true
		}
	}
	if !reported {
		t.Fatalf("no change named the sandbox: %v", result.Changes)
	}
}

// backupStamp is the timestamp the tests pin Options.Now to, which is what the
// backup file names are built from.
const backupStamp = "20260102T030405Z"

var fixedNow = time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)

func writeFile(t *testing.T, path, data string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", filepath.Dir(path), err)
	}
	if err := os.WriteFile(path, []byte(data), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func mustAbsent(t *testing.T, path string) {
	t.Helper()
	_, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) {
		return
	}
	t.Errorf("%s should not exist (err=%v)", path, err)
}

func mustExist(t *testing.T, path string) {
	t.Helper()
	if _, err := os.Lstat(path); err != nil {
		t.Errorf("%s should exist: %v", path, err)
	}
}

// newLayout points $HOME and every XDG base at a fresh temporary directory and resolves
// the layout from it, so nothing outside the temp tree is touched.
func newLayout(t *testing.T) install.Layout {
	t.Helper()
	home := t.TempDir()
	for _, name := range []string{
		"XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR", "XDG_BIN_HOME",
		"CATPPUCCIN_STYLUS_CONFIG", "CATPPUCCIN_STYLUS_STATE", "CATPPUCCIN_STYLUS_DATA",
		"CATPPUCCIN_STYLUS_SOCKET", "CATPPUCCIN_STYLUS_DAEMON_SOCKET",
	} {
		t.Setenv(name, "")
	}
	t.Setenv("HOME", home)
	layout, err := install.ResolveLayout()
	if err != nil {
		t.Fatalf("ResolveLayout: %v", err)
	}
	return layout
}

// fixtureSource writes an extracted source tree (systemd/, the three tables, generated/)
// into a temporary directory and resolves it.
func fixtureSource(t *testing.T) install.Source {
	t.Helper()
	root := t.TempDir()
	writeFile(t, filepath.Join(root, "systemd", "catpuccin-stylus.socket"), socketFixture)
	writeFile(t, filepath.Join(root, "systemd", "catpuccin-stylus.service"), serviceFixture)
	writeFile(t, filepath.Join(root, "flavors.json"), `{"mocha":{}}`)
	writeFile(t, filepath.Join(root, "routing.json"), `{}`)
	writeFile(t, filepath.Join(root, "generic.json"), `{}`)
	writeFile(t, filepath.Join(root, "generated", "mocha", "site.example.css"), cssFixture)
	source, err := install.ResolveSource(root)
	if err != nil {
		t.Fatalf("ResolveSource: %v", err)
	}
	return source
}

// fakeExe writes an executable outside the layout, which is what an installation copies.
func fakeExe(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "catpuccin-stylus")
	writeFile(t, path, "#!/bin/sh\nexit 0\n")
	if err := os.Chmod(path, 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

// firefoxProfile is a directory outside the layout that passes the chrome package's
// profile check, so an install records a browser profile without touching one of ours.
func firefoxProfile(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	writeFile(t, filepath.Join(dir, "prefs.js"), "// Firefox preferences\n")
	return dir
}

// treeHash walks a tree and maps each relative path to a kind+content string: a
// directory, a symlink target, or the SHA-256 of a file's bytes.
func treeHash(t *testing.T, root string) map[string]string {
	t.Helper()
	out := map[string]string{}
	err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		if rel == "." {
			return nil
		}
		switch {
		case entry.IsDir():
			out[rel] = "dir"
		case entry.Type()&fs.ModeSymlink != 0:
			target, err := os.Readlink(path)
			if err != nil {
				return err
			}
			out[rel] = "link:" + target
		default:
			raw, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			sum := sha256.Sum256(raw)
			out[rel] = "file:" + hex.EncodeToString(sum[:])
		}
		return nil
	})
	if err != nil {
		t.Fatalf("walk %s: %v", root, err)
	}
	return out
}

func rel(t *testing.T, base, path string) string {
	t.Helper()
	value, err := filepath.Rel(base, path)
	if err != nil {
		t.Fatalf("rel %s %s: %v", base, path, err)
	}
	return value
}

// withoutManifest drops the install record from a tree hash: its updatedAt moves on a
// second run even when nothing else does.
func withoutManifest(t *testing.T, hash map[string]string, layout install.Layout) map[string]string {
	t.Helper()
	delete(hash, rel(t, layout.Home, layout.ManifestPath))
	return hash
}

// --- 1. an install writes what it records -------------------------------------

func TestInstallRecordsEverythingItWrites(t *testing.T) {
	layout := newLayout(t)
	source := fixtureSource(t)
	profile := firefoxProfile(t) // outside the layout: its files are not the install's entries

	result, err := install.Install(install.Options{
		Layout: layout, Source: source, Exe: fakeExe(t), Profile: profile, Prober: prober(),
	})
	if err != nil {
		t.Fatalf("Install: %v", err)
	}
	if result.Action != "installed" {
		t.Errorf("Action = %q, want installed", result.Action)
	}

	recorded, err := install.LoadManifest(layout.ManifestPath)
	if err != nil {
		t.Fatalf("LoadManifest: %v", err)
	}
	if recorded.Schema != install.Schema {
		t.Errorf("Schema = %d, want %d", recorded.Schema, install.Schema)
	}
	if recorded.Status != install.StatusInstalled {
		t.Errorf("Status = %q, want %q", recorded.Status, install.StatusInstalled)
	}
	if len(recorded.Entries) == 0 {
		t.Fatal("no entries recorded")
	}

	for _, entry := range recorded.Entries {
		if _, err := os.Lstat(entry.Path); err != nil {
			t.Errorf("recorded %s does not exist: %v", entry.Path, err)
		}
	}

	// Nothing under home is unrecorded: every path is an entry, a parent directory of
	// one (MkdirAll creates those), or the record itself.
	allowed := map[string]bool{}
	mark := func(path string) {
		r := rel(t, layout.Home, path)
		allowed[r] = true
		for parent := filepath.Dir(r); parent != "." && parent != string(filepath.Separator); parent = filepath.Dir(parent) {
			allowed[parent] = true
		}
	}
	for _, entry := range recorded.Entries {
		mark(entry.Path)
	}
	mark(layout.ManifestPath)

	for path := range treeHash(t, layout.Home) {
		if !allowed[path] {
			t.Errorf("unrecorded artifact under home: %s", path)
		}
	}
}

// --- 2. a second install is idempotent ----------------------------------------

func TestSecondInstallIsIdempotent(t *testing.T) {
	layout := newLayout(t)
	source := fixtureSource(t)
	exe := fakeExe(t)
	profile := firefoxProfile(t)
	options := install.Options{Prober: prober(), Layout: layout, Source: source, Exe: exe, Profile: profile}

	if _, err := install.Install(options); err != nil {
		t.Fatalf("first Install: %v", err)
	}
	before := withoutManifest(t, treeHash(t, layout.Home), layout)

	second, err := install.Install(options)
	if err != nil {
		t.Fatalf("second Install: %v", err)
	}
	if second.Action != "already-installed" {
		t.Errorf("Action = %q, want already-installed", second.Action)
	}
	for _, change := range second.Changes {
		if change.Action != "keep" && change.Action != "reload" {
			t.Errorf("second run reported %q at %s; an idempotent run only keeps or reloads", change.Action, change.Path)
		}
	}

	after := withoutManifest(t, treeHash(t, layout.Home), layout)
	if !reflect.DeepEqual(before, after) {
		t.Errorf("the tree changed on a second install:\nbefore: %v\nafter:  %v", before, after)
	}
}

// --- 3. a dry run changes nothing ---------------------------------------------

func TestDryRunChangesNothing(t *testing.T) {
	layout := newLayout(t)
	source := fixtureSource(t)
	before := treeHash(t, layout.Home)

	if _, err := install.Install(install.Options{
		Layout: layout, Source: source, Exe: fakeExe(t), DryRun: true,
	}); err != nil {
		t.Fatalf("dry-run Install: %v", err)
	}

	after := treeHash(t, layout.Home)
	if !reflect.DeepEqual(before, after) {
		t.Errorf("a dry run changed the tree:\nbefore: %v\nafter:  %v", before, after)
	}
	mustAbsent(t, layout.ManifestPath)
}

// --- 4. a foreign destination is a refusal, unless forced ---------------------

func TestForeignDestinationsRefusedThenForcedAndRestored(t *testing.T) {
	layout := newLayout(t)
	source := fixtureSource(t)
	exe := fakeExe(t)

	foreign := map[string]string{
		layout.Binary:          "a foreign binary\n",
		layout.SocketUnit:      "a foreign unit\n",
		layout.FirefoxManifest: "a foreign native messaging manifest\n",
	}
	for path, data := range foreign {
		writeFile(t, path, data)
	}
	before := treeHash(t, layout.Home)

	_, err := install.Install(install.Options{Prober: prober(), Layout: layout, Source: source, Exe: exe, Now: fixedNow})
	var conflicts install.Conflicts
	if !errors.As(err, &conflicts) {
		t.Fatalf("Install error = %v, want install.Conflicts", err)
	}
	if len(conflicts) != 3 {
		t.Errorf("conflicts = %d (%v), want 3", len(conflicts), conflicts)
	}
	if after := treeHash(t, layout.Home); !reflect.DeepEqual(before, after) {
		t.Errorf("a refused install changed the tree")
	}

	if _, err := install.Install(install.Options{Prober: prober(), Layout: layout, Source: source, Exe: exe, Force: true, Now: fixedNow}); err != nil {
		t.Fatalf("forced Install: %v", err)
	}
	for path := range foreign {
		backup := path + install.BackupSuffix + backupStamp
		mustExist(t, backup)
	}

	if _, err := install.Uninstall(install.Options{Layout: layout, Now: fixedNow}); err != nil {
		t.Fatalf("Uninstall: %v", err)
	}
	for path, want := range foreign {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Errorf("reading restored %s: %v", path, err)
			continue
		}
		if string(raw) != want {
			t.Errorf("restored %s = %q, want %q", path, raw, want)
		}
		mustAbsent(t, path+install.BackupSuffix+backupStamp)
	}
}

// --- 5. a symlinked destination is refused ------------------------------------

func TestSymlinkedDestinationIsRefused(t *testing.T) {
	layout := newLayout(t)
	source := fixtureSource(t)

	outside := t.TempDir()
	if err := os.MkdirAll(filepath.Dir(layout.Paths.Data), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, layout.Paths.Data); err != nil {
		t.Fatal(err)
	}

	_, err := install.Install(install.Options{Prober: prober(), Layout: layout, Source: source, Exe: fakeExe(t)})
	var problem *install.Problem
	if !errors.As(err, &problem) {
		t.Fatalf("Install error = %v, want *install.Problem", err)
	}
	entries, err := os.ReadDir(outside)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Errorf("the install wrote %d entries through the symlink", len(entries))
	}
}

// --- 6. an interrupted installation is recovered ------------------------------

// recordStatus is the status the record on disk carries: what "an installation is under
// way" means is a property of the record, not of a helper.
func recordStatus(t *testing.T, layout install.Layout) string {
	t.Helper()
	manifest, err := install.LoadManifest(layout.ManifestPath)
	if err != nil {
		t.Fatalf("LoadManifest: %v", err)
	}
	return manifest.Status
}

func TestInterruptedInstallationIsRecovered(t *testing.T) {
	layout := newLayout(t)
	source := fixtureSource(t)
	exe := fakeExe(t)

	if err := os.MkdirAll(layout.Paths.Data, 0o700); err != nil {
		t.Fatal(err)
	}
	stale := filepath.Join(layout.Paths.Data, "stale.css")
	writeFile(t, stale, "half-installed bytes\n")
	sum := sha256.Sum256([]byte("half-installed bytes\n"))

	document, err := json.Marshal(&install.Manifest{
		Schema: install.Schema,
		Status: install.StatusInstalling,
		Entries: []install.Owned{{
			Path:   stale,
			Kind:   install.KindData,
			SHA256: hex.EncodeToString(sum[:]),
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, layout.ManifestPath, string(document))

	if status := recordStatus(t, layout); status != install.StatusInstalling {
		t.Fatalf("record status = %q before the recovering install, want %q", status, install.StatusInstalling)
	}

	result, err := install.Install(install.Options{Prober: prober(), Layout: layout, Source: source, Exe: exe})
	if err != nil {
		t.Fatalf("recovering Install: %v", err)
	}
	mustAbsent(t, stale)

	if status := recordStatus(t, layout); status != install.StatusInstalled {
		t.Errorf("record status = %q after the recovering install, want %q", status, install.StatusInstalled)
	}
	if result.Manifest == nil || result.Manifest.Status != install.StatusInstalled {
		t.Errorf("record = %+v, want status installed", result.Manifest)
	}
	mustExist(t, layout.Binary)
}

// --- 7. a partial failure rolls back, a failed reinstall keeps state ----------

func TestPartialInstallRollsBackItsWrites(t *testing.T) {
	layout := newLayout(t)
	source := fixtureSource(t)

	// ~/.local/bin is a regular file, so the directory step for the binary fails
	// after the earlier steps have already run.
	writeFile(t, layout.BinDir, "in the way\n")
	before := treeHash(t, layout.Home)

	_, err := install.Install(install.Options{Prober: prober(), Layout: layout, Source: source, Exe: fakeExe(t)})
	if err == nil {
		t.Fatal("Install succeeded, want a step failure")
	}

	payload := []string{
		layout.Binary,
		layout.HostLink,
		layout.SocketUnit,
		layout.ServiceUnit,
		layout.FirefoxManifest,
		filepath.Join(layout.Paths.Data, "flavors.json"),
		filepath.Join(layout.Paths.Data, "routing.json"),
		filepath.Join(layout.Paths.Data, "generic.json"),
		filepath.Join(layout.Paths.Data, install.GeneratedDir, "mocha", "site.example.css"),
	}
	for _, path := range payload {
		mustAbsent(t, path)
	}
	// The directories and the record this run created are rolled back; only the
	// standard XDG parents (created by MkdirAll, not entries) remain.
	for _, dir := range []string{layout.Paths.Data, layout.Paths.StateDir, layout.UnitDir, layout.FirefoxDir, filepath.Join(layout.Paths.Data, install.GeneratedDir)} {
		mustAbsent(t, dir)
	}
	mustAbsent(t, layout.ManifestPath)

	after := treeHash(t, layout.Home)
	for path, kind := range after {
		if _, existed := before[path]; existed {
			continue
		}
		if kind != "dir" {
			t.Errorf("a rolled-back first install left %s (%s)", path, kind)
		}
	}
	if raw, err := os.ReadFile(layout.BinDir); err != nil || string(raw) != "in the way\n" {
		t.Errorf("the in-the-way file was touched: %q, %v", raw, err)
	}
}

func TestFailedReinstallKeepsThePreviousInstallation(t *testing.T) {
	layout := newLayout(t)
	source := fixtureSource(t)
	exe := fakeExe(t)

	if _, err := install.Install(install.Options{Prober: prober(), Layout: layout, Source: source, Exe: exe}); err != nil {
		t.Fatalf("first Install: %v", err)
	}
	before := treeHash(t, layout.Home)

	// A reinstall that fails after its writes: the manager answers the availability
	// probe but the reload fails, so the run aborts with the previous installation in
	// place. Its record must come back as `installed`, not as the aborted run's
	// `installing`, and its files must stay byte-identical.
	manager := &systemd.Manager{Run: func(args ...string) (string, error) {
		if args[0] == "is-system-running" {
			return "running\n", nil
		}
		return "", errors.New("the manager refused the reload")
	}}
	if _, err := install.Install(install.Options{Prober: prober(), Layout: layout, Source: source, Exe: exe, Activate: true, Manager: manager}); err == nil {
		t.Fatal("reinstall with a failing manager succeeded")
	}
	if after := treeHash(t, layout.Home); !reflect.DeepEqual(before, after) {
		t.Errorf("a failed reinstall changed the previous installation:\nbefore: %v\nafter:  %v", before, after)
	}
	recorded, err := install.LoadManifest(layout.ManifestPath)
	if err != nil {
		t.Fatalf("LoadManifest: %v", err)
	}
	if recorded.Status != install.StatusInstalled {
		t.Errorf("record status = %q after a failed reinstall, want %q", recorded.Status, install.StatusInstalled)
	}
}

// A reinstall whose source moved on replaces our own file: the record's SHA256 still
// matches the bytes on disk, so it is ours to write again — a `write`, not a refusal.
func TestReinstallAfterSourceChangeReplacesOurFile(t *testing.T) {
	layout := newLayout(t)
	source := fixtureSource(t)
	exe := fakeExe(t)

	if _, err := install.Install(install.Options{Prober: prober(), Layout: layout, Source: source, Exe: exe}); err != nil {
		t.Fatalf("first Install: %v", err)
	}
	stylesheet := filepath.Join(source.Generated, "mocha", "site.example.css")
	const moved = "body { color: blue; }\n"
	writeFile(t, stylesheet, moved)

	result, err := install.Install(install.Options{Prober: prober(), Layout: layout, Source: source, Exe: exe})
	if err != nil {
		t.Fatalf("reinstall: %v", err)
	}
	installed := filepath.Join(layout.Paths.Data, install.GeneratedDir, "mocha", "site.example.css")
	raw, err := os.ReadFile(installed)
	if err != nil {
		t.Fatal(err)
	}
	if string(raw) != moved {
		t.Errorf("installed stylesheet = %q, want the new source bytes", raw)
	}
	wrote := false
	for _, change := range result.Changes {
		if change.Action == "write" && change.Path == installed {
			wrote = true
		}
	}
	if !wrote {
		t.Errorf("reinstall did not report writing %s: %v", installed, result.Changes)
	}
}

// A file of ours edited on disk after the installation is somebody's edit now: a
// reinstall refuses it (bytes kept) unless Force replaces it.
func TestEditedInstalledFileIsRefusedWithoutForce(t *testing.T) {
	layout := newLayout(t)
	source := fixtureSource(t)
	exe := fakeExe(t)

	if _, err := install.Install(install.Options{Prober: prober(), Layout: layout, Source: source, Exe: exe}); err != nil {
		t.Fatalf("first Install: %v", err)
	}
	installed := filepath.Join(layout.Paths.Data, install.GeneratedDir, "mocha", "site.example.css")
	const edited = "the user edited this stylesheet\n"
	writeFile(t, installed, edited)

	_, err := install.Install(install.Options{Prober: prober(), Layout: layout, Source: source, Exe: exe})
	var conflicts install.Conflicts
	if !errors.As(err, &conflicts) {
		t.Fatalf("reinstall error = %v, want install.Conflicts", err)
	}
	if len(conflicts) != 1 {
		t.Fatalf("conflicts = %v, want exactly the edited file", conflicts)
	}
	if !strings.Contains(conflicts[0].Reason, "has been changed since") {
		t.Errorf("conflict reason = %q, want it to say the file changed since the install", conflicts[0].Reason)
	}
	raw, err := os.ReadFile(installed)
	if err != nil || string(raw) != edited {
		t.Errorf("refused reinstall touched the edit: %q, %v", raw, err)
	}

	if _, err := install.Install(install.Options{Prober: prober(), Layout: layout, Source: source, Exe: exe, Force: true, Now: fixedNow}); err != nil {
		t.Fatalf("forced reinstall: %v", err)
	}
	raw, err = os.ReadFile(installed)
	if err != nil {
		t.Fatal(err)
	}
	if string(raw) != cssFixture {
		t.Errorf("forced reinstall left %q, want the source bytes", raw)
	}
}

// --- 8. uninstall removes only application-owned artifacts --------------------

func TestUninstallRemovesOnlyOwnedArtifacts(t *testing.T) {
	layout := newLayout(t)
	exe := fakeExe(t)
	installOnce := func() install.Result {
		t.Helper()
		result, err := install.Install(install.Options{Layout: layout, Source: fixtureSource(t), Exe: exe, Prober: prober()})
		if err != nil {
			t.Fatalf("Install: %v", err)
		}
		return result
	}

	first := installOnce()
	dataUnrelated := filepath.Join(layout.Paths.DataDir, "unrelated.txt")
	stateUnrelated := filepath.Join(layout.Paths.StateDir, "unrelated.txt")
	writeFile(t, dataUnrelated, "user data\n")
	writeFile(t, stateUnrelated, "user state\n")
	writeFile(t, layout.Paths.State, "{}\n")
	writeFile(t, layout.Paths.Config, "{}\n")

	if _, err := install.Uninstall(install.Options{Layout: layout}); err != nil {
		t.Fatalf("Uninstall: %v", err)
	}
	for _, path := range []string{dataUnrelated, stateUnrelated, layout.Paths.State, layout.Paths.Config} {
		mustExist(t, path)
	}
	for _, path := range []string{layout.Paths.DataDir, layout.Paths.StateDir} {
		if info, err := os.Stat(path); err != nil || !info.IsDir() {
			t.Errorf("%s should remain a directory: %v", path, err)
		}
	}
	for _, entry := range first.Manifest.Entries {
		if entry.Kind == install.KindDir {
			continue // a directory holding a user file is kept
		}
		mustAbsent(t, entry.Path)
	}

	// Purge removes the user's state.json/config.json too.
	installOnce()
	writeFile(t, layout.Paths.State, "{}\n")
	writeFile(t, layout.Paths.Config, "{}\n")
	if _, err := install.Uninstall(install.Options{Layout: layout, Purge: true}); err != nil {
		t.Fatalf("purge Uninstall: %v", err)
	}
	mustAbsent(t, layout.Paths.State)
	mustAbsent(t, layout.Paths.Config)
	for _, path := range []string{dataUnrelated, stateUnrelated} {
		mustExist(t, path)
	}
}

// --- 9. a file changed after the install is not deleted -----------------------

func TestChangedFileSurvivesUninstall(t *testing.T) {
	layout := newLayout(t)
	source := fixtureSource(t)
	exe := fakeExe(t)

	if _, err := install.Install(install.Options{Prober: prober(), Layout: layout, Source: source, Exe: exe}); err != nil {
		t.Fatalf("Install: %v", err)
	}
	target := filepath.Join(layout.Paths.Data, "flavors.json")
	changed := []byte("the user edited this\n")
	if err := os.WriteFile(target, changed, 0o600); err != nil {
		t.Fatal(err)
	}

	result, err := install.Uninstall(install.Options{Layout: layout})
	if err != nil {
		t.Fatalf("Uninstall: %v", err)
	}
	raw, err := os.ReadFile(target)
	if err != nil {
		t.Fatalf("changed file was deleted: %v", err)
	}
	if !bytes.Equal(raw, changed) {
		t.Errorf("changed file was rewritten: %q", raw)
	}
	kept := false
	for _, change := range result.Changes {
		if change.Action == "keep" && change.Path == target {
			kept = true
		}
	}
	if !kept {
		t.Errorf("Uninstall did not report keeping %s: %v", target, result.Changes)
	}
	mustAbsent(t, layout.Binary)
}

// --- 10. LoadManifest ---------------------------------------------------------

func TestLoadManifest(t *testing.T) {
	path := filepath.Join(t.TempDir(), "install.json")

	if _, err := install.LoadManifest(path); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("missing record error = %v, want fs.ErrNotExist", err)
	}

	writeFile(t, path, `{"schema": 999, "status": "installed", "entries": []}`)
	_, err := install.LoadManifest(path)
	if err == nil {
		t.Fatal("a record with the wrong schema was accepted")
	}
	if !strings.Contains(err.Error(), "schema") {
		t.Errorf("wrong-schema error = %v, want it to mention the schema", err)
	}
}
