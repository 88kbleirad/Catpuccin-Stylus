package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/chrome"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/client"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/protocol"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/state"
	"github.com/88kbleirad/Catpuccin-Stylus/native/internal/vocabulary"
)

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
	name   string
	status string // ok, warn, fail
	detail string
}

// runDoctor answers the questions a bug report needs answered, from files this
// process may read and from one request to the daemon. It runs no other program and
// changes nothing.
func runDoctor(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("doctor", flag.ContinueOnError)
	fs.SetOutput(stderr)
	flags := newCommonFlags(fs)
	flavorsPath := fs.String("flavors", "", "generated flavors.json (default <data>/flavors.json)")
	if err := fs.Parse(args); err != nil {
		return exitUsage
	}
	paths := flags.paths()
	checks := []check{}

	// 1. the generated vocabulary the daemon validates against
	if resolved, err := resolveVocabulary(*flavorsPath, paths); err != nil {
		checks = append(checks, check{"vocabulary", "fail", err.Error()})
	} else if vocab, err := vocabulary.Load(resolved); err != nil {
		checks = append(checks, check{"vocabulary", "fail", fmt.Sprintf("%s: %v", resolved, err)})
	} else {
		checks = append(checks, check{"vocabulary", "ok", fmt.Sprintf("%s (%d flavours, %d accents)", resolved, len(vocab.Flavors()), len(vocab.Accents()))})
	}

	// 2. the compiled stylesheets the host ships to the browser
	compiled := countFiles(filepath.Join(paths.Data, "generated"), ".css")
	status := "ok"
	detail := fmt.Sprintf("%d compiled stylesheet(s) in %s", compiled, filepath.Join(paths.Data, "generated"))
	if compiled == 0 {
		status, detail = "warn", fmt.Sprintf("no compiled stylesheet in %s; run the installer or native/build/build-css.mjs", filepath.Join(paths.Data, "generated"))
	}
	checks = append(checks, check{"stylesheets", status, detail})

	// 3. the state file: readable, valid, and private
	checks = append(checks, checkStateFile(paths.State))

	// 4. the socket: present, a socket, and private
	checks = append(checks, checkSocket(paths))

	// 5. the daemon itself
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if connection, err := client.Dial(ctx, client.Options{Socket: paths.Socket, Source: protocol.SourceCLI, Logger: flags.logger(stderr)}); err != nil {
		checks = append(checks, check{"daemon", "warn", fmt.Sprintf("not answering on %s (%v); the socket unit starts it on the next request", paths.Socket, err)})
	} else {
		defer connection.Close()
		if info, err := connection.Status(ctx); err != nil {
			checks = append(checks, check{"daemon", "fail", fmt.Sprintf("answered but reported nothing: %v", err)})
		} else {
			checks = append(checks, check{"daemon", "ok", fmt.Sprintf("%s %s, protocol %d, revision %d, %d client(s)", info.Daemon, info.Version, info.Protocol, info.Revision, info.Clients)})
		}
	}

	// 6. the native messaging manifest Firefox needs to spawn a host (Phase 16)
	home, homeErr := os.UserHomeDir()
	if homeErr == nil {
		manifest := filepath.Join(home, ".mozilla", "native-messaging-hosts", "catpuccin_stylus.json")
		if _, err := os.Stat(manifest); err == nil {
			checks = append(checks, check{"host manifest", "ok", manifest})
		} else {
			checks = append(checks, check{"host manifest", "warn", fmt.Sprintf("%s is not installed yet (the browser side arrives in a later phase)", manifest)})
		}
	}

	// 7. the browser's own interface (Phase 18): userChrome.css in a profile
	if homeErr == nil {
		checks = append(checks, checkChrome(home))
	}

	failed := 0
	for _, entry := range checks {
		if entry.status == "fail" {
			failed++
		}
	}
	if flags.asJSON {
		if code := printJSON(stdout, checks); code != exitOK {
			return code
		}
	} else {
		for _, entry := range checks {
			fmt.Fprintf(stdout, "%-4s %-14s %s\n", strings.ToUpper(entry.status), entry.name, entry.detail)
		}
	}
	if failed > 0 {
		fmt.Fprintf(stderr, "doctor: %d check(s) failed\n", failed)
		return exitError
	}
	return exitOK
}

