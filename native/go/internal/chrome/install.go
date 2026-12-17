package chrome

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// The names this package owns. Everything it creates lives under `chrome/` except
// `user.js`, which is where Firefox reads a preference from a file the user still
// owns (docs/native/implementation-plan.md §4.3).
const (
	chromeDir    = "chrome"
	sheetName    = "userChrome.css"
	recordName   = ".catppuccin-stylus.json"
	userJSName   = "user.js"
	backupPrefix = sheetName + ".catppuccin-backup-"

	// RecordSchema is the record's document version.
	RecordSchema = 1

	// The managed block: the only lines this tool ever adds to a file the user may
	// have authored, delimited so a rollback removes exactly them.
	blockStart = "// >>> catppuccin-stylus (managed) >>>"
	blockEnd   = "// <<< catppuccin-stylus <<<"
)

// The sheet's own classification, as one of these.
const (
	SheetAbsent   = "absent"
	SheetOurs     = "ours"
	SheetModified = "modified"
	SheetForeign  = "foreign"
)

// ErrNotInstalled is what a rollback on a profile this tool never touched returns.
var ErrNotInstalled = errors.New("no catppuccin-stylus chrome install recorded here")

// Refusal is returned instead of a change that would overwrite something the user
// authored. The caller's escape hatch is Options.Force, and the message says so.
type Refusal struct {
	Path   string
	Reason string
}

func (r *Refusal) Error() string {
	return fmt.Sprintf("%s: %s; pass --force to authorize", r.Path, r.Reason)
}

// Record is the file the installer leaves beside the sheet: what it wrote, what it
// replaced, and what a rollback therefore has to undo.
type Record struct {
	Schema         int    `json:"schema"`
	Sheet          string `json:"sheetSha256"`
	InstalledAt    string `json:"installedAt"`
	Backup         string `json:"backup,omitempty"`
	CreatedUserJS  bool   `json:"createdUserJS"`
	AddedPref      bool   `json:"addedPref"`
	PrefWasEnabled bool   `json:"prefWasEnabled"`
	// Firefox persists user.js values into prefs.js at shutdown. Keep the original
	// value (nil means absent) so removing our block also undoes that persistence.
	PrefsJSCaptured bool    `json:"prefsJSCaptured,omitempty"`
	PrefsJSValue    *bool   `json:"prefsJSValue,omitempty"`
	UserJSBefore    *string `json:"userJSBefore,omitempty"`
}

// State is what the installer knows about one profile, before or after a change.
type State struct {
	Profile     string   `json:"profile"`
	SheetPath   string   `json:"sheetPath"`
	Sheet       string   `json:"sheet"`
	Record      *Record  `json:"record,omitempty"`
	Backups     []string `json:"backups"`
	PrefEnabled bool     `json:"prefEnabled"`
	PrefSource  string   `json:"prefSource"`
	// PrefExplicitFalse is set when the user's own user.js asks for the preference
	// to stay off: installing over that needs --force.
	PrefExplicitFalse bool   `json:"prefExplicitFalse,omitempty"`
	UserJS            string `json:"userJS"`
}

// Installed reports whether the profile carries the shipped sheet right now.
func (s State) Installed() bool { return s.Sheet == SheetOurs }

// Options is what the caller authorizes. The zero value writes the shipped sheet and
// refuses to overwrite anything this tool did not write.
type Options struct {
	DryRun bool
	Force  bool
	Now    time.Time
}

// A Change is one file-level effect, in the order it is applied, so a dry run and the
// real run explain themselves the same way.
type Change struct {
	Action string `json:"action"`
	Path   string `json:"path"`
	Note   string `json:"note,omitempty"`
}

// Result is what a command did (or, for a dry run, would do).
type Result struct {
	Action  string   `json:"action"`
	Profile string   `json:"profile"`
	Backup  string   `json:"backup,omitempty"`
	Changes []Change `json:"changes"`
	State   State    `json:"state"`
}

// Install writes the shipped sheet into a profile and enables the preference Firefox
// needs to read it. It is idempotent: a profile that already carries the sheet, the
// preference and a record is left alone.
func Install(dir string, opts Options) (Result, error) { return install(dir, Sheet(), opts) }

