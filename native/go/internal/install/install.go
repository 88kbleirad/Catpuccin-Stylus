package install

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"time"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/chrome"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/protocol"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/systemd"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/version"
)

// Change is one step of an installation: what happened, where, and the detail a reader
// needs to judge it. A dry run produces the same list without doing any of it.
type Change struct {
	Action string `json:"action"`
	Path   string `json:"path"`
	Note   string `json:"note,omitempty"`
}

// Result is what a command did, and the record it left behind.
type Result struct {
	Action  string    `json:"action"`
	Changes []Change  `json:"changes"`
	// Sandbox is what this run measured about the platform, and therefore which sandbox
	// the service unit it wrote carries (docs/native/security.md §4).
	Sandbox  systemd.Sandbox `json:"sandbox"`
	Manifest *Manifest       `json:"manifest,omitempty"`
}

// Options is one installation command: the layout it acts on, the source it installs
// from, and what the caller authorized.
type Options struct {
	Layout Layout
	Source Source
	// Exe is the binary to install. Empty means this process's own executable, which is
	// what a user who just ran `catpuccin-stylus install` means.
	Exe string
	// Profile and ProfileName select the Firefox profile whose userChrome.css is
	// installed. Empty means "discover the default profile".
	Profile     string
	ProfileName string
	// DryRun prints the plan and changes nothing at all: no file, no manifest, no
	// systemctl, no browser profile.
	DryRun bool
	// Force authorizes writing over a destination a previous record does not own. The
	// file it replaces is kept and restored by an uninstall.
	Force bool
	// Purge authorizes an uninstall to delete state.json and config.json, which are the
	// user's own files.
	Purge bool
	// Activate asks the user manager to reload and to enable-and-start the socket unit.
	Activate bool
	Now      time.Time
	Manager  *systemd.Manager
	// Prober asks the user manager whether it can apply the file-system sandbox. It is a
	// seam: the tests answer without starting a unit.
	Prober *systemd.Prober
	// Report is called for every change as it happens, so a long install is visible while
	// it runs.
	Report func(Change)
}

// Install writes the application into the layout, recording every step before it takes
// it. It is idempotent: a second run over an intact installation reports what it keeps
// and writes nothing.
func Install(o Options) (Result, error) {
	out := Result{Action: "installed"}
	o = o.withDefaults()
	run := &runner{o: o}

	manifest, err := LoadManifest(o.Layout.ManifestPath)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		manifest = newManifest(o)
	case err != nil:
		return out, err
	case manifest.Status == StatusInstalling:
		_ = manifest // the wreck is undone below and this run starts from scratch
		// The run that wrote this record died between two steps. Its entries are the
		// exact list of what it wrote, so undoing them is what lets this run start from a
		// known state instead of writing over a half-installation.
		before := len(run.changes)
		if err := run.undoEntries(manifest.Entries); err != nil {
			return out, fmt.Errorf("cannot recover the interrupted installation: %w", err)
		}
		out.Changes = append(out.Changes, run.changes[before:]...)
		manifest = newManifest(o)
	default:
		run.prior = cloneManifest(manifest)
		manifest.AppVersion = version.Version
		manifest.Protocol = protocol.Version
		manifest.UpdatedAt = nowString(o.Now)
		manifest.Systemd = SystemdRecord{}
	}

	plan, err := planInstall(o)
	if err != nil {
		return out, err
	}
	if problems := conflicts(manifest, plan, o.Force); len(problems) > 0 {
		return out, problems
	}

	out.Sandbox = plan.Sandbox
	if manifest.Sandbox.Set != plan.Sandbox.Set {
		// Reported only when the record did not already carry this set: a reinstall on the
		// same platform keeps the idempotent contract, and a platform that changed under an
		// installation is exactly what a reader has to see.
		run.report("sandbox", "systemd", sandboxNote(plan.Sandbox))
	}
	run.manifest = manifest
	run.manifest.Status = StatusInstalling
	run.manifest.Sandbox = plan.Sandbox
	if !o.DryRun {
		// The directories are entered before anything else is written. The record itself
		// lives in one of them, so the first save would otherwise create that directory
		// before the installation has said that it owns it — and an uninstall of a
		// directory this installation never claimed would leave it behind.
		if err := run.claimDirs(plan.Dirs); err != nil {
			return run.abort(out, err)
		}
	}

	if err := run.mkdirs(plan.Dirs); err != nil {
		return run.abort(out, err)
	}
	if err := run.writeFiles(plan.Writes); err != nil {
		return run.abort(out, err)
	}
	if err := run.writeLink(plan.Link); err != nil {
		return run.abort(out, err)
	}
	if err := run.activate(plan); err != nil {
		return run.abort(out, err)
	}
	if err := run.chrome(plan.Profile, plan.ProfileNote); err != nil {
		return run.abort(out, err)
	}

	manifest.Status = StatusInstalled
	manifest.UpdatedAt = nowString(o.Now)
	manifest.Notes = plan.Notes
	if err := run.save(); err != nil {
		return run.abort(out, err)
	}
	out.Changes = run.changes
	out.Manifest = manifest
	if run.changed == 0 {
		out.Action = "already-installed"
	}
	return out, nil
}

