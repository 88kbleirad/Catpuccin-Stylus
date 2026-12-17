# Linux-native architecture

Status: **accepted for implementation** (Phase 14; supersedes the single-process shape
of the Phase 13 proof of concept). The decision record is
[decisions/0002-native-architecture.md](decisions/0002-native-architecture.md), the
plan that implements it is [implementation-plan.md](implementation-plan.md), and the
experiments behind every number here live in `native/exp/`
([evidence](evidence/phase-14/architecture-gate.txt)).

This document answers §1 of the Phase 14 brief: which production architecture, and
why. It does **not** change the CSS engine: `src/`, `build/`, `dist/` and
`experimental/` are untouched, and the two Phase 13 gates
([feasibility.md](feasibility.md) §1) stay the acceptance tests for the browser
surface.

## 1. What changes, and what does not

| | Phase 13 PoC (option A) | Phase 14 target |
| --- | --- | --- |
| process that owns the socket | the Firefox-spawned native host | a per-user daemon, owned by a systemd *socket* unit |
| state authority | the browser (`browser.storage.local`) | one atomic `state.json` in `$XDG_STATE_HOME` |
| theme chosen while Firefox is closed | impossible — no host, no socket | the normal case: the CLI reaches the daemon (measured) |
| two Firefox profiles | two independent browser storages, they can drift | one revision, broadcast to both hosts (measured) |
| native host | owns socket + state + validation + CSS push | a thin, stateless frame translator |
| idle cost when no browser runs | zero (nothing exists) | zero: the socket unit is inert, the daemon exits when idle (measured) |
| CSS compilation | terminal side, out of band (`native/build/build-css.mjs`) | unchanged |
| extension responsibilities | theme + per-tab CSS + storage | theme + per-tab CSS; storage demoted to a cache |

The last row matters: the *interesting* per-tab decisions (which adapter, which
exclusion, remove-then-insert) stay in the extension, where they were verified, and
the daemon never sees a tab URL — see [security.md](security.md) §6.

## 2. Components and responsibilities

```mermaid
flowchart LR
  cli["catpuccin-stylus (CLI)"] -->|"newline JSON · 0600"| sock["catpuccin-stylus.socket<br/>systemd --user unit"]
  sock -->|"starts on demand"| daemon["catpuccin-stylusd<br/>state authority"]
  ff["Firefox"] -->|"runtime.connectNative"| host["catpuccin-stylus-host<br/>one per browser process"]
  host -->|"newline JSON"| sock
  daemon --> state[("state.json<br/>$XDG_STATE_HOME")]
  host -->|"uint32-length frames"| ext["WebExtension"]
  ext -->|"theme.update · tabs.insertCSS"| ff
  build["node build/ + native/build/"] --> gen[("generated/flavor/*.css<br/>flavors.json · routing.json")]
  gen -.->|"read only"| host
```

| component | owns | must never |
| --- | --- | --- |
| `catpuccin-stylus.socket` | the listening socket, its mode and directory mode; the activation trigger | contain logic |
| `catpuccin-stylusd` | the state file, the revision, validation of what may change, fan-out to subscribers | bind a socket of its own when activated, touch a browser API, read a tab |
| `catpuccin-stylus-host` | the native-messaging frames, the extension↔daemon translation, the per-profile identity it reports | hold state, decide what a theme is, write to disk |
| `catpuccin-stylus` (CLI) | user intent, argument validation, human output | talk to Firefox, compile CSS at switch time |
| WebExtension (unchanged responsibilities) | `theme.update()`, per-tab `insertCSS`/`removeCSS`, the exclusion decision, stale-sheet removal | read page content, send a URL to the daemon |
| `native/build/` + `build/` (Node, build time) | compiling adapters and the palette into `generated/` and `shared/` | run at runtime |

Two processes, not one, precisely because the two lifetimes are different: a theme
request must outlive a browser session, and a browser session must not depend on
anything the terminal started. The brief's warning that "these components have
different responsibilities" is the whole argument — the native messaging host stays
Firefox-spawned because only Firefox can own that port, and the daemon exists because
nothing that Firefox spawns can serve a terminal while Firefox is closed.

## 3. The three options, against the nine axes of the brief

`A` = CLI + persistent state file + Firefox-spawned host (the PoC, plus a state file);
`B` = A + an always-running `systemd --user` daemon + Unix socket;
`C` = the same daemon, socket-activated.