// Rollback undoes exactly what the record says was done: the backup comes back, the
// managed block goes away, the record goes away. Nothing the user authored is
// touched, and a `userChrome.css` that changed since the install is a refusal.
func Rollback(dir string, opts Options) (Result, error) { return rollback(dir, opts) }

// Inspect reads the profile without changing it.
func Inspect(dir string) (State, error) {
	layout := layoutFor(dir)
	state := State{Profile: layout.profile, SheetPath: layout.sheet}
	record, err := readRecord(layout.record)
	switch {
	case err != nil && !errors.Is(err, fs.ErrNotExist):
		return State{}, err
	case err == nil:
		state.Record = &record
	}
	userJS, err := readFileOr(layout.userJS, "")
	if err != nil {
		return State{}, err
	}
	body, block := splitBlock(userJS)
	state.UserJS = userJSState(userJS, block, body)
	sheetBytes, err := os.ReadFile(layout.sheet)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		state.Sheet = SheetAbsent
	case err != nil:
		return State{}, err
	case hashBytes(sheetBytes) == SheetHash():
		state.Sheet = SheetOurs
	case record.Sheet != "" && hashBytes(sheetBytes) == record.Sheet:
		// Our bytes from an earlier version: still ours to replace or remove.
		state.Sheet = SheetOurs
	case record.Sheet != "":
		state.Sheet = SheetModified
	default:
		state.Sheet = SheetForeign
	}
	state.Backups, err = backups(layout.chrome)
	if err != nil {
		return State{}, err
	}
	state.PrefEnabled, state.PrefSource, state.PrefExplicitFalse = prefState(layout, block, body)
	return state, nil
}

func install(dir string, sheet []byte, opts Options) (Result, error) {
	if err := validateProfile(dir); err != nil {
		return Result{}, err
	}
	layout := layoutFor(dir)
	state, err := Inspect(dir)
	if err != nil {
		return Result{}, err
	}
	result := Result{Action: "installed", Profile: layout.profile, State: state}
	record := Record{Schema: RecordSchema, Sheet: SheetHash(), InstalledAt: stamp(opts.Now)}
	if state.Record != nil {
		// Keep what the first install recorded: the backup it took is still the file
		// a rollback has to bring back.
		record.Backup = state.Record.Backup
		record.CreatedUserJS = state.Record.CreatedUserJS
		record.AddedPref = state.Record.AddedPref
		record.PrefWasEnabled = state.Record.PrefWasEnabled
		record.PrefsJSCaptured = state.Record.PrefsJSCaptured
		record.PrefsJSValue = state.Record.PrefsJSValue
		record.UserJSBefore = state.Record.UserJSBefore
	}

	upToDate := state.Installed() && state.PrefEnabled && state.Record != nil && state.Record.Sheet == SheetHash()
	if upToDate {
		result.Action = "already-installed"
		return result, nil
	}

	if state.Sheet == SheetForeign || state.Sheet == SheetModified {
		if !opts.DryRun && !opts.Force {
			return Result{}, &Refusal{Path: layout.sheet, Reason: reasonFor(state.Sheet)}
		}
		name, err := backupName(layout.chrome, opts.Now)
		if err != nil {
			return Result{}, err
		}
		record.Backup = name
		if state.Sheet == SheetForeign {
			record.PrefWasEnabled = state.PrefEnabled
		}
		result.Backup = filepath.Join(layout.chrome, name)
		result.Changes = append(result.Changes, Change{Action: "backup", Path: result.Backup, Note: "the userChrome.css that was there"})
	}
	if hashBytesOfFile(layout.sheet) != SheetHash() {
		result.Changes = append(result.Changes, Change{Action: "write", Path: layout.sheet})
	}
	if !state.PrefEnabled {
		if state.PrefExplicitFalse && !opts.DryRun && !opts.Force {
			return Result{}, &Refusal{Path: layout.userJS, Reason: Pref + " is set to false here"}
		}
		_, statErr := os.Stat(layout.userJS)
		if errors.Is(statErr, fs.ErrNotExist) {
			record.CreatedUserJS = true
		}
		if !record.AddedPref {
			prefs, err := readFileOr(filepath.Join(dir, "prefs.js"), "")
			if err != nil {
				return Result{}, err
			}
			record.PrefsJSCaptured = true
			if value, ok := prefValue(prefs, Pref); ok {
				enabled := value == "true"
				record.PrefsJSValue = &enabled
			}
			before, err := readFileOr(layout.userJS, "")
			if err != nil {
				return Result{}, err
			}
			record.UserJSBefore = &before
		}
		record.AddedPref = true
		action := "update"
		if errors.Is(statErr, fs.ErrNotExist) {
			action = "create"
		}
		result.Changes = append(result.Changes, Change{Action: action, Path: layout.userJS, Note: Pref + " = true"})
	}
	if state.Record == nil || state.Record.Sheet != record.Sheet {
		result.Changes = append(result.Changes, Change{Action: "write", Path: layout.record, Note: "the install record"})
	}
	if opts.DryRun {
		result.Action = "dry-run"
		return result, nil
	}

	if err := os.MkdirAll(layout.chrome, 0o755); err != nil {
		return Result{}, err
	}
	if record.Backup != "" && record.Backup != state.recordBackup() {
		if err := copyFile(layout.sheet, filepath.Join(layout.chrome, record.Backup)); err != nil {
			return Result{}, err
		}
	}
	if err := os.WriteFile(layout.sheet, sheet, 0o644); err != nil {
		return Result{}, err
	}
	if record.AddedPref && !state.blockPresent() {
		if err := writeBlock(layout.userJS); err != nil {
			return Result{}, err
		}
	}
	raw, err := json.MarshalIndent(record, "", "  ")
	if err != nil {
		return Result{}, err
	}
	if err := os.WriteFile(layout.record, append(raw, '\n'), 0o644); err != nil {
		return Result{}, err
	}
	result.State, err = Inspect(dir)
	if err != nil {
		return Result{}, err
	}
	return result, nil
}

