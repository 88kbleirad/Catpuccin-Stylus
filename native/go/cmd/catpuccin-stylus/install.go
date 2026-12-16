// The installation side of the CLI: the one pair of commands that puts the application
// on a machine, and the one that takes it off again (docs/native/implementation-plan.md
// §4, decision 0007).
//
// Everything a command prints comes from the plan the install package built, so a
// `--dry-run` and the real run describe themselves identically; the difference is that a
// dry run has asked nothing of the filesystem, of systemd or of a Firefox profile.
package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/install"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/systemd"
)

type installFlags struct {
	common     *commonFlags
	home       string
	source     string
	profile    string
	name       string
	dryRun     bool
	force      bool
	purge      bool
	systemdOn  bool
	systemdSet bool
}

func newInstallFlags(fs *flag.FlagSet) *installFlags {
	flags := &installFlags{common: newCommonFlags(fs)}
	fs.StringVar(&flags.home, "home", "", "sandbox: treat this directory as $HOME and keep every XDG base inside it")
	fs.StringVar(&flags.source, "source", "", "directory holding the shipped artifacts (a checkout root, or the directory the units and tables sit in)")
	fs.StringVar(&flags.profile, "profile", "", "Firefox profile directory for the browser's own interface")
	fs.StringVar(&flags.name, "name", "", "Firefox profile name from profiles.ini")
	fs.BoolVar(&flags.dryRun, "dry-run", false, "print every step and change nothing")
	fs.BoolVar(&flags.force, "force", false, "authorize replacing files this installation did not write (they are kept and restored)")
	fs.BoolVar(&flags.purge, "purge", false, "uninstall only: also delete state.json and config.json, which are yours")
	fs.BoolVar(&flags.systemdOn, "systemd", true, "ask the user manager to reload and enable the socket unit (off with --home unless forced)")
	return flags
}

// parse reads the flags and finishes the resolution they imply: `--home` re-points the
// environment at a sandbox, and a sandbox never touches the machine's own user manager
// unless the caller said so in as many words.
func (f *installFlags) parse(fs *flag.FlagSet, args []string, stderr io.Writer) bool {
	if err := fs.Parse(args); err != nil {
		return false
	}
	fs.Visit(func(flag *flag.Flag) {
		if flag.Name == "systemd" {
			f.systemdSet = true
		}
	})
	if f.home != "" {
		if err := sandbox(f.home); err != nil {
			fmt.Fprintf(stderr, "%v\n", err)
			return false
		}
	}
	return true
}

// activate is what the user manager is asked for: on by default, off in a sandbox, and
// whatever the caller explicitly asked for either way.
func (f *installFlags) activate() bool {
	if f.home != "" && !f.systemdSet {
		return false
	}
	return f.systemdOn
}

// options builds the install options the package acts on.
func (f *installFlags) options(stderr io.Writer) (install.Options, *install.Source, bool) {
	layout, err := install.ResolveLayout()
	if err != nil {
		fmt.Fprintf(stderr, "%v\n", err)
		return install.Options{}, nil, false
	}
	source, err := install.ResolveSource(f.source)
	if err != nil {
		fmt.Fprintf(stderr, "%v\n", err)
		return install.Options{}, nil, false
	}
	return install.Options{
		Layout:      layout,
		Source:      source,
		Profile:     f.profile,
		ProfileName: f.name,
		DryRun:      f.dryRun,
		Force:       f.force,
		Purge:       f.purge,
		Activate:    f.activate(),
		Manager:     systemd.New(),
	}, &source, true
}

func runInstall(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("install", flag.ContinueOnError)
	fs.SetOutput(stderr)
	flags := newInstallFlags(fs)
	if !flags.parse(fs, args, stderr) {
		return exitUsage
	}
	options, _, ok := flags.options(stderr)
	if !ok {
		return exitError
	}
	result, err := install.Install(options)
	switch {
	case err != nil:
		return reportInstallError(stderr, err)
	case flags.common.asJSON:
		return writeJSON(stdout, stderr, result)
	}
	printInstallResult(stdout, result, options.Layout.ManifestPath)
	return exitOK
}

func runUninstall(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("uninstall", flag.ContinueOnError)
	fs.SetOutput(stderr)
	flags := newInstallFlags(fs)
	if !flags.parse(fs, args, stderr) {
		return exitUsage
	}
	options, _, ok := flags.options(stderr)
	if !ok {
		return exitError
	}
	result, err := install.Uninstall(options)
	switch {
	case err != nil:
		return reportInstallError(stderr, err)
	case flags.common.asJSON:
		return writeJSON(stdout, stderr, result)
	}
	printUninstallResult(stdout, result, options)
	return exitOK
}

