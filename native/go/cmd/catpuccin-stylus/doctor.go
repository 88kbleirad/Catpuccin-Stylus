// The diagnostic command: what this binary is, what an installation recorded, and which
// of the things that must agree with each other do not.
//
// It reads files, asks the user manager, asks fc-match one question (no shell, no
// pipeline) and asks the daemon over its own socket, and it changes nothing anywhere.
//
// Four verdicts, printed as the first column, and the last one is the reason this command
// exists rather than a shell script:
//
//	PASS          observed, and what it should be
//	WARN          observed, and worth knowing about; nothing needs authorizing
//	FAIL          observed, and wrong; the exit code is 1
//	NOT VERIFIED  not observable from here. The report says what would settle it instead
//	              of inventing an answer: a doctor that guesses is worse than no doctor.
package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/chrome"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/client"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/install"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/protocol"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/state"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/systemd"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/version"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/vocabulary"
)

// The four verdicts. They are the tokens `--json` prints; statusLabel is the only place
// they become the words a person reads.
const (
	statusOK         = "ok"
	statusWarn       = "warn"
	statusFail       = "fail"
	statusUnverified = "unverified"
)

// typographyFamily is the family the typography sheet asks for; the system may substitute
// another one, which is exactly what the typography check reports.
const typographyFamily = "Maple Mono NF CN"

// printJSON writes any protocol value as JSON; a machine reads it, so a failure to
// serialize is a failure of the command.
func printJSON(w io.Writer, value any) int {
	encoder := json.NewEncoder(w)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(value); err != nil {
		fmt.Fprintf(os.Stderr, "cannot print JSON: %v\n", err)
		return exitError
	}
	return exitOK
}

// check is one line of the doctor's report.
type check struct {
	Name   string `json:"name"`
	Status string `json:"status"` // ok, warn, fail or unverified
	Detail string `json:"detail"`
}

func statusLabel(status string) string {
	switch status {
	case statusOK:
		return "PASS"
	case statusWarn:
		return "WARN"
	case statusFail:
		return "FAIL"
	default:
		return "NOT VERIFIED"
	}
}

// runDoctor answers the questions a bug report needs answered, in the order a reader needs
// them: this binary, then what is installed, then every mechanism that has to agree with
// the installation, and last the one claim nothing on this machine can prove.
func runDoctor(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("doctor", flag.ContinueOnError)
	fs.SetOutput(stderr)
	flags := newCommonFlags(fs)
	flavorsPath := fs.String("flavors", "", "generated flavors.json (default <data>/flavors.json)")
	home := fs.String("home", "", "sandbox: treat this directory as $HOME and keep every XDG base inside it")
	profile := fs.String("profile", "", "Firefox profile directory to check (default: every profile that exists)")
	name := fs.String("name", "", "Firefox profile name from profiles.ini")
	if err := fs.Parse(args); err != nil {
		return exitUsage
	}
	// `--home` first: every path below is resolved from the environment it re-points.
	if *home != "" {
		if err := sandbox(*home); err != nil {
			fmt.Fprintf(stderr, "%v\n", err)
			return exitError
		}
	}
	layout, err := install.ResolveLayout()
	if err != nil {
		fmt.Fprintf(stderr, "%v\n", err)
		return exitError
	}
	paths := flags.paths()
	checks := []check{}

	// 1. the executable doing the reporting.
	checks = append(checks, checkExecutable())

	// 2. the generated table the daemon validates every change against.
	checks = append(checks, checkVocabulary(*flavorsPath, paths))

	// 3. what an installation recorded, and what it says about itself.
	record, manifest := checkRecord(layout)
	checks = append(checks, record)

	// 4. every directory this session resolves, the state file, and the compiled data.
	for _, dir := range []struct{ name, path, hint string }{
		{"config dir", paths.ConfigDir, "the daemon reads its policy here; `catpuccin-stylus install` or the first policy change creates it"},
		{"state dir", paths.StateDir, "`catpuccin-stylus install` creates it (0700: the daemon writes the current selection there)"},
		{"data dir", paths.DataDir, "`catpuccin-stylus install` creates it (0700: the daemon validates against the tables there)"},
		{"runtime dir", paths.RuntimeDir, "systemd creates it, or `catpuccin-stylus daemon` binds the control socket in it"},
	} {
		checks = append(checks, checkDirectory(dir.name, dir.path, dir.hint))
	}
	checks = append(checks, checkStateFile(paths.State))
	checks = append(checks, checkStylesheets(filepath.Join(paths.Data, install.GeneratedDir), manifest))

	// 5. the user manager and the two units it was asked to load, and which sandbox those
	// units carry on this machine.
	checks = append(checks, checkSandbox(layout))
	checks = append(checks, checkSystemd()...)

	// 6. the control socket on disk.
	checks = append(checks, checkSocket(paths))

	// 7. the daemon on the other end of it, which is also the IPC compatibility check.
	daemon, status := checkDaemon(paths, flags.logger(stderr))
	checks = append(checks, daemon)

	// 8. what Firefox reads to spawn a host.
	checks = append(checks, checkHostManifest(layout))

	// 9. the browser's own interface.
	checks = append(checks, checkChrome(layout.Home, *profile, *name))

	// 10. the font the typography sheet names.
	checks = append(checks, checkTypography())

	// 11. the one thing nothing outside the browser can answer.
	checks = append(checks, checkExtension(status))

	counts := map[string]int{}
	for _, entry := range checks {
		counts[entry.Status]++
	}
	if flags.asJSON {
		if code := printJSON(stdout, checks); code != exitOK {
			return code
		}
	} else {
		for _, entry := range checks {
			fmt.Fprintf(stdout, "%-12s %-22s %s\n", statusLabel(entry.Status), entry.Name, entry.Detail)
		}
	}
	reportSummary(stderr, counts)
	if counts[statusFail] > 0 {
		return exitError
	}
	return exitOK
}