func rollback(dir string, opts Options) (Result, error) {
	if err := validateProfile(dir); err != nil {
		return Result{}, err
	}
	layout := layoutFor(dir)
	state, err := Inspect(dir)
	if err != nil {
		return Result{}, err
	}
	if state.Record == nil && state.Sheet != SheetOurs {
		return Result{}, ErrNotInstalled
	}
	result := Result{Action: "rolled-back", Profile: layout.profile, State: state}
	record := Record{}
	if state.Record != nil {
		record = *state.Record
	}
	if state.Sheet == SheetModified && !opts.DryRun && !opts.Force {
		return Result{}, &Refusal{Path: layout.sheet, Reason: "a userChrome.css that changed after this tool wrote it"}
	}
	switch {
	case record.Backup != "":
		path := filepath.Join(layout.chrome, record.Backup)
		if _, err := os.Stat(path); err != nil {
			if !opts.Force {
				return Result{}, fmt.Errorf("the backup recorded at install time is missing: %s", path)
			}
			result.Changes = append(result.Changes, Change{Action: "remove", Path: layout.sheet, Note: "the recorded backup is gone"})
		} else {
			result.Backup = path
			result.Changes = append(result.Changes, Change{Action: "restore", Path: layout.sheet, Note: record.Backup})
		}
	case state.Sheet != SheetAbsent:
		result.Changes = append(result.Changes, Change{Action: "remove", Path: layout.sheet})
	}
	if state.blockPresent() {
		result.Changes = append(result.Changes, Change{Action: "update", Path: layout.userJS, Note: "remove " + Pref})
	}
	prefsPath := filepath.Join(dir, "prefs.js")
	prefs, err := readFileOr(prefsPath, "")
	if err != nil {
		return Result{}, err
	}
	restoredPrefs := prefs
	if value, ok := prefValue(prefs, Pref); record.AddedPref && ok && value == "true" {
		// An explicit false written since installation is already the user's choice.
		// Older schema-1 records lack a snapshot; AddedPref still proves we enabled it.
		restoredPrefs = withoutPref(prefs, Pref)
		if record.PrefsJSCaptured && record.PrefsJSValue != nil {
			restoredPrefs += fmt.Sprintf("user_pref(%q, %t);\n", Pref, *record.PrefsJSValue)
		}
	}
	if restoredPrefs != prefs {
		result.Changes = append(result.Changes, Change{Action: "update", Path: prefsPath, Note: "restore " + Pref + " before Firefox persisted the managed value"})
	}
	if state.Record != nil {
		result.Changes = append(result.Changes, Change{Action: "remove", Path: layout.record})
	}
	if opts.DryRun {
		result.Action = "dry-run"
		return result, nil
	}
	switch {
	case result.Backup != "":
		if err := os.Rename(result.Backup, layout.sheet); err != nil {
			return Result{}, err
		}
	case state.Sheet != SheetAbsent:
		if err := os.Remove(layout.sheet); err != nil {
			return Result{}, err
		}
	}
	if state.blockPresent() {
		if err := removeBlock(layout.userJS, record.CreatedUserJS, record.UserJSBefore); err != nil {
			return Result{}, err
		}
	}
	if restoredPrefs != prefs {
		if err := os.WriteFile(prefsPath, []byte(restoredPrefs), 0o644); err != nil {
			return Result{}, err
		}
	}
	if state.Record != nil {
		if err := os.Remove(layout.record); err != nil {
			return Result{}, err
		}
	}
	if empty, err := dirEmpty(layout.chrome); err == nil && empty {
		_ = os.Remove(layout.chrome)
	}
	result.State, err = Inspect(dir)
	if err != nil {
		return Result{}, err
	}
	return result, nil
}