// Uninstall removes what the record says this installation created, newest step first,
// and nothing else. A path whose content no longer matches what was installed is left
// where it is and said so: the user's edit is not ours to delete.
func Uninstall(o Options) (Result, error) {
	out := Result{Action: "uninstalled"}
	o = o.withDefaults()
	run := &runner{o: o}

	manifest, err := LoadManifest(o.Layout.ManifestPath)
	if errors.Is(err, fs.ErrNotExist) {
		out.Action = "nothing-to-uninstall"
		return out, nil
	}
	if err != nil {
		return out, err
	}
	run.manifest = manifest

	// The browser's own interface goes first: it is the one step that can refuse, and a
	// refusal must leave the record in place so the uninstall can be run again after the
	// profile is dealt with.
	if manifest.Chrome != nil {
		if err := run.chromeRollback(manifest.Chrome.Profile); err != nil {
			return out, err
		}
	}
	if err := run.deactivate(manifest); err != nil {
		return out, err
	}
	// The files go before the record does, because the record lives in the data
	// directory the last step wants to remove.
	if err := run.undoFiles(manifest.Entries); err != nil {
		return out, err
	}
	if err := run.remove(manifestEntriesPath(o)); err != nil {
		return out, err
	}
	if err := run.undoDirs(manifest.Entries); err != nil {
		return out, err
	}
	if o.Purge {
		for _, path := range []string{o.Layout.Paths.State, o.Layout.Paths.Config} {
			if err := run.removeOwnFile(path, "the user asked for a purge"); err != nil {
				return out, err
			}
		}
		for _, dir := range []string{o.Layout.Paths.StateDir, o.Layout.Paths.ConfigDir} {
			if err := run.removeDir(dir); err != nil {
				return out, err
			}
		}
	} else {
		for _, path := range []string{o.Layout.Paths.State, o.Layout.Paths.Config} {
			if present, _ := exists(path); present {
				run.report("keep", path, "the user's own file; --purge removes it")
			}
		}
	}
	out.Changes = run.changes
	out.Manifest = manifest
	return out, nil
}

// --- the plan -----------------------------------------------------------------

// dirSpec is a directory the installation creates.
type dirSpec struct {
	Path string
	Mode os.FileMode
}

// writeSpec is one file the installation writes: literal bytes, or a copy of a file it
// was built from.
type writeSpec struct {
	Path string
	Data []byte
	From string
	Mode os.FileMode
	Kind string
	Verb string
	Note string
}

func (w writeSpec) hash() (string, error) {
	if w.From == "" {
		return hashBytes(w.Data), nil
	}
	return hashFile(w.From)
}

// linkSpec is the host symlink: Firefox spawns the native messaging host by the name the
// manifest gives, and the process dispatches on that name.
type linkSpec struct {
	Path   string
	Target string
}

// installPlan is everything one install would do, in the order it would do it.
type installPlan struct {
	Dirs      []dirSpec
	Writes    []writeSpec
	Link      linkSpec
	Socket    string
	Activate  bool
	ManagerOK bool
	Manager   string
	Sandbox   systemd.Sandbox
	Profile   string
	// ProfileNote explains a profile that was not found or not selected.
	ProfileNote string
	Notes       []string
}

