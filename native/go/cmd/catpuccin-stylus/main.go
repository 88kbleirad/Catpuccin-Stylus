// Command catpuccin-stylus is the native side of the collection: the daemon (the state
// authority), the terminal client, and the diagnostics that make a machine checkable.
//
// One binary, three roles, because they share the protocol and the vocabulary:
//
//	catpuccin-stylus daemon [--systemd] [--exit-idle 30s]
//	catpuccin-stylus                 # pick a flavour interactively
//	catpuccin-stylus set <flavour>   # one command, one revision
//	catpuccin-stylus status|get|paths|flavors|doctor|follow
//	catpuccin-stylus exclude|include <domain>
//
// It never executes a command, never opens a network socket and never reads a page:
// docs/native/security.md §5 is a description of this file's boundaries as much as of
// the daemon's.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/client"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/config"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/daemon"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/host"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/logging"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/protocol"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/state"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/version"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/vocabulary"
)

const (
	exitOK    = 0
	exitError = 1
	exitUsage = 2
)

func main() {
	// Firefox names the executable in the native messaging manifest, so the name is the
	// only signal that this is a host start rather than a terminal command: the same
	// binary serves both, and one of the two has strict rules about its stdout.
	if filepath.Base(os.Args[0]) == "catpuccin-stylus-host" {
		os.Exit(runHost(os.Args[1:], os.Stdout, os.Stderr))
	}
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		return interactive(stdout, stderr)
	}
	switch args[0] {
	case "daemon":
		return runDaemon(args[1:], stdout, stderr)
	case "host":
		return runHost(args[1:], stdout, stderr)
	case "set", "theme":
		return runSet(args[1:], stdout, stderr)
	case "get", "status":
		return runStatus(args[0], args[1:], stdout, stderr)
	case "exclude", "include":
		return runExclusion(args[0], args[1:], stdout, stderr)
	case "follow":
		return runFollow(args[1:], stdout, stderr)
	case "chrome":
		return runChrome(args[1:], stdout, stderr)
	case "install":
		return runInstall(args[1:], stdout, stderr)
	case "uninstall":
		return runUninstall(args[1:], stdout, stderr)
	case "paths":
		return runPaths(args[1:], stdout)
	case "flavors", "list":
		return runFlavors(args[1:], stdout, stderr)
	case "doctor":
		return runDoctor(args[1:], stdout, stderr)
	case "version", "--version", "-v":
		fmt.Fprintf(stdout, "catpuccin-stylus %s (protocol %d)\n", version.Version, protocol.Version)
		return exitOK
	case "help", "--help", "-h":
		usage(stdout)
		return exitOK
	default:
		fmt.Fprintf(stderr, "unknown command %q\n\n", args[0])
		usage(stderr)
		return exitUsage
	}
}

func usage(w io.Writer) {
	fmt.Fprint(w, `catpuccin-stylus — Catppuccin for Firefox, from the terminal

  catpuccin-stylus                      pick a flavour interactively
  catpuccin-stylus set <flavour>        switch flavour (--accent, --square, --typography)
  catpuccin-stylus get                  print the current selection
  catpuccin-stylus status               print the daemon's own report
  catpuccin-stylus exclude <domain>     stop theming a domain (and its subdomains)
  catpuccin-stylus include <domain>     theme it again
  catpuccin-stylus follow               print every state change as it happens
  catpuccin-stylus flavors              list the flavours and accents
  catpuccin-stylus paths                print the resolved XDG locations
  catpuccin-stylus doctor               check this machine's installation
  catpuccin-stylus install              install the native side for this user (--dry-run, --home)
  catpuccin-stylus uninstall            remove what it installed (--purge for state too)
  catpuccin-stylus chrome install       the browser's own interface (chrome help)
  catpuccin-stylus daemon               run the state authority (usually by systemd)
  catpuccin-stylus host                 the native messaging host Firefox starts

Common flags: --socket, --state, --config, --data, --json, --verbose

The daemon is started by its socket unit, or by hand for a terminal:
  systemctl --user enable --now catpuccin-stylus.socket
  catpuccin-stylus daemon            # foreground, Ctrl-C to stop
`)
}