// --- layout and files ---------------------------------------------------------

type layout struct {
	profile string
	chrome  string
	sheet   string
	record  string
	userJS  string
}

func layoutFor(dir string) layout {
	chrome := filepath.Join(dir, chromeDir)
	return layout{
		profile: dir,
		chrome:  chrome,
		sheet:   filepath.Join(chrome, sheetName),
		record:  filepath.Join(chrome, recordName),
		userJS:  filepath.Join(dir, userJSName),
	}
}

func (s State) recordBackup() string {
	if s.Record == nil {
		return ""
	}
	return s.Record.Backup
}

func (s State) blockPresent() bool {
	return s.UserJS == "managed" || s.UserJS == "managed+user"
}

// validateProfile refuses a directory that is neither empty (a profile about to be
// created) nor carrying a Firefox profile marker: a typo must not scatter a
// `chrome/userChrome.css` somewhere unrelated.
func validateProfile(dir string) error {
	info, err := os.Stat(dir)
	if err != nil {
		return fmt.Errorf("%s: %w", dir, err)
	}
	if !info.IsDir() {
		return fmt.Errorf("%s is not a directory", dir)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	if len(entries) == 0 {
		return nil
	}
	for _, marker := range []string{"prefs.js", "times.json", "compatibility.ini"} {
		if _, err := os.Stat(filepath.Join(dir, marker)); err == nil {
			return nil
		}
	}
	return fmt.Errorf("%s does not look like a Firefox profile (no prefs.js, times.json or compatibility.ini)", dir)
}

func reasonFor(state string) string {
	if state == SheetModified {
		return "a userChrome.css that changed after this tool wrote it"
	}
	return "a userChrome.css that this tool did not write"
}

func readRecord(path string) (Record, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return Record{}, err
	}
	record := Record{}
	if err := json.Unmarshal(raw, &record); err != nil {
		return Record{}, fmt.Errorf("%s is not a readable install record: %w", path, err)
	}
	if record.Schema != RecordSchema {
		return Record{}, fmt.Errorf("%s has schema %d, this build writes %d", path, record.Schema, RecordSchema)
	}
	return record, nil
}

func readFileOr(path, fallback string) (string, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return fallback, nil
		}
		return "", err
	}
	return string(raw), nil
}

func backups(chrome string) ([]string, error) {
	entries, err := os.ReadDir(chrome)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return []string{}, nil
		}
		return nil, err
	}
	found := []string{}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), backupPrefix) {
			found = append(found, entry.Name())
		}
	}
	sort.Strings(found)
	return found, nil
}

// backupName is the timestamped name the existing userChrome.css is kept under. A
// name already taken (two installs inside one second) gets a suffix rather than
// overwriting the earlier backup.
func backupName(chrome string, now time.Time) (string, error) {
	if now.IsZero() {
		now = time.Now()
	}
	base := fmt.Sprintf("%s%s", backupPrefix, now.UTC().Format("20060102T150405Z"))
	name := base
	for index := 2; ; index++ {
		if _, err := os.Stat(filepath.Join(chrome, name)); errors.Is(err, fs.ErrNotExist) {
			return name, nil
		} else if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return "", err
		}
		name = fmt.Sprintf("%s-%d", base, index)
	}
}