func planInstall(o Options) (*installPlan, error) {
	layout, source := o.Layout, o.Source
	if !source.complete() {
		return nil, fmt.Errorf("the shipped artifacts under %s are incomplete (need the systemd units, flavors.json, routing.json, generic.json and a compiled generated/ tree)", source.Root)
	}
	exe := o.Exe
	if exe == "" {
		resolved, err := os.Executable()
		if err != nil {
			return nil, fmt.Errorf("cannot find the executable to install: %w", err)
		}
		exe = resolved
	}
	if info, err := os.Stat(exe); err != nil || !info.Mode().IsRegular() {
		return nil, fmt.Errorf("%s is not a regular file to install", exe)
	}

	plan := &installPlan{
		Dirs: []dirSpec{
			{o.Layout.Paths.Data, 0o700},
			{filepath.Join(o.Layout.Paths.Data, GeneratedDir), 0o700},
			{o.Layout.Paths.StateDir, 0o700},
			{o.Layout.UnitDir, 0o755},
			{o.Layout.FirefoxDir, 0o700},
			{o.Layout.BinDir, 0o755},
		},
		Socket:   layout.SocketUnit,
		Activate: o.Activate,
	}

	// The compiled data: the tables the daemon validates against, the routing table the
	// host routes with, the generic fallback's domains, and one stylesheet per flavour
	// and adapter.
	for _, table := range []struct{ from, name, note string }{
		{source.Flavors, "flavors.json", "the flavour and accent vocabulary"},
		{source.Routing, "routing.json", "which adapter covers which domains"},
		{source.Generic, "generic.json", "the domains the generic fallback may theme"},
	} {
		plan.Writes = append(plan.Writes, writeSpec{
			Path: filepath.Join(layout.Paths.Data, table.name),
			From: table.from,
			Mode: 0o600,
			Kind: KindData,
			Verb: "write",
			Note: table.note,
		})
	}
	names, err := source.GeneratedFiles()
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	for _, name := range names {
		dir := filepath.Dir(filepath.Join(layout.Paths.Data, GeneratedDir, name))
		if !seen[dir] {
			seen[dir] = true
			plan.Dirs = append(plan.Dirs, dirSpec{dir, 0o700})
		}
		plan.Writes = append(plan.Writes, writeSpec{
			Path: filepath.Join(layout.Paths.Data, GeneratedDir, name),
			From: filepath.Join(source.Generated, name),
			Mode: 0o600,
			Kind: KindData,
			Verb: "write",
			Note: "compiled stylesheet",
		})
	}

	// The executable and the name Firefox starts it under.
	if filepath.Clean(exe) != filepath.Clean(layout.Binary) {
		plan.Writes = append(plan.Writes, writeSpec{
			Path: layout.Binary, From: exe, Mode: 0o755, Kind: KindBinary, Verb: "install", Note: "the executable",
		})
	}
	plan.Link = linkSpec{Path: layout.HostLink, Target: App}

	// The sandbox is measured before the unit is rendered: a platform whose user manager
	// refuses or skips the file-system mounts must not be handed a unit that claims them.
	plan.Sandbox = probeSandbox(o)
	if plan.Sandbox.Set != systemd.SetFull {
		// The record keeps the reason as well as the set: a reader of the installation has
		// to see why the unit is weaker here, and that nothing else was dropped.
		plan.Notes = append(plan.Notes, sandboxNote(plan.Sandbox))
	}
	rendered, err := renderUnits(o, plan.Sandbox.Set)
	if err != nil {
		return nil, err
	}
	plan.Writes = append(plan.Writes,
		writeSpec{Path: layout.SocketUnit, Data: []byte(rendered.socket), Mode: 0o644, Kind: KindUnit, Verb: "unit", Note: "socket activation"},
		writeSpec{Path: layout.ServiceUnit, Data: []byte(rendered.service), Mode: 0o644, Kind: KindUnit, Verb: "unit", Note: "the daemon"},
	)

	// The native messaging manifest: what tells Firefox to spawn this binary as a host.
	manifest, err := firefoxManifest(layout)
	if err != nil {
		return nil, err
	}
	plan.Writes = append(plan.Writes, writeSpec{
		Path: layout.FirefoxManifest, Data: manifest, Mode: 0o644, Kind: KindFirefox, Verb: "manifest",
		Note: "allows " + ExtensionID,
	})

	// The browser's own interface, through the same code `chrome install` drives.
	plan.Profile, plan.ProfileNote = resolveProfile(o)
	plan.Notes = append(plan.Notes,
		"Firefox reads chrome/userChrome.css at start-up: restart it once to see square chrome.",
		"The extension must be installed in Firefox before the page side can reach the host.",
	)
	return plan, nil
}

type rendered struct{ socket, service string }

// renderUnits substitutes the paths of this installation into the shipped templates and
// refuses a template that no longer carries a placeholder, because the alternative is
// installing a unit that would run somebody else's binary.
func renderUnits(o Options, sandbox systemd.Set) (rendered, error) {
	layout := o.Layout
	paths := systemd.Paths{
		Binary:    layout.Binary,
		Flavors:   filepath.Join(layout.Paths.Data, "flavors.json"),
		State:     layout.Paths.StateDir,
		StateFile: layout.Paths.State,
		Config:    layout.Paths.Config,
		Socket:    layout.Paths.Socket,
	}
	read := func(path string) (string, error) {
		raw, err := os.ReadFile(path)
		if err != nil {
			return "", err
		}
		return string(raw), nil
	}
	socket, err := read(o.Source.SocketUnit)
	if err != nil {
		return rendered{}, fmt.Errorf("cannot read the shipped socket unit: %w", err)
	}
	service, err := read(o.Source.ServiceUnit)
	if err != nil {
		return rendered{}, fmt.Errorf("cannot read the shipped service unit: %w", err)
	}
	renderedSocket, err := systemd.Render(socket, paths)
	if err != nil {
		return rendered{}, fmt.Errorf("%s: %w", o.Source.SocketUnit, err)
	}
	renderedService, err := systemd.Render(service, paths)
	if err != nil {
		return rendered{}, fmt.Errorf("%s: %w", o.Source.ServiceUnit, err)
	}
	renderedService, err = systemd.ApplySandbox(renderedService, sandbox)
	if err != nil {
		return rendered{}, fmt.Errorf("%s: %w", o.Source.ServiceUnit, err)
	}
	return rendered{socket: renderedSocket, service: renderedService}, nil
}