// reportSummary is the one line a script reads: the failure count it acts on, and the
// counts that say how much of the report is not a verdict.
func reportSummary(stderr io.Writer, counts map[string]int) {
	switch {
	case counts[statusFail] > 0:
		fmt.Fprintf(stderr, "doctor: %d check(s) failed, %d warning(s), %d not verified\n",
			counts[statusFail], counts[statusWarn], counts[statusUnverified])
	case counts[statusWarn] > 0 || counts[statusUnverified] > 0:
		fmt.Fprintf(stderr, "doctor: nothing failed, %d warning(s), %d not verified\n",
			counts[statusWarn], counts[statusUnverified])
	}
}

// checkExecutable reports this process's own binary: a bug report that does not say which
// build produced it cannot be answered.
func checkExecutable() check {
	path, err := os.Executable()
	if err != nil {
		return check{"executable", statusFail, fmt.Sprintf("cannot resolve this binary's own path: %v", err)}
	}
	info, err := os.Stat(path)
	if err != nil {
		return check{"executable", statusFail, fmt.Sprintf("%s cannot be read: %v", path, err)}
	}
	return check{"executable", statusOK, fmt.Sprintf("%s (%d byte(s), version %s, protocol %d)",
		path, info.Size(), version.Version, protocol.Version)}
}

// checkVocabulary parses the table the daemon validates every change against: without it
// the daemon refuses to start, and a doctor that cannot see it is the only place a broken
// table is visible before the daemon's own error.
func checkVocabulary(flavorsPath string, paths state.Paths) check {
	resolved, err := resolveVocabulary(flavorsPath, paths)
	if err != nil {
		return check{"vocabulary", statusFail, fmt.Sprintf("%s cannot be read: %v", wantedVocabulary(flavorsPath, paths), err)}
	}
	vocab, err := vocabulary.Load(resolved)
	if err != nil {
		return check{"vocabulary", statusFail, fmt.Sprintf("%s: %v; the daemon validates every change against this table, so `catpuccin-stylus install` writes a good one (or point --flavors at one)", resolved, err)}
	}
	return check{"vocabulary", statusOK, fmt.Sprintf("%s (%d flavours, %d accents)", resolved, len(vocab.Flavors()), len(vocab.Accents()))}
}