// reportInstallError turns a refusal list into what the user has to decide, and anything
// else into the error itself.
func reportInstallError(stderr io.Writer, err error) int {
	var conflicts install.Conflicts
	if errors.As(err, &conflicts) {
		fmt.Fprintf(stderr, "refused: %d file(s) are in the way and were not written by this installation:\n", len(conflicts))
		for _, problem := range conflicts {
			fmt.Fprintf(stderr, "  %s: %s\n", problem.Path, problem.Reason)
		}
		fmt.Fprintf(stderr, "nothing was changed; pass --force to replace them (each replaced file is kept as a backup and restored by uninstall)\n")
		return exitError
	}
	var problem *install.Problem
	if errors.As(err, &problem) {
		fmt.Fprintf(stderr, "refused: %v\nnothing was changed\n", problem)
		return exitError
	}
	fmt.Fprintf(stderr, "%v\n", err)
	return exitError
}

func printInstallResult(stdout io.Writer, result install.Result, record string) {
	printChanges(stdout, result.Changes)
	manifest := result.Manifest
	if manifest == nil {
		return
	}
	switch result.Action {
	case "already-installed":
		fmt.Fprintf(stdout, "\nnothing to do: every file is already the one this installation writes\n")
	default:
		fmt.Fprintf(stdout, "\ninstalled catpuccin-stylus %s\n", manifest.AppVersion)
	}
	fmt.Fprintf(stdout, "  binary   %s\n", manifest.Binary)
	fmt.Fprintf(stdout, "  data     %s\n", manifest.DataDir)
	fmt.Fprintf(stdout, "  state    %s\n", manifest.StateDir)
	fmt.Fprintf(stdout, "  socket   %s\n", manifest.Socket)
	fmt.Fprintf(stdout, "  record   %s\n", record)
	switch {
	case manifest.Systemd.Enabled:
		fmt.Fprintf(stdout, "  systemd  %s enabled and active\n", systemd.SocketUnit)
	case result.Action == "already-installed":
		fmt.Fprintf(stdout, "  systemd  not activated by this installation\n")
	}
	if manifest.Chrome != nil {
		fmt.Fprintf(stdout, "  profile  %s\n", manifest.Chrome.Profile)
	}
	for _, note := range manifest.Notes {
		fmt.Fprintf(stdout, "\n%s\n", note)
	}
}

func printUninstallResult(stdout io.Writer, result install.Result, options install.Options) {
	if result.Action == "nothing-to-uninstall" {
		fmt.Fprintf(stdout, "nothing to uninstall: %s does not exist\n", options.Layout.ManifestPath)
		return
	}
	printChanges(stdout, result.Changes)
	fmt.Fprintf(stdout, "\nremoved what %s recorded\n", options.Layout.ManifestPath)
	if !options.Purge {
		fmt.Fprintf(stdout, "your state and policy files were kept; --purge deletes them too\n")
	}
}

func printChanges(stdout io.Writer, changes []install.Change) {
	for _, change := range changes {
		note := ""
		if change.Note != "" {
			note = "  (" + change.Note + ")"
		}
		fmt.Fprintf(stdout, "  %-8s %s%s\n", change.Action, change.Path, note)
	}
}

// sandbox re-points every path this process resolves at one directory. It exists because
// `--home` has to mean "nothing outside this directory": an installation that resolved
// the unit directory from the operator's environment would write unit files into the
// machine's own ~/.config/systemd/user while claiming to be a sandboxed run.
func sandbox(dir string) error {
	absolute, err := filepath.Abs(dir)
	if err != nil {
		return err
	}
	runtime := filepath.Join(absolute, "run")
	if err := os.MkdirAll(runtime, 0o700); err != nil {
		return err
	}
	for name, value := range map[string]string{
		"HOME":            absolute,
		"XDG_CONFIG_HOME": filepath.Join(absolute, ".config"),
		"XDG_STATE_HOME":  filepath.Join(absolute, ".local", "state"),
		"XDG_DATA_HOME":   filepath.Join(absolute, ".local", "share"),
		"XDG_BIN_HOME":    filepath.Join(absolute, ".local", "bin"),
		"XDG_RUNTIME_DIR": runtime,
	} {
		if err := os.Setenv(name, value); err != nil {
			return err
		}
	}
	return nil
}