func copyFile(from, to string) error {
	raw, err := os.ReadFile(from)
	if err != nil {
		return err
	}
	return os.WriteFile(to, raw, 0o644)
}

func dirEmpty(dir string) (bool, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return false, err
	}
	return len(entries) == 0, nil
}

func hashBytes(raw []byte) string {
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func hashBytesOfFile(path string) string {
	raw, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return hashBytes(raw)
}

func stamp(now time.Time) string {
	if now.IsZero() {
		now = time.Now()
	}
	return now.UTC().Format(time.RFC3339)
}

// --- the managed block --------------------------------------------------------

func blockText() string {
	return strings.Join([]string{
		blockStart,
		"// Firefox reads a profile's userChrome.css only while this preference is true.",
		fmt.Sprintf("user_pref(%q, true);", Pref),
		blockEnd,
	}, "\n")
}

// splitBlock separates the managed block from the rest of user.js, so a pref the user
// set themselves is never mistaken for one this tool set.
func splitBlock(text string) (body string, block string) {
	start := strings.Index(text, blockStart)
	if start < 0 {
		return text, ""
	}
	rest := text[start:]
	end := strings.Index(rest, blockEnd)
	if end < 0 {
		return text, ""
	}
	block = rest[:end+len(blockEnd)]
	body = text[:start] + rest[end+len(blockEnd):]
	return body, block
}

func userJSState(text, block, body string) string {
	if text == "" {
		return "absent"
	}
	switch {
	case block != "" && strings.TrimSpace(body) != "":
		return "managed+user"
	case block != "":
		return "managed"
	default:
		return "user"
	}
}

func writeBlock(path string) error {
	text, err := readFileOr(path, "")
	if err != nil {
		return err
	}
	body, _ := splitBlock(text)
	body = strings.TrimRight(body, "\n")
	combined := blockText() + "\n"
	if body != "" {
		combined = body + "\n\n" + combined
	}
	return os.WriteFile(path, []byte(combined), 0o644)
}

// removeBlock drops the managed block. A user.js this tool created and that has
// nothing else in it goes away with the block, so a rollback leaves no file behind.
func removeBlock(path string, created bool, before *string) error {
	text, err := readFileOr(path, "")
	if err != nil {
		return err
	}
	body, block := splitBlock(text)
	if block == "" {
		return nil
	}
	if before != nil && strings.TrimSpace(body) == strings.TrimSpace(*before) && !created {
		return os.WriteFile(path, []byte(*before), 0o644)
	}
	body = strings.TrimRight(body, "\n")
	if body == "" {
		if created {
			return os.Remove(path)
		}
		return os.WriteFile(path, nil, 0o644)
	}
	return os.WriteFile(path, []byte(body+"\n"), 0o644)
}

// prefState is the effective value of the preference and which file gave it: user.js
// wins over prefs.js because Firefox applies it last, on every start.
func prefState(layout layout, block, body string) (enabled bool, source string, explicitFalse bool) {
	if block != "" {
		return true, "user.js (managed)", false
	}
	if value, ok := prefValue(body, Pref); ok {
		return value == "true", "user.js", value == "false"
	}
	prefs, err := readFileOr(filepath.Join(layout.profile, "prefs.js"), "")
	if err != nil {
		return false, "default", false
	}
	if value, ok := prefValue(prefs, Pref); ok {
		return value == "true", "prefs.js", false
	}
	return false, "default", false
}

// prefAssignment matches only a complete assignment to this preference, never a
// comment or a different preference whose string value happens to mention its name.
func prefAssignment(name string) *regexp.Regexp {
	return regexp.MustCompile(`(?m)^[\t ]*user_pref\([\t ]*"` + regexp.QuoteMeta(name) + `"[\t ]*,[\t ]*(true|false)[\t ]*\);[^\r\n]*(?:\r?\n|$)`)
}

// prefValue finds the last boolean assignment for a preference.
func prefValue(text, name string) (string, bool) {
	matches := prefAssignment(name).FindAllStringSubmatch(text, -1)
	if len(matches) == 0 {
		return "", false
	}
	return matches[len(matches)-1][1], true
}

func withoutPref(text, name string) string {
	return prefAssignment(name).ReplaceAllString(text, "")
}