// wantedVocabulary is the path resolveVocabulary looked for first: the flag, then the
// environment, then the installed data directory.
func wantedVocabulary(flavorsPath string, paths state.Paths) string {
	if flavorsPath != "" {
		return flavorsPath
	}
	if env := os.Getenv("CATPPUCCIN_STYLUS_FLAVORS"); env != "" {
		return env
	}
	return joinPath(paths.Data, "flavors.json")
}

// checkRecord reads the ownership record the installer wrote. It returns the record itself
// so the stylesheet check can verify what it lists.
func checkRecord(layout install.Layout) (check, *install.Manifest) {
	manifest, err := install.LoadManifest(layout.ManifestPath)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return check{"install record", statusWarn,
			fmt.Sprintf("not installed; run `catpuccin-stylus install` (no record at %s)", layout.ManifestPath)}, nil
	case err != nil:
		return check{"install record", statusFail, err.Error()}, nil
	case manifest.Status == install.StatusInstalling:
		return check{"install record", statusWarn,
			fmt.Sprintf("an installation was interrupted; the next install recovers it (%s)", layout.ManifestPath)}, manifest
	case manifest.Status != install.StatusInstalled:
		return check{"install record", statusFail,
			fmt.Sprintf("%s carries status %q, which this build does not write; check it by hand", layout.ManifestPath, manifest.Status)}, manifest
	}
	detail := fmt.Sprintf("%s: catpuccin-stylus %s, %d entries, socket %s, systemd enabled=%t active=%t",
		layout.ManifestPath, manifest.AppVersion, len(manifest.Entries), manifest.Socket,
		manifest.Systemd.Enabled, manifest.Systemd.Active)
	if manifest.AppVersion != version.Version {
		detail += fmt.Sprintf("; the record was written by %s and this binary is %s, so `catpuccin-stylus install` has to run again",
			manifest.AppVersion, version.Version)
	}
	return check{"install record", statusOK, detail}, manifest
}

// checkDirectory reports one XDG directory: present and 0700 is what the daemon needs, and
// a missing one is only a warning because the first command that needs it creates it.
func checkDirectory(name, path, hint string) check {
	info, err := os.Stat(path)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return check{name, statusWarn, fmt.Sprintf("%s does not exist; %s", path, hint)}
	case err != nil:
		return check{name, statusFail, fmt.Sprintf("%s cannot be read: %v", path, err)}
	case !info.IsDir():
		return check{name, statusFail, fmt.Sprintf("%s exists and is not a directory", path)}
	}
	if mode := info.Mode().Perm(); mode != 0o700 {
		return check{name, statusWarn, fmt.Sprintf("%s has mode %o, expected 700; chmod 700 %s", path, mode, path)}
	}
	return check{name, statusOK, fmt.Sprintf("%s (0700)", path)}
}

// checkSandbox reports which half of the sandbox the installed service unit carries. It
// reads the unit rather than the record, because the unit is what the manager applies: an
// installation whose platform could not apply the file-system mounts says so here, and a
// unit that names them is one systemd will either apply or refuse — silently doing neither
// is the failure Phase 23 found (docs/native/security.md §4).
func checkSandbox(layout install.Layout) check {
	raw, err := os.ReadFile(layout.ServiceUnit)
	if err != nil {
		return check{"sandbox", statusUnverified,
			fmt.Sprintf("no installed service unit to read at %s: %v; run `catpuccin-stylus install`", layout.ServiceUnit, err)}
	}
	unit := string(raw)
	switch {
	case strings.Contains(unit, "PrivateTmp=yes"):
		return check{"sandbox", statusOK, "the file-system sandbox is installed (PrivateTmp, ProtectSystem, ProtectHome, the kernel protections) beside the privilege and seccomp restrictions"}
	case strings.Contains(unit, "NoNewPrivileges=yes"):
		return check{"sandbox", statusWarn,
			"this platform's user manager cannot apply the file-system mounts, so the unit carries the privilege and seccomp restrictions only; `catpuccin-stylus install` records what it measured"}
	default:
		return check{"sandbox", statusWarn, "the installed service unit carries no sandbox directives this build knows; reinstall with `catpuccin-stylus install`"}
	}
}