// --- shared plumbing ---------------------------------------------------------

type commonFlags struct {
	socket  string
	state   string
	config  string
	data    string
	asJSON  bool
	verbose bool
}

func newCommonFlags(fs *flag.FlagSet) *commonFlags {
	flags := &commonFlags{}
	fs.StringVar(&flags.socket, "socket", "", "control socket (default $XDG_RUNTIME_DIR/catpuccin-stylus/control.sock)")
	fs.StringVar(&flags.state, "state", "", "state file (default $XDG_STATE_HOME/catpuccin-stylus/state.json)")
	fs.StringVar(&flags.config, "config", "", "policy file (default $XDG_CONFIG_HOME/catpuccin-stylus/config.json)")
	fs.StringVar(&flags.data, "data", "", "compiled data directory (default $XDG_DATA_HOME/catpuccin-stylus)")
	fs.BoolVar(&flags.asJSON, "json", false, "print machine-readable JSON")
	fs.BoolVar(&flags.verbose, "verbose", false, "log every protocol detail")
	return flags
}

func (f *commonFlags) paths() state.Paths {
	paths, _ := state.ResolvePaths(state.Overrides{Config: f.config, State: f.state, Data: f.data, Socket: f.socket})
	return paths
}

func (f *commonFlags) logger(stderr io.Writer) *slog.Logger {
	level := slog.LevelWarn
	if f.verbose {
		level = slog.LevelDebug
	}
	logger, err := logging.Setup(stderr, level, "logfmt")
	if err != nil {
		logger = slog.New(slog.NewTextHandler(stderr, nil))
	}
	return logger
}

// connect opens one connection for a single request.
func (f *commonFlags) connect(ctx context.Context, stderr io.Writer) (*client.Client, func(), int) {
	paths := f.paths()
	connection, err := client.Dial(ctx, client.Options{Socket: paths.Socket, Source: protocol.SourceCLI, Logger: f.logger(stderr)})
	if err != nil {
		fmt.Fprintf(stderr, "%v\n", err)
		if !f.verbose {
			fmt.Fprintf(stderr, "start the daemon (systemctl --user start catpuccin-stylus.socket) or run `catpuccin-stylus daemon`\n")
		}
		return nil, nil, exitError
	}
	return connection, func() { connection.Close() }, exitOK
}

// --- commands ----------------------------------------------------------------

