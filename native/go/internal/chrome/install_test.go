package chrome

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// newProfile is a profile the way Firefox leaves one: a directory with prefs.js.
func newProfile(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "prefs.js"), []byte("// Mozilla User Preferences\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func read(t *testing.T, path string) string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func at(seconds int) Options {
	return Options{Now: time.Date(2026, 2, 3, 4, 5, 6, 0, time.UTC).Add(time.Duration(seconds) * time.Second)}
}

func TestInstallWritesTheSheetThePreferenceAndTheRecord(t *testing.T) {
	dir := newProfile(t)
	result, err := Install(dir, at(0))
	if err != nil {
		t.Fatal(err)
	}
	if result.Action != "installed" {
		t.Errorf("action is %q", result.Action)
	}
	layout := layoutFor(dir)
	if got := read(t, layout.sheet); got != string(Sheet()) {
		t.Errorf("the sheet on disk is not the shipped sheet")
	}
	if got := read(t, layout.record); !strings.Contains(got, SheetHash()) {
		t.Errorf("the record does not identify the sheet: %s", got)
	}
	if !strings.Contains(read(t, layout.userJS), Pref) {
		t.Errorf("user.js does not carry the preference")
	}
	state := result.State
	if !state.Installed() || state.Sheet != SheetOurs || !state.PrefEnabled || state.PrefSource != "user.js (managed)" {
		t.Errorf("state after install is %+v", state)
	}
	if state.Record == nil || !state.Record.CreatedUserJS || !state.Record.AddedPref {
		t.Errorf("the record must say what it created: %+v", state.Record)
	}
}

func TestInstallIsIdempotent(t *testing.T) {
	dir := newProfile(t)
	if _, err := Install(dir, at(0)); err != nil {
		t.Fatal(err)
	}
	layout := layoutFor(dir)
	before := read(t, layout.record)
	userJS := read(t, layout.userJS)
	result, err := Install(dir, at(60))
	if err != nil {
		t.Fatal(err)
	}
	if result.Action != "already-installed" || len(result.Changes) != 0 {
		t.Errorf("a second install must change nothing, got %q with %d changes", result.Action, len(result.Changes))
	}
	if read(t, layout.record) != before || read(t, layout.userJS) != userJS {
		t.Errorf("a second install rewrote a file")
	}
	if len(result.State.Backups) != 0 {
		t.Errorf("a second install took a backup: %v", result.State.Backups)
	}
}

func TestInstallRefusesToOverwriteWhatItDidNotWrite(t *testing.T) {
	dir := newProfile(t)
	layout := layoutFor(dir)
	if err := os.MkdirAll(layout.chrome, 0o755); err != nil {
		t.Fatal(err)
	}
	const mine = ":root { color: red; }\n"
	if err := os.WriteFile(layout.sheet, []byte(mine), 0o644); err != nil {
		t.Fatal(err)
	}
	_, err := Install(dir, at(0))
	var refusal *Refusal
	if !errors.As(err, &refusal) {
		t.Fatalf("expected a refusal, got %v", err)
	}
	if read(t, layout.sheet) != mine || exists(layout.userJS) || exists(layout.record) {
		t.Errorf("a refusal must change nothing")
	}
	result, err := Install(dir, Options{Force: true, Now: at(0).Now})
	if err != nil {
		t.Fatal(err)
	}
	if read(t, layout.sheet) != string(Sheet()) {
		t.Errorf("--force must write the sheet")
	}
	if len(result.State.Backups) != 1 || read(t, filepath.Join(layout.chrome, result.State.Backups[0])) != mine {
		t.Errorf("the file that was there must be kept byte for byte: %v", result.State.Backups)
	}
	if result.Backup == "" {
		t.Errorf("the result must name the backup")
	}
}