// checkStylesheets counts the compiled data and, when an installation recorded it, verifies
// every recorded data file against its SHA256: an installed table the daemon validates
// against is only worth having if it is still the one that was installed.
func checkStylesheets(dir string, manifest *install.Manifest) check {
	compiled := countFiles(dir, ".css")
	recorded := 0
	if manifest != nil {
		for _, entry := range manifest.Entries {
			if entry.Kind != install.KindData || entry.SHA256 == "" {
				continue
			}
			recorded++
			sum, err := hashFile(entry.Path)
			switch {
			case err != nil:
				return check{"stylesheets", statusFail,
					fmt.Sprintf("the record lists %s and it cannot be read: %v; run `catpuccin-stylus install` to restore it", entry.Path, err)}
			case sum != entry.SHA256:
				return check{"stylesheets", statusFail,
					fmt.Sprintf("%s no longer matches the SHA256 the record lists; run `catpuccin-stylus install` to restore it", entry.Path)}
			}
		}
	}
	switch {
	case compiled == 0:
		return check{"stylesheets", statusWarn,
			fmt.Sprintf("no compiled stylesheet under %s; run `catpuccin-stylus install` (or native/build/build-css.mjs)", dir)}
	case recorded == 0:
		return check{"stylesheets", statusOK,
			fmt.Sprintf("%d compiled stylesheet(s) under %s (no install record lists them, so nothing verifies them)", compiled, dir)}
	default:
		return check{"stylesheets", statusOK,
			fmt.Sprintf("%d compiled stylesheet(s) under %s; all %d recorded data file(s) match their SHA256", compiled, dir, recorded)}
	}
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

// checkSystemd asks the user manager. A machine without one is not a broken installation —
// `catpuccin-stylus daemon` runs the same daemon by hand — so an unreachable manager is
// "not verified", never a failure.
func checkSystemd() []check {
	manager := systemd.New()
	available, managerState := manager.Available()
	if !available {
		return []check{{"systemd user manager", statusUnverified,
			fmt.Sprintf("systemctl --user is not reachable (%s), so no unit state can be observed; an installation still works by hand: `catpuccin-stylus daemon`", managerState)}}
	}
	return []check{
		{"systemd user manager", statusOK, fmt.Sprintf("systemctl --user is reachable (%s)", managerState)},
		checkSocketUnit(manager),
		checkServiceUnit(manager),
	}
}

func checkSocketUnit(manager *systemd.Manager) check {
	name := "socket unit"
	loaded, err := manager.Loaded(systemd.SocketUnit)
	if err != nil {
		return check{name, statusWarn, fmt.Sprintf("systemctl --user could not say whether %s is loaded: %v", systemd.SocketUnit, err)}
	}
	if !loaded {
		return check{name, statusWarn,
			fmt.Sprintf("%s is not loaded; systemctl --user enable --now %s (run systemctl --user daemon-reload first if the unit file is already on disk)", systemd.SocketUnit, systemd.SocketUnit)}
	}
	active, activeErr := manager.IsActive(systemd.SocketUnit)
	if active == "" {
		return check{name, statusWarn, fmt.Sprintf("%s is loaded but its state cannot be read: %v", systemd.SocketUnit, activeErr)}
	}
	enabled, enabledErr := manager.IsEnabled(systemd.SocketUnit)
	switch {
	case active != "active":
		return check{name, statusWarn,
			fmt.Sprintf("%s is loaded but %s; systemctl --user enable --now %s", systemd.SocketUnit, active, systemd.SocketUnit)}
	case enabled == "":
		return check{name, statusWarn, fmt.Sprintf("%s is active but its enablement cannot be read: %v", systemd.SocketUnit, enabledErr)}
	case enabled != "enabled":
		return check{name, statusWarn,
			fmt.Sprintf("%s is active but %s: a reboot would not bring it back; systemctl --user enable %s", systemd.SocketUnit, enabled, systemd.SocketUnit)}
	default:
		return check{name, statusOK, fmt.Sprintf("%s is loaded, %s and %s", systemd.SocketUnit, enabled, active)}
	}
}

// checkServiceUnit reports the daemon's unit. A socket-activated service is inactive
// between requests by design, so "inactive" is the normal answer, not a complaint — but a
// unit the manager has never heard of is worth saying out loud.
func checkServiceUnit(manager *systemd.Manager) check {
	loaded, err := manager.Loaded(systemd.ServiceUnit)
	if err != nil {
		return check{"service unit", statusWarn, fmt.Sprintf("systemctl --user could not say whether %s is loaded: %v", systemd.ServiceUnit, err)}
	}
	if !loaded {
		return check{"service unit", statusWarn,
			fmt.Sprintf("%s is not loaded; run `catpuccin-stylus install` (it writes and enables the units), or systemctl --user daemon-reload if the unit file is already on disk", systemd.ServiceUnit)}
	}
	active, err := manager.IsActive(systemd.ServiceUnit)
	switch {
	case active == "":
		return check{"service unit", statusWarn, fmt.Sprintf("%s is loaded but its state cannot be read: %v", systemd.ServiceUnit, err)}
	case active == "failed":
		return check{"service unit", statusWarn,
			fmt.Sprintf("%s is failed; journalctl --user -u %s says why, and `catpuccin-stylus daemon` runs the same daemon in the foreground", systemd.ServiceUnit, systemd.ServiceUnit)}
	default:
		return check{"service unit", statusOK,
			fmt.Sprintf("%s is %s (socket-activated: the socket starts it with the next request)", systemd.ServiceUnit, active)}
	}
}

// checkDaemon dials the daemon and asks it who it is. The protocol number is the IPC
// compatibility check: a client and a daemon that disagree there cannot talk at all.
func checkDaemon(paths state.Paths, logger *slog.Logger) (check, *protocol.StatusResult) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	connection, err := client.Dial(ctx, client.Options{Socket: paths.Socket, Source: protocol.SourceCLI, Logger: logger})
	if err != nil {
		return check{"daemon", statusWarn, fmt.Sprintf("not answering on %s (%v); systemctl --user start %s, or `catpuccin-stylus daemon`",
			paths.Socket, err, systemd.SocketUnit)}, nil
	}
	defer connection.Close()
	status, err := connection.Status(ctx)
	switch {
	case err != nil:
		return check{"daemon", statusFail, fmt.Sprintf("answered on %s but reported nothing: %v", paths.Socket, err)}, nil
	case status.Protocol != protocol.Version:
		return check{"daemon", statusFail, fmt.Sprintf("the daemon on %s speaks protocol %d and this binary speaks %d; restart it (systemctl --user restart %s) so the two agree",
			paths.Socket, status.Protocol, protocol.Version, systemd.ServiceUnit)}, status
	default:
		return check{"daemon", statusOK, fmt.Sprintf("%s %s on %s (protocol %d, revision %d, %d client(s), %d subscriber(s))",
			status.Daemon, status.Version, paths.Socket, status.Protocol, status.Revision, status.Clients, status.Subscribers)}, status
	}
}