| axis | A | B | C (chosen) |
| --- | --- | --- | --- |
| theme switching while Firefox runs | works today (verified) | host forwards; daemon broadcasts to every connected host | same |
| theme selection while Firefox is closed | impossible: the state authority is inside the browser | the daemon answers | the socket unit starts the daemon for the CLI — **measured**: `set-theme latte` at revision 1 with no browser |
| state across reboot | `storage.local`, per profile, invisible to the terminal | `$XDG_STATE_HOME/catpuccin-stylus/state.json`, one per user | same |
| multiple profiles / windows | one state per profile; a second profile drifts until it is switched by hand | one revision, every host subscribed | same — **measured** with two subscribers |
| native host lifecycle | owns everything, dies with the browser (verified) | thin; dies with the browser; the daemon survives | same |
| reconnection / crash recovery | reconnect works (Phase 13 §2.8); a dead host loses nothing because storage is in the browser | a daemon crash keeps the state file; hosts re-subscribe and resync | same, and the socket outlives the daemon — **measured** |
| idle consumption | 0 extra processes | one always-on process (4.8 MiB measured) for a service used a few times an hour | **0**: no process when nobody is connected; the socket unit is inert |
| security surface | one process, one socket it creates | two processes; the socket mode becomes a unit property (must be set explicitly — [security.md](security.md) §3) | same as B |
| maintenance complexity | lowest | unit + daemon + host, three lifecycle stories to document | same as B, minus the "daemon must always be up" story |

C is not a different architecture from B; it is B with a different **start policy**.
That is why the choice is "B's decomposition, C's activation": the daemon is written
the same way in both, and the only difference is whether a unit keeps a process alive
between requests or starts one. The measurement makes the choice free: 4.8 MiB and
27 ms of start-up ([footprint](evidence/phase-14/footprint.txt)) versus an inert
socket unit, so there is no reason to pay for an always-on process.

### Why A alone is not enough

A has the terminal talking to a process that only exists while Firefox runs, and the
only durable state is in a profile-scoped browser database. Every requirement in §2 of
the Phase 14 brief that is about *state* rather than *painting* — selection while the
browser is closed, one source of truth, several profiles, an XDG path a script can
read — needs an owner outside the browser. Keeping A and adding a state file gives the
file two writers (browser storage and the CLI) with no arbiter, which is exactly the
class of bug the revision in [state-management.md](state-management.md) removes.

### Absence of a network listener is not a preference

Both B and C use `AF_UNIX` only. A TCP endpoint would need a port, a policy for who
may bind it, and a story for remote clients — and it would put the theme selection on
the network. Phase 13 rejected it (§2.1) and nothing here changes that.

## 4. How a request moves

### 4.1 A switch with no browser running

```mermaid
sequenceDiagram
  participant C as CLI
  participant S as socket unit
  participant D as daemon
  participant F as state.json
  C->>S: connect
  S->>D: start (first connection)
  C->>D: set-theme {flavor: latte}
  D->>F: temp file → fsync → rename (revision 1)
  D-->>C: ok {generation, revision: 1}
  C->>S: close
  Note over D: idle window passes with no client
  D-->>S: exit 0 (the socket stays)
```

### 4.2 Two browser profiles, one revision

```mermaid
sequenceDiagram
  participant H1 as host (profile A)
  participant H2 as host (profile B)
  participant D as daemon
  participant C as CLI
  H1->>D: subscribe {role: host, since: 3}
  D-->>H1: state {revision: 4}
  H2->>D: subscribe {role: host, since: 2}
  D-->>H2: state {revision: 4, resynced: true}
  C->>D: set-theme {flavor: frappe}
  D->>D: persist revision 5
  D-->>H1: event state {revision: 5}
  D-->>H2: event state {revision: 5}
  H1->>H1: theme.update() + per-tab insertCSS
  H2->>H2: theme.update() + per-tab insertCSS
```

The hosts apply in their own process; the daemon never touches a browser API. The
`resynced` flag tells a host whether it must re-apply everything or is already
current, which is what makes a reconnect cheap.

### 4.3 A tab that finishes loading later

Unchanged from the verified Phase 13 behaviour (`feasibility.md` §2.7): the extension
keeps the last pushed stylesheet set and re-runs the per-tab decision on
`tabs.onUpdated`, without asking the daemon anything.

## 5. Boundary with the existing CSS engine

Nothing above the socket compiles CSS. The build produces, as it does today:

* `native/generated/<flavor>/<slug>.css` — the adapter's inner rules, compiled for
  four flavours through `build/` and `tools/lib/adapter.mjs` (single source of truth);
* `native/shared/flavors.json` — the 26 colours per flavour, generated from
  `src/lib/palette.less`;
* `native/shared/routing.json` — slug → domains, derived from `src/sites/*/meta.json`.

The daemon validates flavour and accent names **against that generated vocabulary**
rather than a hand-kept list, and the host ships the compiled sheets verbatim, so a
palette or adapter change reaches the browser through the compiler Stylus would run.
A daemon that cannot read `flavors.json` refuses to start instead of guessing.

**That debt is paid in Phase 15**: `build/build.mjs` exports the flavour and accent
vocabularies, `native/build/build-flavors.mjs` writes them into `native/shared/flavors.json`
(`order`, `accents`, `flavors`), and the daemon validates against nothing else —
`native/go/internal/vocabulary` refuses to start without that file. No runtime component
carries a flavour or accent list of its own.

## 6. What the Phase 14 experiments establish