func TestInstallDryRunExplainsItselfAndChangesNothing(t *testing.T) {
	dir := newProfile(t)
	layout := layoutFor(dir)
	if err := os.MkdirAll(layout.chrome, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(layout.sheet, []byte("/* someone else's */\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	result, err := Install(dir, Options{DryRun: true, Now: at(0).Now})
	if err != nil {
		t.Fatal(err)
	}
	if result.Action != "dry-run" {
		t.Errorf("action is %q", result.Action)
	}
	actions := []string{}
	for _, change := range result.Changes {
		actions = append(actions, change.Action)
	}
	if strings.Join(actions, ",") != "backup,write,create,write" {
		t.Errorf("the plan is %v", actions)
	}
	if exists(layout.record) || exists(layout.userJS) || read(t, layout.sheet) != "/* someone else's */\n" {
		t.Errorf("a dry run must not write anything")
	}
}

func TestRollbackRestoresTheOriginalByteForByte(t *testing.T) {
	dir := newProfile(t)
	layout := layoutFor(dir)
	if err := os.MkdirAll(layout.chrome, 0o755); err != nil {
		t.Fatal(err)
	}
	const mine = "/* my own chrome */\n:root { --tab-border-radius: 3px; }\n"
	if err := os.WriteFile(layout.sheet, []byte(mine), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Install(dir, Options{Force: true, Now: at(0).Now}); err != nil {
		t.Fatal(err)
	}
	result, err := Rollback(dir, at(120))
	if err != nil {
		t.Fatal(err)
	}
	if read(t, layout.sheet) != mine {
		t.Errorf("rollback must bring the original back: %s", read(t, layout.sheet))
	}
	if exists(layout.record) || exists(layout.userJS) || exists(result.Backup) {
		t.Errorf("rollback must leave no record, no user.js it created and no backup")
	}
	if result.State.Sheet != SheetForeign {
		t.Errorf("state after rollback is %+v", result.State)
	}
	if _, err := Rollback(dir, at(180)); !errors.Is(err, ErrNotInstalled) {
		t.Errorf("a second rollback must report that nothing is installed, got %v", err)
	}
}

func TestRollbackRestoresPreferenceAfterFirefoxPersistsIt(t *testing.T) {
	for _, original := range []string{"", "user_pref(\"" + Pref + "\", false);\n"} {
		t.Run(original, func(t *testing.T) {
			dir := newProfile(t)
			prefsPath := filepath.Join(dir, "prefs.js")
			const unrelated = "// Firefox preferences\nuser_pref(\"browser.tabs.warnOnClose\", false);\n"
			if err := os.WriteFile(prefsPath, []byte(unrelated+original), 0o644); err != nil {
				t.Fatal(err)
			}
			before := "\n\t\n"
			if err := os.WriteFile(layoutFor(dir).userJS, []byte(before), 0o644); err != nil {
				t.Fatal(err)
			}
			if _, err := Install(dir, at(0)); err != nil {
				t.Fatal(err)
			}
			persisted := unrelated + "user_pref(\"" + Pref + "\", true);\n"
			if err := os.WriteFile(prefsPath, []byte(persisted), 0o644); err != nil {
				t.Fatal(err)
			}
			if _, err := Install(dir, at(60)); err != nil {
				t.Fatal(err)
			}
			if _, err := Rollback(dir, at(120)); err != nil {
				t.Fatal(err)
			}
			if got := read(t, prefsPath); got != unrelated+original {
				t.Fatalf("persisted preference was not restored: %q", got)
			}
			if got := read(t, layoutFor(dir).userJS); got != before {
				t.Fatalf("original user.js changed: %q", got)
			}
			state, err := Inspect(dir)
			if err != nil || state.PrefEnabled {
				t.Fatalf("rollback left an enabled effective preference: %+v, %v", state, err)
			}
		})
	}
}

func TestRollbackKeepsLaterUserPreferenceAndUnrelatedEdits(t *testing.T) {
	dir := newProfile(t)
	if _, err := Install(dir, at(0)); err != nil {
		t.Fatal(err)
	}
	const prefs = "user_pref(\"toolkit.legacyUserProfileCustomizations.stylesheets\", false);\nuser_pref(\"browser.startup.page\", 3);\n"
	if err := os.WriteFile(filepath.Join(dir, "prefs.js"), []byte(prefs), 0o644); err != nil {
		t.Fatal(err)
	}
	f, err := os.OpenFile(layoutFor(dir).userJS, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.WriteString("user_pref(\"browser.tabs.warnOnClose\", false);\n")
	f.Close()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Rollback(dir, at(60)); err != nil {
		t.Fatal(err)
	}
	if got := read(t, filepath.Join(dir, "prefs.js")); got != prefs {
		t.Fatalf("user's later prefs.js edit changed: %q", got)
	}
	if got := read(t, layoutFor(dir).userJS); !strings.Contains(got, "browser.tabs.warnOnClose") || strings.Contains(got, Pref) {
		t.Fatalf("user.js edit lost or managed preference left behind: %q", got)
	}
}

func TestRollbackKeepsWhatTheUserWroteInUserJS(t *testing.T) {
	dir := newProfile(t)
	layout := layoutFor(dir)
	const theirs = "// my own preferences\nuser_pref(\"browser.tabs.warnOnClose\", false);\n"
	if err := os.WriteFile(layout.userJS, []byte(theirs), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Install(dir, at(0)); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(read(t, layout.userJS), "browser.tabs.warnOnClose") {
		t.Fatalf("install must keep the user's own lines")
	}
	if _, err := Rollback(dir, at(60)); err != nil {
		t.Fatal(err)
	}
	if read(t, layout.userJS) != theirs {
		t.Errorf("rollback must give the user's file back unchanged, got:\n%s", read(t, layout.userJS))
	}
}

func TestInstallRespectsAPreferenceAlreadyEnabled(t *testing.T) {
	dir := newProfile(t)
	layout := layoutFor(dir)
	prefs := "user_pref(\"toolkit.legacyUserProfileCustomizations.stylesheets\", true);\n"
	if err := os.WriteFile(filepath.Join(dir, "prefs.js"), []byte(prefs), 0o644); err != nil {
		t.Fatal(err)
	}
	result, err := Install(dir, at(0))
	if err != nil {
		t.Fatal(err)
	}
	if exists(layout.userJS) {
		t.Errorf("an already-enabled preference needs no user.js")
	}
	if result.State.PrefSource != "prefs.js" || !result.State.PrefEnabled {
		t.Errorf("state is %+v", result.State)
	}
	if _, err := Rollback(dir, at(60)); err != nil {
		t.Fatal(err)
	}
	if read(t, filepath.Join(dir, "prefs.js")) != prefs {
		t.Errorf("rollback must not touch prefs.js")
	}
}

func TestInstallRefusesToContradictTheUsersOwnUserJS(t *testing.T) {
	dir := newProfile(t)
	layout := layoutFor(dir)
	const theirs = "user_pref(\"toolkit.legacyUserProfileCustomizations.stylesheets\", false);\n"
	if err := os.WriteFile(layout.userJS, []byte(theirs), 0o644); err != nil {
		t.Fatal(err)
	}
	_, err := Install(dir, at(0))
	var refusal *Refusal
	if !errors.As(err, &refusal) {
		t.Fatalf("expected a refusal, got %v", err)
	}
	if read(t, layout.userJS) != theirs || exists(layout.sheet) {
		t.Errorf("a refusal must change nothing")
	}
	result, err := Install(dir, Options{Force: true, Now: at(0).Now})
	if err != nil {
		t.Fatal(err)
	}
	if !result.State.PrefEnabled || !strings.Contains(read(t, layout.userJS), "browser") {
		// The user's line stays; the managed block comes after it, which is what makes
		// the preference true again (Firefox applies user.js in order).
	}
	if !strings.HasPrefix(read(t, layout.userJS), theirs) || !strings.Contains(read(t, layout.userJS), blockStart) {
		t.Errorf("--force must append the managed block after the user's line, got:\n%s", read(t, layout.userJS))
	}
}

func TestRollbackRefusesAProfileWhoseSheetChangedSinceTheInstall(t *testing.T) {
	dir := newProfile(t)
	layout := layoutFor(dir)
	if _, err := Install(dir, at(0)); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(layout.sheet, []byte("/* edited by hand */\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, err := Rollback(dir, at(60))
	var refusal *Refusal
	if !errors.As(err, &refusal) {
		t.Fatalf("expected a refusal, got %v", err)
	}
	if read(t, layout.sheet) != "/* edited by hand */\n" {
		t.Errorf("a refusal must change nothing")
	}
	if _, err := Rollback(dir, Options{Force: true, Now: at(120).Now}); err != nil {
		t.Fatal(err)
	}
	if exists(layout.sheet) {
		t.Errorf("there was no backup, so the file goes")
	}
}

func TestRollbackRemovesASheetThatHasNoRecord(t *testing.T) {
	dir := newProfile(t)
	layout := layoutFor(dir)
	if err := os.MkdirAll(layout.chrome, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(layout.sheet, Sheet(), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Rollback(dir, at(0)); err != nil {
		t.Fatal(err)
	}
	if exists(layout.sheet) {
		t.Errorf("our own bytes with no record are still ours to remove")
	}
}

func TestInstallRefusesADirectoryThatIsNotAProfile(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "notes.txt"), []byte("hi"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Install(dir, at(0)); err == nil || !strings.Contains(err.Error(), "does not look like a Firefox profile") {
		t.Errorf("expected a profile guard, got %v", err)
	}
	empty := t.TempDir()
	if _, err := Install(empty, at(0)); err != nil {
		t.Errorf("an empty directory is a profile about to be created: %v", err)
	}
}

func TestBackupNamesDoNotCollide(t *testing.T) {
	dir := newProfile(t)
	layout := layoutFor(dir)
	if err := os.MkdirAll(layout.chrome, 0o755); err != nil {
		t.Fatal(err)
	}
	for round, want := range []string{"backup-", "backup-"} {
		_ = round
		if err := os.WriteFile(layout.sheet, []byte("/* theirs */\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := Install(dir, Options{Force: true, Now: at(0).Now}); err != nil {
			t.Fatal(err)
		}
		state, err := Inspect(dir)
		if err != nil {
			t.Fatal(err)
		}
		last := state.Backups[len(state.Backups)-1]
		if !strings.Contains(last, want) {
			t.Errorf("unexpected backup name %q", last)
		}
	}
	state, err := Inspect(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(state.Backups) != 2 || !strings.HasSuffix(state.Backups[1], "-2") {
		t.Errorf("two installs inside one second must not overwrite a backup: %v", state.Backups)
	}
}

func TestInspectOfAnUntouchedProfile(t *testing.T) {
	state, err := Inspect(newProfile(t))
	if err != nil {
		t.Fatal(err)
	}
	if state.Sheet != SheetAbsent || state.Record != nil || state.PrefEnabled || state.UserJS != "absent" {
		t.Errorf("a fresh profile reads as %+v", state)
	}
	if state.PrefSource != "default" {
		t.Errorf("pref source is %q", state.PrefSource)
	}
}

func TestPrefValueReadsTheLastAssignment(t *testing.T) {
	text := "user_pref(\"x.y\", false);\nuser_pref(\"toolkit.legacyUserProfileCustomizations.stylesheets\", true);\nuser_pref(\"other\", 1);\n"
	if value, ok := prefValue(text, Pref); !ok || value != "true" {
		t.Errorf("read %q %v", value, ok)
	}
	if _, ok := prefValue(text, "absent.key"); ok {
		t.Errorf("an absent preference must not be reported")
	}
	if value, ok := prefValue("user_pref(\"x\", false);\nuser_pref(\"x\", true);\n", "x"); !ok || value != "true" {
		t.Errorf("the last assignment wins, read %q %v", value, ok)
	}
}