// checkHostManifest reads what Firefox needs in order to spawn a host. The detail says what
// the manifest proves and, just as important, what it does not: a file under
// ~/.mozilla is not the extension.
func checkHostManifest(layout install.Layout) check {
	path := layout.FirefoxManifest
	raw, err := os.ReadFile(path)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return check{"host manifest", statusWarn,
			fmt.Sprintf("%s does not exist; `catpuccin-stylus install` writes it, and without it Firefox cannot spawn the host", path)}
	case err != nil:
		return check{"host manifest", statusFail, fmt.Sprintf("%s cannot be read: %v", path, err)}
	}
	var manifest struct {
		Name              string   `json:"name"`
		Path              string   `json:"path"`
		Type              string   `json:"type"`
		AllowedExtensions []string `json:"allowed_extensions"`
	}
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return check{"host manifest", statusFail, fmt.Sprintf("%s is not valid JSON: %v; run `catpuccin-stylus install` to rewrite it", path, err)}
	}
	problems := []string{}
	if manifest.Name != install.HostName {
		problems = append(problems, fmt.Sprintf("name is %q and Firefox looks for %q", manifest.Name, install.HostName))
	}
	if manifest.Type != "stdio" {
		problems = append(problems, fmt.Sprintf("type is %q, expected \"stdio\"", manifest.Type))
	}
	switch info, err := os.Stat(manifest.Path); {
	case !filepath.IsAbs(manifest.Path):
		problems = append(problems, fmt.Sprintf("path is %q, which is not absolute (Firefox refuses a relative one)", manifest.Path))
	case err != nil:
		problems = append(problems, fmt.Sprintf("path %s cannot be read: %v", manifest.Path, err))
	case !info.Mode().IsRegular() || info.Mode().Perm()&0o111 == 0:
		problems = append(problems, fmt.Sprintf("path %s is not an executable file", manifest.Path))
	}
	if !slices.Equal(manifest.AllowedExtensions, []string{install.ExtensionID}) {
		problems = append(problems, fmt.Sprintf("allowed_extensions is %v, expected [%s]", manifest.AllowedExtensions, install.ExtensionID))
	}
	if len(problems) > 0 {
		return check{"host manifest", statusFail,
			fmt.Sprintf("%s: %s; run `catpuccin-stylus install` to rewrite it", path, strings.Join(problems, "; "))}
	}
	return check{"host manifest", statusOK,
		fmt.Sprintf("%s (name %s, stdio, host %s, allows %s); a manifest is not proof the extension is installed, only that Firefox will spawn this host when it asks",
			path, manifest.Name, manifest.Path, install.ExtensionID)}
}

