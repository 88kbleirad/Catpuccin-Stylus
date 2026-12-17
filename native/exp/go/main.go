// catpuccin-stylusd — the Phase 14 architecture-validation prototype.
//
// Superseded for production by native/go (Phase 15, docs/native/decisions/0003); this
// copy is kept because it is what produced the assertion counts in
// docs/native/evidence/phase-14/.
//
// This is not the Phase 15 daemon. It exists to make the claims in docs/native/
// executable: one per-user state authority behind a 0600 Unix socket, reachable
// while Firefox is closed, started by systemd socket activation or on demand,
// gone when nobody is connected, persisting one atomically written state file.
//
//	catpuccin-stylusd daemon [--socket PATH] [--state PATH] [--flavors PATH]
//	                         [--exit-idle-ms N]
//	catpuccin-stylusd paths
//
// The gates drive it over the socket (native/exp/verify-architecture.mjs), through
// systemd's own socket-activation helper (native/exp/verify-socket-activation.mjs)
// and against the Node proof of concept for resource consumption
// (native/exp/measure-footprint.mjs).
package main

import (
	"flag"
	"fmt"
	"log"
	"os"
	"strings"
	"time"
)

const protocolVersion = 1

// implementationVersion is the prototype's own version, reported by `status` so a
// client can tell two daemons apart. The wire contract is protocolVersion.
const implementationVersion = "0.1.0-phase14"

func main() {
	log.SetFlags(0)
	log.SetPrefix("catpuccin-stylusd: ")

	args := os.Args[1:]
	sub := "daemon"
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		sub, args = args[0], args[1:]
	}

	switch sub {
	case "daemon":
		fs := flag.NewFlagSet("daemon", flag.ExitOnError)
		socket := fs.String("socket", "", "control socket (default $XDG_RUNTIME_DIR/catpuccin-stylus/control.sock)")
		state := fs.String("state", "", "state file (default $XDG_STATE_HOME/catpuccin-stylus/state.json)")
		flavors := fs.String("flavors", "", "generated flavors.json used to validate names")
		idle := fs.Int("exit-idle-ms", 0, "exit after this many milliseconds with no connection (0 disables)")
		_ = fs.Parse(args)
		if err := runDaemon(*socket, *state, *flavors, time.Duration(*idle)*time.Millisecond); err != nil {
			log.Printf("fatal: %v", err)
			os.Exit(1)
		}
	case "paths":
		p := defaultPaths("", "")
		fmt.Printf("runtime  %s\nsocket   %s\nstate    %s\n", p.runtimeDir, p.socket, p.state)
	default:
		fmt.Fprintf(os.Stderr, "usage: %s [daemon|paths] [flags]\n", os.Args[0])
		os.Exit(2)
	}
}