// probeSandbox asks the user manager what it can apply. A dry run asks nothing of systemd,
// so it records that this run did not measure the platform rather than claiming a set.
func probeSandbox(o Options) systemd.Sandbox {
	if o.DryRun {
		return systemd.Sandbox{Set: systemd.SetFull, Reason: "dry run: the platform was not measured"}
	}
	// The probe names the installation's home, and not the state directory the shipped unit
	// writes into: that directory is created by this installation later, and a ReadWritePaths=
	// target that does not exist yet makes systemd refuse the unit (exit status 226,
	// EXIT_NAMESPACE) for a reason that has nothing to do with the platform — a target under
	// /tmp is the same trap once PrivateTmp=yes has replaced /tmp with an empty tmpfs
	// (measured, docs/native/evidence/phase-24/local-probe.txt).
	return o.Prober.Sandbox(o.Layout.Home)
}

// sandboxNote is the line a reader and an uninstall need: which half of the sandbox this
// installation carries, and why the other half is missing when it is.
func sandboxNote(sandbox systemd.Sandbox) string {
	if sandbox.Set == systemd.SetFull {
		return "full: the file-system mounts apply on this platform (PrivateTmp, ProtectSystem, ProtectHome, the kernel protections)"
	}
	return "privileges only: this platform's user manager cannot apply the file-system sandbox (" + sandbox.Reason +
		"); the unit keeps NoNewPrivileges, RestrictNamespaces, MemoryDenyWriteExecute, SystemCallFilter and UMask"
}

// firefoxManifest is the native messaging manifest, with an absolute path to the host
// link (Linux requires an absolute path) and exactly one allowed extension.
func firefoxManifest(layout Layout) ([]byte, error) {
	document := struct {
		Name              string   `json:"name"`
		Description       string   `json:"description"`
		Path              string   `json:"path"`
		Type              string   `json:"type"`
		AllowedExtensions []string `json:"allowed_extensions"`
	}{
		Name:              HostName,
		Description:       "Catppuccin Stylus theme bridge",
		Path:              layout.HostLink,
		Type:              "stdio",
		AllowedExtensions: []string{ExtensionID},
	}
	raw, err := json.MarshalIndent(document, "", "  ")
	if err != nil {
		return nil, err
	}
	return append(raw, '\n'), nil
}

// resolveProfile picks the profile the browser's own interface goes into. A machine with
// no profile yet is not a failure: Firefox creates one the first time it runs, and the
// note says how to finish by hand.
func resolveProfile(o Options) (string, string) {
	explicit := o.Profile != "" || o.ProfileName != ""
	profile, err := chrome.Resolve(o.Layout.Home, o.Profile, o.ProfileName)
	if err != nil {
		if explicit {
			return "", err.Error()
		}
		return "", fmt.Sprintf("%v; the browser's own interface was not installed (run `catpuccin-stylus chrome install` once a profile exists)", err)
	}
	if !profile.Exists {
		return "", fmt.Sprintf("%s is listed by profiles.ini but does not exist yet; the browser's own interface was not installed there", profile.Dir)
	}
	return profile.Dir, ""
}

// conflicts is every destination the installation would write over without a record
// saying it is ours: the list a user needs to add --force to, or to clean up by hand.
func conflicts(manifest *Manifest, plan *installPlan, force bool) Conflicts {
	problems := Conflicts{}
	for _, write := range plan.Writes {
		hash, err := write.hash()
		if err != nil {
			problems = append(problems, Problem{write.Path, fmt.Sprintf("cannot read what would be installed here: %v", err)})
			continue
		}
		info, err := os.Lstat(write.Path)
		if err != nil {
			continue
		}
		if info.IsDir() {
			problems = append(problems, Problem{write.Path, "a directory is in the way of a file this installation owns"})
			continue
		}
		if existing, err := hashFile(write.Path); err == nil && existing == hash {
			// Already exactly what this installation writes: nothing of anybody's is lost.
			continue
		}
		// The record's own hash is what decides: a file that still carries the bytes this
		// installation wrote is ours to replace (the source may have moved on), and one
		// that does not is somebody's edit.
		if manifest.oursToReplace(write.Path) {
			continue
		}
		if force {
			continue
		}
		problems = append(problems, Problem{write.Path, conflictReason(manifest, write)})
	}
	if info, err := os.Lstat(plan.Link.Path); err == nil {
		target, linkErr := os.Readlink(plan.Link.Path)
		switch {
		case linkErr == nil && target == plan.Link.Target:
		case linkErr == nil && manifest.ownsLink(plan.Link.Path, target):
		case linkErr == nil:
			problems = append(problems, Problem{plan.Link.Path, fmt.Sprintf("this is a symlink to %s, not the host link this installation installs", target)})
		case !info.IsDir():
			problems = append(problems, Problem{plan.Link.Path, "this path exists and is not a symlink"})
		}
	}
	if force {
		return problems[:0]
	}
	return problems
}

// conflictReason says which of the two conflicts this is: a file this installation never
// wrote, or one of ours that has been changed since.
func conflictReason(manifest *Manifest, write writeSpec) string {
	if manifest.entry(write.Path) != nil {
		return "this file was installed here and has been changed since"
	}
	return reasonFor(write)
}