// checkChrome reports whether a profile carries the sheet and the preference Firefox
// needs to read it. A machine with no profiles.ini yet is a warning, not a failure:
// Firefox creates one the first time it runs.
func checkChrome(home, profileDir, profileName string) check {
	var profiles []chrome.Profile
	if profileDir != "" || profileName != "" {
		selected, err := chrome.Resolve(home, profileDir, profileName)
		if err != nil {
			return check{"chrome sheet", statusFail, fmt.Sprintf("%v; `catpuccin-stylus chrome profiles` lists what this machine has", err)}
		}
		profiles = []chrome.Profile{selected}
	} else {
		discovered, err := chrome.Discover(home)
		if err != nil {
			return check{"chrome sheet", statusFail, err.Error()}
		}
		profiles = discovered
	}
	if len(profiles) == 0 {
		return check{"chrome sheet", statusWarn, fmt.Sprintf("no profiles.ini under %s", strings.Join(chrome.Roots(home), ", "))}
	}
	var installed, missing []string
	for _, profile := range profiles {
		if !profile.Exists {
			continue
		}
		state, err := chrome.Inspect(profile.Dir)
		if err != nil {
			return check{"chrome sheet", statusFail, fmt.Sprintf("%s: %v", profile.Dir, err)}
		}
		if state.Installed() && state.PrefEnabled {
			installed = append(installed, profile.Name)
		} else {
			missing = append(missing, profile.Name)
		}
	}
	switch {
	case len(installed) > 0 && len(missing) == 0:
		return check{"chrome sheet", statusOK, fmt.Sprintf("installed in %s", strings.Join(installed, ", "))}
	case len(installed) > 0:
		return check{"chrome sheet", statusOK, fmt.Sprintf("installed in %s, not in %s", strings.Join(installed, ", "), strings.Join(missing, ", "))}
	case len(missing) > 0:
		return check{"chrome sheet", statusWarn, fmt.Sprintf("not installed in %s; run `catpuccin-stylus chrome install`", strings.Join(missing, ", "))}
	default:
		return check{"chrome sheet", statusWarn, fmt.Sprintf("profiles.ini lists no profile directory that exists under %s", strings.Join(chrome.Roots(home), ", "))}
	}
}