// checkChrome reports whether a profile carries the sheet and the preference Firefox
// needs to read it. A machine with no profiles.ini yet is a warning, not a failure:
// Firefox creates one the first time it runs.
func checkChrome(home string) check {
	profiles, err := chrome.Discover(home)
	if err != nil {
		return check{"chrome sheet", "fail", err.Error()}
	}
	if len(profiles) == 0 {
		return check{"chrome sheet", "warn", fmt.Sprintf("no profiles.ini under %s", strings.Join(chrome.Roots(home), ", "))}
	}
	var installed, missing []string
	for _, profile := range profiles {
		if !profile.Exists {
			continue
		}
		state, err := chrome.Inspect(profile.Dir)
		if err != nil {
			return check{"chrome sheet", "fail", fmt.Sprintf("%s: %v", profile.Dir, err)}
		}
		if state.Installed() && state.PrefEnabled {
			installed = append(installed, profile.Name)
		} else {
			missing = append(missing, profile.Name)
		}
	}
	switch {
	case len(installed) > 0 && len(missing) == 0:
		return check{"chrome sheet", "ok", fmt.Sprintf("installed in %s", strings.Join(installed, ", "))}
	case len(installed) > 0:
		return check{"chrome sheet", "ok", fmt.Sprintf("installed in %s, not in %s", strings.Join(installed, ", "), strings.Join(missing, ", "))}
	case len(missing) > 0:
		return check{"chrome sheet", "warn", fmt.Sprintf("not installed in %s; run `catpuccin-stylus chrome install`", strings.Join(missing, ", "))}
	default:
		return check{"chrome sheet", "warn", fmt.Sprintf("profiles.ini lists no profile directory that exists under %s", strings.Join(chrome.Roots(home), ", "))}
	}
}

func checkStateFile(path string) check {
	info, err := os.Stat(path)
	if err != nil {
		return check{"state file", "warn", fmt.Sprintf("%s does not exist yet; the first change creates it", path)}
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		return check{"state file", "fail", fmt.Sprintf("%s has mode %o, expected 600", path, mode)}
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return check{"state file", "fail", fmt.Sprintf("%s cannot be read: %v", path, err)}
	}
	var loaded state.State
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return check{"state file", "fail", fmt.Sprintf("%s is not valid JSON: %v", path, err)}
	}
	if loaded.Schema != state.Schema {
		return check{"state file", "fail", fmt.Sprintf("%s declares schema %d, this build speaks %d", path, loaded.Schema, state.Schema)}
	}
	return check{"state file", "ok", fmt.Sprintf("%s (revision %d, %s/%s)", path, loaded.Revision, loaded.Theme.Flavor, loaded.Theme.Accent)}
}

func checkSocket(paths state.Paths) check {
	info, err := os.Stat(paths.Socket)
	if err != nil {
		return check{"socket", "warn", fmt.Sprintf("%s does not exist; systemd creates it, or `catpuccin-stylus daemon` binds it", paths.Socket)}
	}
	if info.Mode()&os.ModeSocket == 0 {
		return check{"socket", "fail", fmt.Sprintf("%s exists and is not a socket", paths.Socket)}
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		return check{"socket", "fail", fmt.Sprintf("%s has mode %o, expected 600", paths.Socket, mode)}
	}
	if dirInfo, err := os.Stat(paths.RuntimeDir); err != nil {
		return check{"socket", "warn", fmt.Sprintf("%s is a 0600 socket but its directory cannot be read: %v", paths.Socket, err)}
	} else if mode := dirInfo.Mode().Perm(); mode != 0o700 {
		return check{"socket", "fail", fmt.Sprintf("%s is 0600 but its directory %s has mode %o, expected 700", paths.Socket, paths.RuntimeDir, mode)}
	}
	if connection, err := net.DialTimeout("unix", paths.Socket, time.Second); err == nil {
		connection.Close()
		return check{"socket", "ok", fmt.Sprintf("%s (0600, accepts connections)", paths.Socket)}
	}
	return check{"socket", "warn", fmt.Sprintf("%s is present but nothing answers on it yet", paths.Socket)}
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