func reasonFor(write writeSpec) string {
	switch write.Kind {
	case KindUnit:
		return "a unit file of this name is already there and this installation did not write it"
	case KindBinary:
		return "an executable of this name is already there and this installation did not write it"
	case KindFirefox:
		return "a native messaging manifest of this name is already there and this installation did not write it"
	default:
		return "this file is already there and this installation did not write it"
	}
}

// --- applying the plan --------------------------------------------------------

// runner performs a plan, writes the record, and can undo what it did.
type runner struct {
	o        Options
	manifest *Manifest
	changes  []Change
	changed  int
	// journaled is what *this* run entered in the record, in the order it was entered. A
	// failed run undoes these and leaves the state it found, which is what makes a failed
	// reinstall different from an uninstall.
	journaled []string
	// prior is the record of the installation this run found, when there was one. A run
	// that fails puts it back instead of leaving its own "installing" status behind: the
	// alternative is that the *next* install "recovers" a working installation into
	// nothing.
	prior *Manifest
}

func (o Options) withDefaults() Options {
	if o.Now.IsZero() {
		o.Now = time.Now().UTC()
	}
	if o.Manager == nil {
		o.Manager = systemd.New()
	}
	if o.Prober == nil {
		o.Prober = systemd.NewProber()
	}
	return o
}

func (r *runner) report(action, path, note string) {
	change := Change{Action: action, Path: path, Note: note}
	r.changes = append(r.changes, change)
	if r.o.Report != nil {
		r.o.Report(change)
	}
}

// save writes the record. A dry run writes nothing, which is why every mutation below
// asks before it touches anything.
func (r *runner) save() error {
	if r.o.DryRun || r.manifest == nil {
		return nil
	}
	return r.manifest.save(r.o.Layout.ManifestPath)
}

// journal enters a path in the record before it is created, so an interrupted run is a
// list of things to undo rather than a guess.
func (r *runner) journal(owned Owned) error {
	if r.o.DryRun {
		return nil
	}
	if r.manifest.entry(owned.Path) == nil {
		r.journaled = append(r.journaled, owned.Path)
	}
	r.manifest.put(owned)
	return r.save()
}

// abort undoes everything this run recorded — and only that, so a failed reinstall gives
// back the installation it found instead of removing it, and a failed first installation
// leaves the directory as it was found.
func (r *runner) abort(out Result, cause error) (Result, error) {
	if r.o.DryRun {
		return out, cause
	}
	if r.prior == nil {
		// There was no installation to go back to, so the record this run wrote describes
		// a state that does not exist. It goes first: the directories are swept after it,
		// and the record lives in one of them.
		_ = os.Remove(r.o.Layout.ManifestPath)
	}
	undone, err := r.undoPaths(r.journaled)
	if err != nil {
		return out, fmt.Errorf("%w (and rolling back the partial installation failed: %v)", cause, err)
	}
	out.Changes = append(r.changes, undone...)
	if r.prior != nil {
		*r.manifest = *r.prior
		if err := r.save(); err != nil {
			return out, fmt.Errorf("%w (and restoring the previous record failed: %v)", cause, err)
		}
	}
	return out, cause
}

// undoPaths reverses the record's entries for these paths.
func (r *runner) undoPaths(paths []string) ([]Change, error) {
	entries := make([]Owned, 0, len(paths))
	for _, path := range paths {
		if entry := r.manifest.entry(path); entry != nil {
			entries = append(entries, *entry)
		}
	}
	before := len(r.changes)
	if err := r.undoEntries(entries); err != nil {
		return r.changes[before:], err
	}
	return r.changes[before:], nil
}

// undoEntries reverses what was installed: the files and symlinks newest first, then the
// directories deepest first, because a directory can only go once what lived inside it
// has gone.
func (r *runner) undoEntries(entries []Owned) error {
	if err := r.undoFiles(entries); err != nil {
		return err
	}
	return r.undoDirs(entries)
}

func (r *runner) undoFiles(entries []Owned) error {
	for index := len(entries) - 1; index >= 0; index-- {
		if entries[index].Kind == KindDir {
			continue
		}
		if err := r.undo(entries[index]); err != nil {
			return err
		}
	}
	return nil
}

func (r *runner) undoDirs(entries []Owned) error {
	dirs := make([]Owned, 0, len(entries))
	for _, entry := range entries {
		if entry.Kind == KindDir {
			dirs = append(dirs, entry)
		}
	}
	sort.SliceStable(dirs, func(i, j int) bool { return len(dirs[i].Path) > len(dirs[j].Path) })
	for _, dir := range dirs {
		if err := r.undo(dir); err != nil {
			return err
		}
	}
	return nil
}

func (r *runner) mkdirs(dirs []dirSpec) error {
	for _, dir := range dirs {
		if err := r.mkdir(dir.Path, dir.Mode); err != nil {
			return err
		}
	}
	return nil
}

