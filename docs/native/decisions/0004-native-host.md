# 0004 — The native messaging host is the same binary, dispatched by its name

Status: accepted (Phase 16). Implements the host half of
[0002](0002-native-architecture.md) and the translation table in
[ipc-protocol.md](../ipc-protocol.md) §7.

## Context

Phase 13's host was a Node script that owned the socket and the state. Phase 14 moved
both to the daemon; Phase 15 built the daemon, the CLI and the client library in Go.
What is left is the process Firefox spawns: it has to turn native messaging frames into
daemon calls and daemon state into the extension's messages, without owning anything.

Two constraints come from outside the design:

* a native messaging manifest names one executable and passes it only the manifest path
  and the extension id — no subcommand, no flag;
* the extension's message set is fixed until Phase 17, and the Phase 13 gates speak it
  through a debug socket, so the host has to serve both the production messages and,
  when asked, the test ones.

## Decision

1. **One binary, dispatched by `argv[0]`.** A symlink named `catpuccin-stylus-host`
   points at the same binary; `main` checks its own base name and starts the host, while
   `catpuccin-stylus host` does the same for a terminal. The manifest therefore needs no
   argument, and there is no second artifact to build, sign or keep in step.
2. **stdout is a frame stream and nothing else.** One writer, a mutex, and every
   diagnostic on stderr. On EOF the host *drains* the commands it already read before it
   exits, because Firefox can close the port immediately after sending one; a cancelled
   context does the opposite and returns at once.
3. **The frame reader never runs a command.** The reply to a command arrives on the same
   stdin, so a reader that dispatched inline would deadlock on the first round trip. A
   single worker consumes an ordered queue; the reader only reads and settles replies.
4. **The daemon stays authoritative.** The extension's `set-theme`, `set-exclusion` and
   `remove-exclusion` become daemon calls; the daemon's events come back through the
   client library's watcher (reconnect, backoff, resync), and the host applies them:
   exclusions first, then the compiled stylesheets, then the chrome. The extension's
   stored flavour is only a cache and is overwritten by the first push.
5. **The policy is enforced here, not in the browser.** `experimentalAdapters: deny` drops
   `experimental` adapters from the injected set and `genericFallback: off` drops the
   generic sheet, both read from the generated `routing.json`, so the browser never sees
   an adapter the policy excluded.
6. **The debug bridge is a test surface, and is off by default.** `--allow-debug` or
   `CATPPUCCIN_STYLUS_DEBUG=1` enables a 0600 line-protocol socket (`bridge.sock`) that
   forwards `debug-*` messages so the Phase 13 gates run unchanged. Without it the host
   refuses every `debug-*` message. The shipped unit never passes it.
7. **The gates' legacy socket variable is not the daemon's.** Phase 13 used
   `CATPPUCCIN_STYLUS_SOCKET` for the host's socket; a production daemon honouring the
   same name makes a browser started from a gates shell spawn a host that dials its own
   debug bridge (this happened, and was diagnosed with a SIGQUIT stack dump of an idle
   daemon). The daemon, the host and the CLI now read
   `CATPPUCCIN_STYLUS_DAEMON_SOCKET`; `CATPPUCCIN_STYLUS_SOCKET` survives only as the
   gates' name for "the socket I talk to", written into `gates.sh`.

## Alternatives rejected

* **A separate `catpuccin-stylus-host` binary** — a second artifact to build, version and
  keep in step with the daemon for no benefit; the symlink gives the same argv[0]
  contract.
* **A flag in the manifest** — Firefox passes no arguments beyond the manifest path and
  the extension id, so a manifest cannot carry `host`.
* **Dispatching commands inline from the reader** — deadlocks on the first round trip
  (the reply is read by the same goroutine that is blocked waiting for it).
* **Letting the debug bridge be a production feature** — it forwards page-script
  execution to the extension; it is a test surface and is documented as one.
* **Keeping the host's state (the PoC's approach)** — the daemon is the single source of
  truth ([0002](0002-native-architecture.md)); a host that remembered anything would
  reintroduce per-profile drift.

## Consequences

* The Phase 13 gates pass unchanged with the Go host: 15 painted surfaces and 90
  website assertions against Firefox 162.0 (`docs/native/evidence/phase-16/`).
* Two profiles share one revision, a change reaches both, closing one leaves the other
  serving, and both converge after a daemon restart (24 assertions).
* The host is covered by 9 Go tests (frames, drain, refusals, policy filter, debug
  bridge) and a 20-assertion process gate that reads the binary's stdout as frames only.
* Firefox's own process tree is a known weak spot of the *test harness*: `web-ext` starts
  the browser outside the group it was given, so a stopped gate can leave a browser that
  respawns a host. The runner's `trap` and the gate's `host → parent` kill cover it, and
  the remaining gap is recorded in
  [evidence/phase-16/leak-check.txt](../evidence/phase-16/leak-check.txt) for Phase 17.
* The extension still applies the theme itself when the host forwards `set-theme`, which
  is why the visitor-facing acknowledgement (window count, colours) keeps coming from the
  browser rather than from Go.