// checkTypography asks fontconfig what the family the typography sheet names resolves to.
// The sheet is shipped either way; a substitution only changes how it looks, and the
// resolved family is the answer the user needs to act on.
func checkTypography() check {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "fc-match", "-f", "%{family}\n", typographyFamily).Output()
	switch {
	case errors.Is(err, exec.ErrNotFound):
		return check{"typography", statusUnverified,
			fmt.Sprintf("fc-match is not installed, so the substitution for %q cannot be observed; install fontconfig to check it", typographyFamily)}
	case err != nil:
		return check{"typography", statusUnverified,
			fmt.Sprintf("fc-match could not be run: %v; `fc-match '%s'` by hand says what the system resolves it to", err, typographyFamily)}
	}
	family := strings.TrimSpace(string(out))
	if !strings.Contains(family, "Maple Mono") {
		return check{"typography", statusWarn,
			fmt.Sprintf("the system resolves %q to %q; install the Maple Mono NF CN font (your package manager, or MapleMono-NF-CN.zip from https://github.com/subframe7536/maple-font/releases) into ~/.local/share/fonts, then run `fc-cache -f`", typographyFamily, family)}
	}
	return check{"typography", statusOK, fmt.Sprintf("%q resolves to %q", typographyFamily, family)}
}

// checkExtension is always not verified, and says why in as many words: the daemon counts
// its subscribers, but it cannot tell one subscriber's process from another's, so no file
// and no count on this machine is evidence that a browser is connected.
func checkExtension(status *protocol.StatusResult) check {
	if status == nil {
		return check{"extension", statusUnverified,
			"the daemon is not answering and the browser side cannot be observed from here; `catpuccin-stylus status` with the browser open is what settles it"}
	}
	return check{"extension", statusUnverified,
		fmt.Sprintf("the daemon counts %d client(s) and %d subscriber(s), but a subscriber cannot be identified as the extension, so neither a manifest nor a count is proof it is connected; `catpuccin-stylus status` with the browser open is what settles it",
			status.Clients, status.Subscribers)}
}

func checkStateFile(path string) check {
	info, err := os.Stat(path)
	if err != nil {
		return check{"state file", statusWarn, fmt.Sprintf("%s does not exist yet; the first change creates it", path)}
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		return check{"state file", statusFail, fmt.Sprintf("%s has mode %o, expected 600", path, mode)}
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return check{"state file", statusFail, fmt.Sprintf("%s cannot be read: %v", path, err)}
	}
	var loaded state.State
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return check{"state file", statusFail, fmt.Sprintf("%s is not valid JSON: %v", path, err)}
	}
	if loaded.Schema != state.Schema {
		return check{"state file", statusFail, fmt.Sprintf("%s declares schema %d, this build speaks %d", path, loaded.Schema, state.Schema)}
	}
	return check{"state file", statusOK, fmt.Sprintf("%s (revision %d, %s/%s)", path, loaded.Revision, loaded.Theme.Flavor, loaded.Theme.Accent)}
}

func checkSocket(paths state.Paths) check {
	info, err := os.Stat(paths.Socket)
	if err != nil {
		return check{"socket", statusWarn, fmt.Sprintf("%s does not exist; systemd creates it, or `catpuccin-stylus daemon` binds it", paths.Socket)}
	}
	if info.Mode()&os.ModeSocket == 0 {
		return check{"socket", statusFail, fmt.Sprintf("%s exists and is not a socket", paths.Socket)}
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		return check{"socket", statusFail, fmt.Sprintf("%s has mode %o, expected 600", paths.Socket, mode)}
	}
	if dirInfo, err := os.Stat(paths.RuntimeDir); err != nil {
		return check{"socket", statusWarn, fmt.Sprintf("%s is a 0600 socket but its directory cannot be read: %v", paths.Socket, err)}
	} else if mode := dirInfo.Mode().Perm(); mode != 0o700 {
		return check{"socket", statusFail, fmt.Sprintf("%s is 0600 but its directory %s has mode %o, expected 700", paths.Socket, paths.RuntimeDir, mode)}
	}
	if connection, err := net.DialTimeout("unix", paths.Socket, time.Second); err == nil {
		connection.Close()
		return check{"socket", statusOK, fmt.Sprintf("%s (0600, accepts connections)", paths.Socket)}
	}
	return check{"socket", statusWarn, fmt.Sprintf("%s is present but nothing answers on it yet", paths.Socket)}
}

func countFiles(root, suffix string) int {
	count := 0
	err := filepath.WalkDir(root, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), suffix) {
			count++
		}
		return nil
	})
	if err != nil {
		return 0
	}
	return count
}