// claimDirs records the ownership of the directories this installation needs, before the
// first of them exists. `Created` is what an uninstall acts on, so it has to be decided
// while the answer is still "this installation made it".
func (r *runner) claimDirs(dirs []dirSpec) error {
	for _, dir := range dirs {
		if err := r.o.Layout.guardPath(dir.Path, false); err != nil {
			return err
		}
		present, err := exists(dir.Path)
		if err != nil {
			return err
		}
		if err := r.journal(Owned{Path: dir.Path, Kind: KindDir, Mode: uint32(dir.Mode), Created: !present}); err != nil {
			return err
		}
	}
	return nil
}

func (r *runner) mkdir(path string, mode os.FileMode) error {
	if err := r.o.Layout.guardPath(path, false); err != nil {
		return err
	}
	present, err := exists(path)
	if err != nil {
		return err
	}
	if present {
		info, err := os.Lstat(path)
		if err != nil {
			return err
		}
		if !info.IsDir() {
			return &Problem{path, "a file is in the way of a directory this installation needs"}
		}
		if err := r.journal(Owned{Path: path, Kind: KindDir, Mode: uint32(mode), Created: false}); err != nil {
			return err
		}
		return nil
	}
	r.report("mkdir", path, "")
	if r.o.DryRun {
		return nil
	}
	if err := r.journal(Owned{Path: path, Kind: KindDir, Mode: uint32(mode), Created: true}); err != nil {
		return err
	}
	return os.MkdirAll(path, mode)
}

func (r *runner) writeFiles(writes []writeSpec) error {
	for _, write := range writes {
		if err := r.write(write); err != nil {
			return err
		}
	}
	return nil
}

func (r *runner) write(write writeSpec) error {
	if err := r.o.Layout.guardPath(write.Path, false); err != nil {
		return err
	}
	expected, err := write.hash()
	if err != nil {
		return err
	}
	if current, err := hashFile(write.Path); err == nil && current == expected {
		// Already exactly what this installation writes: keep it, and make sure the
		// record owns it again (a reinstall after a lost record is not a conflict).
		r.report("keep", write.Path, write.Note)
		return r.journal(Owned{Path: write.Path, Kind: write.Kind, SHA256: expected, Mode: uint32(write.Mode)})
	}
	backup := ""
	if present, err := exists(write.Path); err != nil {
		return err
	} else if present {
		if !r.o.Force && !r.manifest.oursToReplace(write.Path) {
			return &Problem{write.Path, conflictReason(r.manifest, write)}
		}
		backup = backupName(write.Path, r.o.Now)
		r.report("backup", backup, "kept for the uninstall to restore")
		if !r.o.DryRun {
			if err := os.Rename(write.Path, backup); err != nil {
				return fmt.Errorf("cannot move %s aside: %w", write.Path, err)
			}
		}
	}
	r.report(write.Verb, write.Path, write.Note)
	r.changed++
	if r.o.DryRun {
		return nil
	}
	if err := r.journal(Owned{Path: write.Path, Kind: write.Kind, SHA256: expected, Mode: uint32(write.Mode)}); err != nil {
		return err
	}
	if backup != "" {
		r.manifest.addBackup(write.Path, backup)
		if err := r.save(); err != nil {
			return err
		}
	}
	if write.From != "" {
		return copyInto(write.From, write.Path, write.Mode)
	}
	return writeAtomic(write.Path, write.Data, write.Mode)
}

func (r *runner) writeLink(link linkSpec) error {
	// The leaf is a symlink by design, so the guard checks its parents only; what the
	// path itself is gets its own answer below.
	if err := r.o.Layout.guardPath(link.Path, true); err != nil {
		return err
	}
	if target, err := os.Readlink(link.Path); err == nil {
		if target == link.Target {
			r.report("keep", link.Path, "the host link")
			return r.journal(Owned{Path: link.Path, Kind: KindLink, Link: link.Target})
		}
		return &Problem{link.Path, fmt.Sprintf("this is a symlink to %s, not the host link this installation installs", target)}
	}
	if present, err := exists(link.Path); err != nil {
		return err
	} else if present {
		return &Problem{link.Path, "this path exists and is not a symlink"}
	}
	r.report("symlink", link.Path, "Firefox spawns the host by this name")
	r.changed++
	if r.o.DryRun {
		return nil
	}
	if err := r.journal(Owned{Path: link.Path, Kind: KindLink, Link: link.Target}); err != nil {
		return err
	}
	return os.Symlink(link.Target, link.Path)
}