func runPaths(args []string, stdout io.Writer) int {
	fs := flag.NewFlagSet("paths", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	flags := newCommonFlags(fs)
	if err := fs.Parse(args); err != nil {
		fmt.Fprintf(stdout, "usage: catpuccin-stylus paths [--socket …]\n")
		return exitUsage
	}
	for _, entry := range flags.paths().List() {
		fmt.Fprintf(stdout, "%-8s %s\n", entry[0], entry[1])
	}
	return exitOK
}

func runDaemon(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("daemon", flag.ContinueOnError)
	fs.SetOutput(stderr)
	flags := newCommonFlags(fs)
	flavorsPath := fs.String("flavors", "", "generated flavors.json (default <data>/flavors.json)")
	systemdMode := fs.Bool("systemd", false, "require a socket inherited from systemd (fail instead of binding one)")
	idle := fs.Duration("exit-idle", 0, "exit after this long with no client (0 keeps running)")
	logLevel := fs.String("log-level", "", "debug, info, warn or error (default from config.json)")
	logFormat := fs.String("log-format", "logfmt", "logfmt (journald) or json")
	if err := fs.Parse(args); err != nil {
		return exitUsage
	}
	paths := flags.paths()

	policy, loaded, err := config.Load(paths.Config)
	if err != nil {
		fmt.Fprintf(stderr, "%v\n", err)
		return exitError
	}
	if *logLevel != "" {
		policy.LogLevel = *logLevel
		if err := policy.Validate(); err != nil {
			fmt.Fprintf(stderr, "%v\n", err)
			return exitError
		}
	}
	level, err := logging.ParseLevel(policy.LogLevel)
	if err != nil {
		fmt.Fprintf(stderr, "%v\n", err)
		return exitError
	}
	logger, err := logging.Setup(stderr, level, *logFormat)
	if err != nil {
		fmt.Fprintf(stderr, "%v\n", err)
		return exitError
	}

	resolvedFlavors, err := resolveVocabulary(*flavorsPath, paths)
	if err != nil {
		logger.Error("cannot start without the generated vocabulary", "error", err)
		return exitError
	}
	vocab, err := vocabulary.Load(resolvedFlavors)
	if err != nil {
		logger.Error("cannot read the generated vocabulary", "error", err)
		return exitError
	}
	idleExit := *idle
	if idleExit == 0 {
		idleExit = policy.IdleExit()
	}

	instance, err := daemon.New(daemon.Options{
		Paths:             paths,
		Vocabulary:        vocab,
		Config:            policy,
		ConfigLoaded:      loaded,
		Logger:            logger,
		IdleExit:          idleExit,
		RequireActivation: *systemdMode,
	})
	if err != nil {
		logger.Error("cannot start", "error", err)
		return exitError
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	// SIGHUP re-reads the policy without dropping subscribers: a theme change in flight
	// must not be interrupted by a configuration edit.
	reload := make(chan os.Signal, 1)
	signal.Notify(reload, syscall.SIGHUP)
	defer signal.Stop(reload)
	go func() {
		for range reload {
			next, nextLoaded, err := config.Load(paths.Config)
			if err != nil {
				logger.Error("policy reload refused; keeping the previous policy", "error", err)
				continue
			}
			if err := instance.Reload(next, nextLoaded); err != nil {
				logger.Error("policy reload refused; keeping the previous policy", "error", err)
			}
		}
	}()

	logger.Info("starting", "version", version.Version, "protocol", protocol.Version, "state", paths.State, "config", paths.Config, "configLoaded", loaded, "vocabulary", vocab.Source())
	if err := instance.Run(ctx); err != nil {
		logger.Error("stopped with an error", "error", err)
		return exitError
	}
	return exitOK
}

// parsePositionals parses flags wherever they appear. The standard library stops at the
// first positional argument, so `set frappe --accent green` would otherwise drop the
// flags without a word; the first positional is returned and the rest parsed again.
func parsePositionals(fs *flag.FlagSet, args []string) ([]string, error) {
	if err := fs.Parse(args); err != nil {
		return nil, err
	}
	rest := fs.Args()
	if len(rest) == 0 {
		return nil, nil
	}
	if err := fs.Parse(rest[1:]); err != nil {
		return nil, err
	}
	return append([]string{rest[0]}, fs.Args()...), nil
}

// runHost is the native messaging host. Firefox starts this process, writes frames on
// its stdin and reads frames from its stdout, so stdout carries frames and nothing else
// and every diagnostic goes to stderr.
func runHost(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("host", flag.ContinueOnError)
	fs.SetOutput(stderr)
	flags := newCommonFlags(fs)
	allowDebug := fs.Bool("allow-debug", false, "enable the test-only debug bridge (same as CATPPUCCIN_STYLUS_DEBUG=1)")
	debugSocket := fs.String("debug-socket", "", "socket for the test-only debug bridge (same as CATPPUCCIN_STYLUS_HOST_SOCKET)")
	if err := fs.Parse(args); err != nil {
		return exitUsage
	}
	paths := flags.paths()

	debug := *allowDebug || os.Getenv("CATPPUCCIN_STYLUS_DEBUG") == "1"
	socket := *debugSocket
	if socket == "" {
		socket = os.Getenv("CATPPUCCIN_STYLUS_HOST_SOCKET")
	}
	if socket == "" {
		socket = filepath.Join(paths.RuntimeDir, "bridge.sock")
	}
	level := slog.LevelWarn
	if flags.verbose {
		level = slog.LevelDebug
	}
	logger, err := logging.Setup(stderr, level, "logfmt")
	if err != nil {
		logger = slog.New(slog.NewTextHandler(stderr, nil))
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	logger.Info("host starting", "daemon", paths.Socket, "data", paths.Data, "debug", debug, "profile", os.Getenv("CATPPUCCIN_STYLUS_HOST_PROFILE"))
	if err := host.Run(ctx, host.Options{
		DaemonSocket: paths.Socket,
		DataDir:      paths.Data,
		Logger:       logger,
		Debug:        debug,
		DebugSocket:  socket,
		Profile:      os.Getenv("CATPPUCCIN_STYLUS_HOST_PROFILE"),
		In:           os.Stdin,
		Out:          stdout,
	}); err != nil {
		logger.Error("host stopped with an error", "error", err)
		return exitError
	}
	return exitOK
}

// resolveVocabulary finds the generated tables: an explicit flag, then the environment,
// then the installed data directory. A checkout passes --flavors.
func resolveVocabulary(explicit string, paths state.Paths) (string, error) {
	candidates := []string{explicit, os.Getenv("CATPPUCCIN_STYLUS_FLAVORS"), joinPath(paths.Data, "flavors.json")}
	for _, candidate := range candidates {
		if candidate == "" {
			continue
		}
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate, nil
		}
	}
	return "", fmt.Errorf("no flavors.json found; pass --flavors, set CATPPUCCIN_STYLUS_FLAVORS, or install the compiled data into %s", paths.Data)
}

func joinPath(dir, name string) string {
	if dir == "" {
		return name
	}
	return strings.TrimSuffix(dir, "/") + "/" + name
}

func runSet(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("set", flag.ContinueOnError)
	fs.SetOutput(stderr)
	flags := newCommonFlags(fs)
	accent := fs.String("accent", "", "accent colour (see `catpuccin-stylus flavors`)")
	square := fs.Bool("square", true, "square UI (use --square=false to keep the site's radii)")
	typography := fs.Bool("typography", true, "Maple Mono NF CN for code and form text (use --typography=false to opt out)")
	positionals, err := parsePositionals(fs, args)
	if err != nil {
		return exitUsage
	}
	flavor := ""
	if len(positionals) > 0 {
		flavor = positionals[0]
	}
	if len(positionals) > 1 {
		fmt.Fprintf(stderr, "too many arguments: %v\n", positionals[1:])
		return exitUsage
	}

	given := map[string]bool{}
	fs.Visit(func(f *flag.Flag) { given[f.Name] = true })

	params := protocol.SetThemeParams{}
	if flavor != "" {
		params.Flavor = &flavor
	}
	if *accent != "" {
		params.Accent = accent
	}
	if given["square"] {
		params.SquareUI = square
	}
	if given["typography"] {
		params.Typography = typography
	}
	if params.Flavor == nil && params.Accent == nil && params.SquareUI == nil && params.Typography == nil {
		fmt.Fprintln(stderr, "nothing to change: give a flavour, or --accent, or --square/--typography")
		return exitUsage
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	connection, done, code := flags.connect(ctx, stderr)
	if connection == nil {
		return code
	}
	defer done()

	view, err := connection.SetTheme(ctx, params)
	if err != nil {
		return report(stderr, err)
	}
	if flags.asJSON {
		return printJSON(stdout, view)
	}
	describe(stdout, *view)
	return exitOK
}

func runStatus(command string, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet(command, flag.ContinueOnError)
	fs.SetOutput(stderr)
	flags := newCommonFlags(fs)
	if err := fs.Parse(args); err != nil {
		return exitUsage
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	connection, done, code := flags.connect(ctx, stderr)
	if connection == nil {
		return code
	}
	defer done()

	if command == "status" {
		status, err := connection.Status(ctx)
		if err != nil {
			return report(stderr, err)
		}
		if flags.asJSON {
			return printJSON(stdout, status)
		}
		fmt.Fprintf(stdout, "daemon    %s %s (protocol %d)\n", status.Daemon, status.Version, status.Protocol)
		fmt.Fprintf(stdout, "socket    %s (activated by systemd: %t)\n", status.Socket, status.SocketActivated)
		fmt.Fprintf(stdout, "state     %s (config %s, loaded: %t)\n", status.StateFile, status.ConfigFile, status.ConfigLoaded)
		fmt.Fprintf(stdout, "revision  %d (generation %s)\n", status.Revision, status.Generation)
		fmt.Fprintf(stdout, "clients   %d of %d, %d subscribed, up %s\n", status.Clients, status.MaxClients, status.Subscribers, (time.Duration(status.UptimeMs) * time.Millisecond).Truncate(time.Second))
		fmt.Fprintf(stdout, "flavours  %s\n", strings.Join(status.Flavors, ", "))
		fmt.Fprintf(stdout, "accents   %d selectable\n", len(status.Accents))
		return exitOK
	}

	view, err := connection.State(ctx)
	if err != nil {
		return report(stderr, err)
	}
	if flags.asJSON {
		return printJSON(stdout, view)
	}
	describe(stdout, *view)
	return exitOK
}

func runExclusion(command string, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet(command, flag.ContinueOnError)
	fs.SetOutput(stderr)
	flags := newCommonFlags(fs)
	positionals, err := parsePositionals(fs, args)
	if err != nil {
		return exitUsage
	}
	domain := ""
	if len(positionals) > 0 {
		domain = positionals[0]
	}
	if domain == "" {
		fmt.Fprintf(stderr, "usage: catpuccin-stylus %s <domain>\n", command)
		return exitUsage
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	connection, done, code := flags.connect(ctx, stderr)
	if connection == nil {
		return code
	}
	defer done()

	result, err := connection.SetExclusion(ctx, domain, command == "exclude")
	if err != nil {
		return report(stderr, err)
	}
	if flags.asJSON {
		return printJSON(stdout, result)
	}
	fmt.Fprintf(stdout, "exclusions: %s (revision %d)\n", joinOr(result.Exclusions, "none"), result.Revision)
	return exitOK
}

func runFollow(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("follow", flag.ContinueOnError)
	fs.SetOutput(stderr)
	flags := newCommonFlags(fs)
	if err := fs.Parse(args); err != nil {
		return exitUsage
	}
	paths := flags.paths()
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	watcher := client.NewWatcher(client.WatchOptions{
		Socket:  paths.Socket,
		Source:  protocol.SourceCLI,
		Role:    protocol.SourceCLI,
		Logger:  flags.logger(stderr),
		Profile: fmt.Sprintf("pid-%d", os.Getpid()),
	})
	fmt.Fprintf(stdout, "following %s (Ctrl-C to stop)\n", paths.Socket)
	err := watcher.Watch(ctx, func(view protocol.StateView, resynced bool, source string) {
		if flags.asJSON {
			_ = printJSON(stdout, view)
			return
		}
		marker := "change"
		if resynced {
			marker = "state"
		}
		if source == "" {
			source = "unknown"
		}
		fmt.Fprintf(stdout, "revision %d %s: %s/%s squareUI=%t typography=%t exclusions=%d (by %s)\n",
			view.Revision, marker, view.State.Theme.Flavor, view.State.Theme.Accent,
			view.State.UI.SquareUI, view.State.UI.Typography, len(view.State.Exclusions), source)
	})
	if err != nil && !errors.Is(err, context.Canceled) {
		return report(stderr, err)
	}
	return exitOK
}

func runFlavors(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("flavors", flag.ContinueOnError)
	fs.SetOutput(stderr)
	flags := newCommonFlags(fs)
	flavorsPath := fs.String("flavors", "", "generated flavors.json (default <data>/flavors.json)")
	if err := fs.Parse(args); err != nil {
		return exitUsage
	}
	paths := flags.paths()
	resolved, err := resolveVocabulary(*flavorsPath, paths)
	if err != nil {
		fmt.Fprintf(stderr, "%v\n", err)
		return exitError
	}
	vocab, err := vocabulary.Load(resolved)
	if err != nil {
		fmt.Fprintf(stderr, "%v\n", err)
		return exitError
	}
	if flags.asJSON {
		return printJSON(stdout, map[string]any{"flavors": vocab.Flavors(), "accents": vocab.Accents()})
	}
	fmt.Fprintf(stdout, "flavours (%s)\n", vocab.Source())
	for _, flavor := range vocab.Flavors() {
		fmt.Fprintf(stdout, "  %s\n", flavor)
	}
	fmt.Fprintf(stdout, "accents\n  %s\n", strings.Join(vocab.Accents(), " "))
	return exitOK
}

// describe prints a state the way a terminal reads it: one line for the selection, one
// for the sites that are left alone.
func describe(stdout io.Writer, view protocol.StateView) {
	if view.State == nil {
		fmt.Fprintln(stdout, "the daemon returned no state")
		return
	}
	fmt.Fprintf(stdout, "flavour: %s (accent %s) squareUI=%t typography=%t\n",
		view.State.Theme.Flavor, view.State.Theme.Accent, view.State.UI.SquareUI, view.State.UI.Typography)
	fmt.Fprintf(stdout, "exclusions: %s\n", joinOr(view.State.Exclusions, "none"))
	fmt.Fprintf(stdout, "revision: %d (generation %s, last change by %s at %s)\n",
		view.Revision, view.Generation, orElse(view.State.UpdatedBy, "nobody"), orElse(view.State.UpdatedAt, "never"))
	if view.Policy != nil {
		fmt.Fprintf(stdout, "policy: generic fallback %s, experimental adapters %s\n", view.Policy.GenericFallback, view.Policy.ExperimentalAdapters)
	}
}

func interactive(stdout, stderr io.Writer) int {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	flags := &commonFlags{}
	connection, done, code := flags.connect(ctx, stderr)
	if connection == nil {
		return code
	}
	defer done()
	status, err := connection.Status(ctx)
	if err != nil {
		return report(stderr, err)
	}
	view, err := connection.State(ctx)
	if err != nil {
		return report(stderr, err)
	}
	fmt.Fprintf(stdout, "current flavour: %s (accent %s)\n\n", view.State.Theme.Flavor, view.State.Theme.Accent)
	for index, flavor := range status.Flavors {
		marker := " "
		if flavor == view.State.Theme.Flavor {
			marker = "*"
		}
		fmt.Fprintf(stdout, "  %s %d) %s\n", marker, index+1, flavor)
	}
	fmt.Fprint(stdout, "\nselect a flavour (number, empty to cancel): ")

	var answer string
	if _, err := fmt.Fscanln(os.Stdin, &answer); err != nil {
		fmt.Fprintln(stdout, "cancelled")
		return exitOK
	}
	answer = strings.TrimSpace(answer)
	if answer == "" {
		fmt.Fprintln(stdout, "cancelled")
		return exitOK
	}
	chosen := ""
	for index, flavor := range status.Flavors {
		if answer == fmt.Sprint(index+1) || answer == flavor {
			chosen = flavor
			break
		}
	}
	if chosen == "" {
		fmt.Fprintf(stderr, "not a flavour: %q\n", answer)
		return exitUsage
	}
	flavor := chosen
	view, err = connection.SetTheme(ctx, protocol.SetThemeParams{Flavor: &flavor})
	if err != nil {
		return report(stderr, err)
	}
	describe(stdout, *view)
	return exitOK
}

func report(stderr io.Writer, err error) int {
	var problem *protocol.Error
	if errors.As(err, &problem) {
		fmt.Fprintf(stderr, "%s: %s\n", problem.Code, problem.Message)
	} else {
		fmt.Fprintf(stderr, "%v\n", err)
	}
	return exitError
}

func orElse(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}

func joinOr(values []string, fallback string) string {
	if len(values) == 0 {
		return fallback
	}
	return strings.Join(values, ", ")
}
