# 0003 — The production native runtime: one binary, journald, notify, fail-fast policy

Status: accepted (Phase 15). Implements [0002](0002-native-architecture.md); the wire
contract stays as [ipc-protocol.md](../ipc-protocol.md) fixed it.

## Context

Phase 14 accepted the architecture — socket-activated daemon, thin Firefox-spawned
host, CLI as one more client — and proved it with a Go prototype under `native/exp/`
plus three experiments. Phase 15 turns that prototype into the shipped runtime. The
architecture did not change; what it left open was everything a product needs and a
proof of concept can dodge:

* how many artifacts to build and install;
* what "structured logging" means for a journald consumer;
* whether the service is `Type=exec`, `Type=notify`, or restarted by the manager;
* what happens to a policy file with a typo, and to a state file that cannot be read;
* how the shipped units are verified without installing anything in the operator's
  environment.

## Decision

1. **One static binary, three roles.** `catpuccin-stylus daemon`, the terminal client,
   and the diagnostics (`paths`, `doctor`, `flavors`, `follow`) share the protocol, the
   vocabulary and the XDG layout, so they are one artifact. The Firefox-spawned host
   joins it as a fourth subcommand in Phase 16. One binary means one thing to install,
   one version to report, and no chance of a CLI and a daemon disagreeing about the
   contract.
2. **`native/go`, `internal/*`, and a frozen prototype.** The product is a module at
   `native/go` with `cmd/catpuccin-stylus` and `internal/{client,config,daemon,logging,
   notify,protocol,state,vocabulary,version}`. `native/exp/go` stays untouched: it is
   the code that produced the Phase 14 evidence files, and evidence that cannot be
   reproduced is not evidence.
3. **Logging is a journald stream.** One line per record, `key=value`, prefixed with the
   syslog priority in angle brackets (`<3>` error, `<4>` warn, `<6>` info, `<7>` debug).
   journald reads that prefix into `PRIORITY` and keeps the line as `MESSAGE`; the gate
   asserts both fields on a real user journal. No libsystemd link, no cgo; `--log-format
   json` exists for a terminal and for tooling.
4. **The service is `Type=notify` and `Restart=no`.** The daemon sends `READY=1` once it
   is listening (and `STOPPING=1` on the way out), so the first client is never served by
   a process that failed to load its state. It is not restarted by the manager: the
   socket unit still holds the listening socket and starts the daemon on the next
   connection, which is cheaper than a restart storm and is a path clients must handle
   anyway (they reconnect and resync).
5. **The unit owns the socket, so the daemon refuses to guess.** `--systemd` makes a
   missing inherited socket fatal instead of silently binding a 0600 node of its own.
   Without the flag (a terminal run, a test) the daemon binds, and removes that node when
   it stops; an inherited node is never unlinked by the daemon.
6. **Policy fails fast.** A `config.json` that does not parse, names an unknown field, or
   leaves a value out of range stops the start-up with the field named. Falling back to
   defaults would silently ignore an admin's `experimentalAdapters: deny`. A `SIGHUP`
   reload that fails keeps the previous policy and logs why — a reload must never change
   what the daemon may touch.
7. **A state file that cannot be read is fatal; a damaged one is quarantined.** A missing
   file is normal (defaults). Unparseable JSON is kept aside as `state.json.corrupt-<ts>`
   and the history restarts under a new generation. An I/O error (permissions, a
   directory in its place) refuses the start-up, because starting from defaults there
   would overwrite a selection the daemon merely failed to read.
8. **Three documented refinements to the wire contract**, all additive:
   * the effective view is `{generation, revision, state, policy}` — the policy sits
     *beside* the persisted state instead of being spliced into it, so `state.json` keeps
     exactly one shape;
   * a refused request whose envelope was readable echoes its id (through the id
     grammar), so a client speaking another protocol version can match the refusal to
     the call it made instead of waiting forever;
   * `status` reports the effective idle window, the socket it actually serves, the state
     and policy paths, and whether a policy file was read.
9. **Tests are two layers.** Go tests for each package (`npm run native:unit`) and two
   gates against the built binary: `verify-protocol.mjs` over the wire and the CLI,
   `verify-systemd.mjs` over the shipped templates and a transient unit pair. The
   systemd gate installs nothing: it creates `X.socket/X.service` with `systemd-run
   --collect` and removes them, so the operator's environment is untouched.

## Alternatives rejected

* **A daemon that only works when activated** — the brief's own test path and a
  developer's terminal run both need a daemon that can bind its own socket; `--systemd`
  keeps the strict behaviour available without making it the only behaviour.
* **`Restart=always` on the service** — with `Accept=no` socket activation, a restarting
  service fights the unit that already holds the socket, and a crash loop is exactly what
  a state-only daemon must not turn into.
* **JSON-only logging** — journald's stream format is one line per record with an optional
  `<PRIORITY>` prefix; JSON would be stored verbatim as `MESSAGE` and would need a second
  parser to read. JSON stays as an option for tools.
* **Copying the accent list into the daemon** — the Phase 14 prototype did; Phase 15
  pays that debt by exporting `ACCENTS`/`FLAVORS` from `build/build.mjs` and generating
  `native/shared/flavors.json` from them, so the daemon has no vocabulary of its own.
* **Installing the shipped units to verify them** — the brief forbids touching the
  operator's environment. `systemd-analyze --user verify` covers the files and a
  transient pair covers the behaviour; the gap (a real installed unit) is named in the
  phase report.
* **Adding a `host` subcommand now** — the native messaging host is Phase 16's cutover;
  adding it early would invite a half-tested bridge.

## Consequences

* `npm run native:check` is the phase gate: Go tests, the protocol gate, the systemd
  gate. It needs Go and a user systemd manager; without the latter the systemd gate
  prints `SKIPPED` rather than a false pass.
* The Phase 14 experiments keep their own harness (`native/exp/lib`) and their own
  scripts (`npm run native:exp`), so the phase-14 evidence files remain reproducible.
* The CLI accepts flags on either side of its positional argument
  (`set frappe --accent blue` and `set --accent blue frappe`); the standard library's
  parser stops at the first positional, and a silently dropped flag is worse than a
  usage error.
* An empty exclusion list serializes as `[]`, never `null`: the protocol says array and a
  client iterates it. This was a real bug found by the gate and pinned by a unit test.
* The Phase 13 Firefox gates were not re-run: this environment has no Firefox binary
  (Phase 16 owns that cutover). Nothing in `native/host`, `native/extension` or
  `native/poc` was modified by this phase.