// activate reloads the user manager and enables the socket unit. A machine without a
// reachable manager is not a failed installation: the units are on disk, the record says
// they are not active, and the doctor reports it as not verified.
func (r *runner) activate(plan *installPlan) error {
	if !plan.Activate {
		r.report("keep", plan.Socket, "not activated: systemd was not asked for (`--home` without `--systemd`)")
		return nil
	}
	available, reason := r.o.Manager.Available()
	if !available {
		r.report("warn", plan.Socket, "the user manager is not reachable ("+reason+"); the units are installed but not active")
		return nil
	}
	r.report("reload", "systemctl --user", "daemon-reload: the new units are read")
	r.changed++
	if r.o.DryRun {
		return nil
	}
	if err := r.o.Manager.Reload(); err != nil {
		return err
	}
	r.report("enable", systemd.SocketUnit, "enabled and started: the socket owns activation")
	if err := r.o.Manager.EnableNow(systemd.SocketUnit); err != nil {
		return err
	}
	state, err := r.o.Manager.IsActive(systemd.SocketUnit)
	if err != nil {
		return err
	}
	if state != "active" {
		return fmt.Errorf("%s is %s after enable --now", systemd.SocketUnit, state)
	}
	r.manifest.Systemd = SystemdRecord{
		UnitDir: r.o.Layout.UnitDir,
		Units:   []string{systemd.SocketUnit, systemd.ServiceUnit},
		Socket:  r.o.Layout.Paths.Socket,
		Enabled: true,
		Active:  true,
	}
	return r.save()
}

// chrome installs the browser's own interface through the same code the `chrome`
// command drives, and records the profile so an uninstall can undo exactly that.
func (r *runner) chrome(profile, note string) error {
	if profile == "" {
		if note != "" {
			r.report("warn", "firefox profile", note)
		}
		return nil
	}
	result, err := chrome.Install(profile, chrome.Options{DryRun: r.o.DryRun, Force: r.o.Force, Now: r.o.Now})
	if err != nil {
		return err
	}
	for _, change := range result.Changes {
		r.report(change.Action, change.Path, change.Note)
	}
	if result.Action == "already-installed" {
		r.report("keep", profile, "userChrome.css and the preference are already in place")
	}
	if r.o.DryRun {
		return nil
	}
	r.manifest.Chrome = &ChromeRecord{Profile: profile, Record: chromeRecordPath(profile), Backup: result.Backup}
	return r.save()
}

func (r *runner) chromeRollback(profile string) error {
	result, err := chrome.Rollback(profile, chrome.Options{DryRun: r.o.DryRun, Force: r.o.Force, Now: r.o.Now})
	if err != nil {
		return fmt.Errorf("the browser's own interface in %s: %w", profile, err)
	}
	for _, change := range result.Changes {
		r.report(change.Action, change.Path, change.Note)
	}
	return nil
}

// deactivate takes the units out of the user manager before their files go away, so the
// daemon behind the socket is stopped rather than orphaned.
func (r *runner) deactivate(manifest *Manifest) error {
	if !r.o.Activate {
		if manifest.Systemd.Enabled {
			r.report("keep", systemd.SocketUnit, "still enabled: systemd was not asked (`--home` without `--systemd`)")
		}
		return nil
	}
	available, reason := r.o.Manager.Available()
	if !available {
		if manifest.Systemd.Enabled {
			r.report("warn", systemd.SocketUnit, "the user manager is not reachable ("+reason+"); the unit files are removed and the manager will forget them on its next reload")
		}
		return nil
	}
	if err := r.o.Manager.DisableNow(systemd.SocketUnit); err != nil {
		return err
	}
	if err := r.o.Manager.Stop(systemd.ServiceUnit); err != nil {
		return err
	}
	r.report("disable", systemd.SocketUnit, "stopped and disabled")
	r.changed++
	return nil
}

// remove is removeEntry for a path the record does not describe: a purge target.
func (r *runner) remove(path string) error {
	if err := r.o.Layout.guardPath(path, true); err != nil {
		return err
	}
	present, err := exists(path)
	if err != nil {
		return err
	}
	if !present {
		return nil
	}
	r.report("remove", path, "")
	r.changed++
	if r.o.DryRun {
		return nil
	}
	return os.Remove(path)
}

func (r *runner) removeOwnFile(path, note string) error {
	present, err := exists(path)
	if err != nil {
		return err
	}
	if !present {
		return nil
	}
	r.report("remove", path, note)
	r.changed++
	if r.o.DryRun {
		return nil
	}
	return os.Remove(path)
}

func (r *runner) removeDir(path string) error {
	present, err := exists(path)
	if err != nil {
		return err
	}
	if !present {
		return nil
	}
	empty, err := isEmptyDir(path)
	if err != nil {
		return err
	}
	if !empty {
		r.report("keep", path, "not empty: what is left in it is not this installation's")
		return nil
	}
	r.report("rmdir", path, "")
	r.changed++
	if r.o.DryRun {
		return nil
	}
	return os.Remove(path)
}

// undo reverses one recorded step: a file only if it still carries the bytes this
// installation wrote, a directory only if this installation created it and left it
// empty, and the user's file comes back from the backup when there was one.
func (r *runner) undo(entry Owned) error {
	switch entry.Kind {
	case KindDir:
		if !entry.Created {
			return nil
		}
		return r.removeDir(entry.Path)
	case KindLink:
		target, err := os.Readlink(entry.Path)
		if err != nil {
			if os.IsNotExist(err) {
				r.report("gone", entry.Path, "already removed")
				return nil
			}
			return err
		}
		if target != entry.Link {
			r.report("keep", entry.Path, "this symlink is not the one this installation created")
			return nil
		}
		return r.remove(entry.Path)
	default:
		current, err := hashFile(entry.Path)
		if err != nil {
			if os.IsNotExist(err) {
				r.report("gone", entry.Path, "already removed")
				return r.restore(entry)
			}
			return err
		}
		if entry.SHA256 != "" && current != entry.SHA256 {
			r.report("keep", entry.Path, "written by someone else since the installation")
			return nil
		}
		if err := r.remove(entry.Path); err != nil {
			return err
		}
		return r.restore(entry)
	}
}

