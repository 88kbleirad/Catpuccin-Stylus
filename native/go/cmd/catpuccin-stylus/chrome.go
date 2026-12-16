// The chrome side of the CLI: the browser's own interface, which needs a file in the
// profile rather than a message to the daemon (docs/native/decisions/0006-userchrome.md).
//
// `chrome profiles` is discovery, `chrome install` is the one write, `chrome status`
// is what is on disk now, and `chrome rollback` is the exact undo. Everything a
// command would change is planned before it is applied, so `--dry-run` and the real
// run print the same list.
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/chrome"
)

func runChrome(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		chromeUsage(stderr)
		return exitUsage
	}
	action := args[0]
	fs := flag.NewFlagSet("chrome "+action, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	profile := fs.String("profile", "", "profile directory to act on")
	name := fs.String("name", "", "profile name from profiles.ini")
	home := fs.String("home", "", "home directory whose profiles are discovered (default $HOME)")
	force := fs.Bool("force", false, "authorize overwriting a userChrome.css this tool did not write")
	dryRun := fs.Bool("dry-run", false, "print what would change, change nothing")
	asJSON := fs.Bool("json", false, "print machine-readable JSON")
	if err := fs.Parse(args[1:]); err != nil {
		fmt.Fprintf(stderr, "chrome %s: %v\n", action, err)
		return exitUsage
	}
	resolvedHome := *home
	if resolvedHome == "" {
		value, err := os.UserHomeDir()
		if err != nil {
			fmt.Fprintf(stderr, "%v\n", err)
			return exitError
		}
		resolvedHome = value
	}

	switch action {
	case "profiles":
		profiles, err := chrome.Discover(resolvedHome)
		if err != nil {
			return report(stderr, err)
		}
		if *asJSON {
			return writeJSON(stdout, stderr, profiles)
		}
		if len(profiles) == 0 {
			fmt.Fprintf(stdout, "no profiles.ini under %s\n", strings.Join(chrome.Roots(resolvedHome), ", "))
			return exitOK
		}
		for _, entry := range profiles {
			marker := " "
			if entry.Default {
				marker = "*"
			}
			state := "missing"
			if entry.Exists {
				state = "on disk"
			}
			fmt.Fprintf(stdout, "  %s %-16s %s (%s)\n", marker, entry.Name, entry.Dir, state)
		}
		return exitOK
	case "status", "install", "rollback":
		selected, err := chrome.Resolve(resolvedHome, *profile, *name)
		if err != nil {
			return report(stderr, err)
		}
		options := chrome.Options{DryRun: *dryRun, Force: *force}
		switch action {
		case "status":
			state, err := chrome.Inspect(selected.Dir)
			if err != nil {
				return report(stderr, err)
			}
			if *asJSON {
				return writeJSON(stdout, stderr, state)
			}
			printState(stdout, selected, state)
			return exitOK
		case "install":
			result, err := chrome.Install(selected.Dir, options)
			if err != nil {
				return reportRefusal(stderr, err)
			}
			if *asJSON {
				return writeJSON(stdout, stderr, result)
			}
			printResult(stdout, "install", selected, result)
			return exitOK
		default:
			result, err := chrome.Rollback(selected.Dir, options)
			if err != nil {
				return reportRefusal(stderr, err)
			}
			if *asJSON {
				return writeJSON(stdout, stderr, result)
			}
			printResult(stdout, "rollback", selected, result)
			return exitOK
		}
	case "print":
		if _, err := stdout.Write(chrome.Sheet()); err != nil {
			return exitError
		}
		return exitOK
	case "help", "--help", "-h":
		chromeUsage(stdout)
		return exitOK
	default:
		fmt.Fprintf(stderr, "unknown chrome command %q\n\n", action)
		chromeUsage(stderr)
		return exitUsage
	}
}

func chromeUsage(w io.Writer) {
	fmt.Fprint(w, `catpuccin-stylus chrome — the browser's own interface (square corners, Maple Mono)

  catpuccin-stylus chrome profiles           list the profiles profiles.ini knows
  catpuccin-stylus chrome status             what is installed right now
  catpuccin-stylus chrome install            write userChrome.css and enable the preference
  catpuccin-stylus chrome rollback           put back what was there before the install
  catpuccin-stylus chrome print              print the sheet itself

Flags: --profile DIR, --name NAME, --home DIR, --dry-run, --force, --json

Firefox reads userChrome.css while
toolkit.legacyUserProfileCustomizations.stylesheets is true, and it reads the file at
start-up: an install (or a rollback) needs one restart. Colours are not in this file —
they come from the Theme API, so switching flavour still needs no restart.
`)
}

func writeJSON(stdout, stderr io.Writer, value any) int {
	raw, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return report(stderr, err)
	}
	fmt.Fprintf(stdout, "%s\n", raw)
	return exitOK
}

func reportRefusal(stderr io.Writer, err error) int {
	var refusal *chrome.Refusal
	if errors.As(err, &refusal) {
		fmt.Fprintf(stderr, "refused: %v\n", refusal)
		fmt.Fprintf(stderr, "nothing was changed; --dry-run shows the plan\n")
		return exitError
	}
	return report(stderr, err)
}

func profileLine(w io.Writer, profile chrome.Profile) {
	marker := ""
	if profile.Default {
		marker = " (default)"
	}
	fmt.Fprintf(w, "profile  %s%s\n", profile.Dir, marker)
}

func printState(w io.Writer, profile chrome.Profile, state chrome.State) {
	profileLine(w, profile)
	fmt.Fprintf(w, "sheet    %s  %s\n", state.Sheet, state.SheetPath)
	switch {
	case state.Record != nil:
		fmt.Fprintf(w, "record   installed %s, sheet %s\n", state.Record.InstalledAt, short(state.Record.Sheet))
	default:
		fmt.Fprintf(w, "record   none\n")
	}
	enabled := "off"
	if state.PrefEnabled {
		enabled = "on"
	}
	fmt.Fprintf(w, "pref     %s = %s (%s)\n", chrome.Pref, enabled, state.PrefSource)
	if len(state.Backups) == 0 {
		fmt.Fprintf(w, "backups  none\n")
	} else {
		fmt.Fprintf(w, "backups  %s\n", strings.Join(state.Backups, ", "))
	}
}

func printResult(w io.Writer, action string, profile chrome.Profile, result chrome.Result) {
	profileLine(w, profile)
	fmt.Fprintf(w, "action   %s\n", result.Action)
	if result.Backup != "" {
		fmt.Fprintf(w, "backup   %s\n", result.Backup)
	}
	for _, change := range result.Changes {
		note := ""
		if change.Note != "" {
			note = "  (" + change.Note + ")"
		}
		fmt.Fprintf(w, "  %-8s %s%s\n", change.Action, change.Path, note)
	}
	if result.Action == "already-installed" {
		fmt.Fprintf(w, "nothing to do: the profile already carries this sheet and preference\n")
		return
	}
	if result.Action == "dry-run" {
		fmt.Fprintf(w, "dry run: nothing was changed\n")
		return
	}
	switch action {
	case "install":
		fmt.Fprintf(w, "\nFirefox reads this file at start-up: restart it once to see square chrome\n")
		fmt.Fprintf(w, "and the Maple stack. Colours keep coming from the Theme API, so a flavour\n")
		fmt.Fprintf(w, "switch still needs no restart.\n")
	case "rollback":
		fmt.Fprintf(w, "\nRestart Firefox: it keeps the sheet it started with.\n")
	}
}

func short(hash string) string {
	if len(hash) <= 12 {
		return hash
	}
	return hash[:12]
}