Each row is an assertion in `native/exp/`, reproducible with `npm run native:check`
(see [evidence](evidence/phase-14/architecture-gate.txt) for the full output).

| claim | evidence | limit |
| --- | --- | --- |
| the socket unit, not the daemon, owns the address and its mode | `verify-socket-activation` §1: `SocketMode=0600` reaches the node, no daemon exists before the first connect | tested through `systemd-run --user`; a packaged unit uses the same properties |
| the daemon starts on demand and stops when idle | §4: after the last client the process count is 0, the socket unit is still `active` | idle window is a unit/flag choice, 500 ms in the test |
| a theme can be chosen with no browser running | §3: `set-theme latte` → revision 1 on disk | — |
| the next client gets the same state under a new process | §5: same generation, same revision, same flavour | — |
| one revision reaches several subscribers | `verify-architecture` §4: two `subscribe` clients, both at revision 4 | both clients are in one sandbox, not two real profiles |
| a burst of switches cannot deliver an older revision after a newer one | §4: 20 switches, strictly increasing revisions, last event == final revision | events may be coalesced away, by design |
| a mutation is durable before it is acknowledged | §3: the state file already carries revision 1 when the ack arrives | — |
| concurrent writers cannot lose a revision | §6: 100 concurrent mutations, 100 distinct revisions, file at base+100 | same user, same machine |
| a reader never sees a partial or stale file | §6: a reader loop over the file, 0 damaged or regressed snapshots | rename-based atomicity; a hostile reader is out of scope |
| a crash leaves nothing to clean up | §7: SIGKILL, a stale socket node, and the next daemon binds anyway | — |
| a damaged state file degrades safely | §8: defaults, new generation, the damaged file kept aside | — |
| validation happens before anything is written | §2: every refused request in that section (18 of them, 8 of which are malformed domains), then revision still 0 | — |
| the protocol is versioned and refuses what it does not speak | §2: `v: 2` → `unsupported-version`; missing `v` → same | — |

Not established here, and named as such: two *real* Firefox profiles against one
daemon (needs Phase 16), the cross-uid refusal (needs a second account), the unit
sandbox directives in [security.md](security.md) §4 (needs an installed unit), and
`userChrome.css` (§7 of the Phase 13 brief, Phase 18).

## 7. Technology

The measured comparison and the full argument are in
[implementation-plan.md](implementation-plan.md) §2 and
[footprint.txt](evidence/phase-14/footprint.txt):

| | Node 22 (the PoC) | Go 1.27 prototype |
| --- | --- | --- |
| resident memory, idle | 44.9 MiB | 4.8 MiB |
| resident memory, one subscriber | — (the PoC has no daemon) | 5.1 MiB |
| spawn → socket accepting | 27 ms | 27 ms |
| artifact on disk | 5.9 MiB of JS dependencies **plus** a Node runtime the user must have | 3.6 MiB static binary, no runtime |
| start-up latency is not a differentiator | — | both are dominated by process spawn |

Decision: the runtime of the native side is Go, and the Node toolchain stays where it
already is — the build. A user who installs a theme must not have to install a
JavaScript runtime for it. Rust is rejected for this stage because it buys nothing
over Go for stdio, JSON, `AF_UNIX` and file IO, while adding a second toolchain to a
repository whose build is npm.

## 8. Where the implementation lives

| piece | location | status |
| --- | --- | --- |
| daemon, CLI, client library, state, protocol | `native/go/` (Phase 15) | built; 47 Go tests and two gates, [decision 0003](decisions/0003-native-runtime.md) |
| unit templates | `native/systemd/` (Phase 15) | shipped and verified with `systemd-analyze` plus a transient unit pair |
| the Phase 14 prototype | `native/exp/go/` | frozen: it produced the evidence in [evidence/phase-14](evidence/phase-14/architecture-gate.txt) |
| the Firefox-spawned host | `native/go` (the `host` subcommand, dispatched by `argv[0]`) | built and verified against Firefox 162.0 in Phase 16 ([decision 0004](decisions/0004-native-host.md)); `native/host/` is the Phase 14 footprint baseline only |
| the extension | `native/extension/` | Manifest V3 in Phase 17 ([decision 0005](decisions/0005-extension-mv3.md)): an event page, `scripting.insertCSS` with the user origin, the sheet's own identity in the page, a per-tab debounce, the payload policy enforced here too, and a badge plus `status.html` as the visible surface |
| `userChrome.css` | `native/go/internal/chrome/` (Phase 18) | built and measured in Firefox 162 ([decision 0006](decisions/0006-userchrome.md)) |
| installer, uninstaller, doctor | `native/go/internal/install/` + `native/go/internal/systemd/` (Phase 19) | built: `install`/`uninstall`/`doctor`, a journal-ahead record at `<data>/install.json`, rendered units, the host manifest ([decision 0007](decisions/0007-installation.md)) |
| signing and a signed XPI | — | Phase 20 ([implementation-plan.md](implementation-plan.md) §4.1) |
