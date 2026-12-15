// Package version carries the native application's own version and the wire version
// it speaks. They are separate on purpose: `status` reports the binary, `v` in every
// request reports the contract, and a client must not confuse a new build with a new
// protocol.
package version

import "runtime/debug"

// Version is the released version of the native application. `--version` and
// `status.version` report it; the installer compares it against the version it
// installed so an upgrade can be verified.
const Version = "0.2.0"

// Protocol is the wire version defined in docs/native/ipc-protocol.md. Bumping it is
// a breaking change for every client, so it moves only with a documented migration.
const Protocol = 1

// Build is the module version Go stamped into the binary, when there is one
// (`go install module@version`); a plain `go build` leaves it "(devel)".
func Build() string {
	if info, ok := debug.ReadBuildInfo(); ok && info.Main.Version != "" && info.Main.Version != "(devel)" {
		return info.Main.Version
	}
	return "devel"
}