// restore puts back the file the user had before this installation moved it aside. Only
// the oldest backup is restored — that one is the user's own file — and any later copy
// is left on disk with a note, because deleting a copy of something the user wrote is
// not what an uninstall is for.
func (r *runner) restore(entry Owned) error {
	if len(entry.Backups) == 0 {
		return nil
	}
	oldest := entry.Backups[0]
	if present, err := exists(oldest); err != nil || !present {
		r.report("gone", oldest, "the backup this installation kept is no longer there")
		return err
	}
	if present, err := exists(entry.Path); err != nil {
		return err
	} else if present {
		r.report("keep", entry.Path, "restoring the backup would overwrite a file that is there now")
		return nil
	}
	r.report("restore", entry.Path, "the file this installation replaced")
	if r.o.DryRun {
		return nil
	}
	return os.Rename(oldest, entry.Path)
}

// --- small helpers ------------------------------------------------------------

// cloneManifest copies a record deeply enough to be kept as "what was there before":
// the entries are the part a failed run rewrites.
func cloneManifest(manifest *Manifest) *Manifest {
	copied := *manifest
	copied.Entries = make([]Owned, len(manifest.Entries))
	for index, entry := range manifest.Entries {
		copied.Entries[index] = entry
		copied.Entries[index].Backups = append([]string(nil), entry.Backups...)
	}
	copied.Notes = append([]string(nil), manifest.Notes...)
	return &copied
}

func newManifest(o Options) *Manifest {
	return &Manifest{
		Schema:      Schema,
		Status:      StatusInstalling,
		AppVersion:  version.Version,
		Protocol:    protocol.Version,
		InstalledAt: nowString(o.Now),
		UpdatedAt:   nowString(o.Now),
		Binary:      o.Layout.Binary,
		DataDir:     o.Layout.Paths.Data,
		StateDir:    o.Layout.Paths.StateDir,
		ConfigDir:   o.Layout.Paths.ConfigDir,
		Socket:      o.Layout.Paths.Socket,
	}
}

func manifestEntriesPath(o Options) string { return o.Layout.ManifestPath }

func chromeRecordPath(profile string) string {
	return filepath.Join(profile, "chrome", ".catppuccin-stylus.json")
}

func nowString(now time.Time) string { return now.UTC().Format(time.RFC3339) }

func backupName(path string, now time.Time) string {
	return path + BackupSuffix + now.UTC().Format("20060102T150405Z")
}

func hashBytes(raw []byte) string {
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func hashFile(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	digest := sha256.New()
	if _, err := io.Copy(digest, file); err != nil {
		return "", err
	}
	return hex.EncodeToString(digest.Sum(nil)), nil
}

// writeAtomic writes a file so a reader never sees a half-written one: a temp file in the
// same directory, fsynced, then renamed over the target.
func writeAtomic(path string, data []byte, mode os.FileMode) error {
	temp := path + ".tmp"
	file, err := os.OpenFile(temp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, mode)
	if err != nil {
		return err
	}
	if _, err := file.Write(data); err != nil {
		file.Close()
		os.Remove(temp)
		return err
	}
	if err := file.Sync(); err != nil {
		file.Close()
		os.Remove(temp)
		return err
	}
	if err := file.Close(); err != nil {
		os.Remove(temp)
		return err
	}
	if err := os.Chmod(temp, mode); err != nil {
		os.Remove(temp)
		return err
	}
	if err := os.Rename(temp, path); err != nil {
		os.Remove(temp)
		return err
	}
	return nil
}

// copyInto installs a file the way the build produced it, byte for byte, without holding
// a compiled stylesheet or a 3.6 MiB binary in memory twice.
func copyInto(from, to string, mode os.FileMode) error {
	source, err := os.Open(from)
	if err != nil {
		return err
	}
	defer source.Close()
	temp := to + ".tmp"
	target, err := os.OpenFile(temp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, mode)
	if err != nil {
		return err
	}
	if _, err := io.Copy(target, source); err != nil {
		target.Close()
		os.Remove(temp)
		return err
	}
	if err := target.Sync(); err != nil {
		target.Close()
		os.Remove(temp)
		return err
	}
	if err := target.Close(); err != nil {
		os.Remove(temp)
		return err
	}
	if err := os.Chmod(temp, mode); err != nil {
		os.Remove(temp)
		return err
	}
	if err := os.Rename(temp, to); err != nil {
		os.Remove(temp)
		return err
	}
	return nil
}
