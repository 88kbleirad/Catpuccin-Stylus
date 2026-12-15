# 0002 — The native application is a socket-activated user daemon plus a thin Firefox host

Status: accepted (Phase 14 design; implemented in Phases 15–21 —
[implementation-plan.md](../implementation-plan.md)). Supersedes the single-process
shape of [0001](0001-native-bridge.md), not its verified mechanics.

## Context

Phase 13 built and verified a bridge that works: Firefox spawns a native messaging
host, the host owns a Unix socket, a terminal command reaches the extension through
it, and the browser chrome and open tabs move together without a reload
([feasibility.md](../feasibility.md)). Three properties of that shape stand in the way
of a product:

1. **The state authority is inside the browser.** `browser.storage.local` holds the
   flavour, the accent and the exclusions, and the socket only exists while Firefox
   does. Selecting a theme while Firefox is closed is therefore impossible, and the
   terminal cannot read the selection without a running browser.
2. **State is per profile.** Each profile has its own storage; two profiles drift, and
   nothing reconciles them.
3. **The host holds three responsibilities at once** — the native-messaging port, the
   socket, and the state — so a crash or a restart of one is a crash or a restart of
   all three.

The Phase 14 brief asks whether a `systemd --user` unit changes that, and warns
explicitly not to dismiss systemd because Firefox must spawn the host. That warning is
the crux: the *host* must be Firefox-spawned (only Firefox can own a native-messaging
port), but nothing about a theme decision needs Firefox at all.

## Decision

Split the terminal side by **lifetime**, and let the socket unit be the seam.

1. **`catpuccin-stylusd`** — a per-user daemon. It is the only writer of
   `$XDG_STATE_HOME/catpuccin-stylus/state.json`, the only place a revision is
   assigned, and it fans a new state out to every subscriber. It can run with no
   browser in sight.
2. **`catpuccin-stylus.socket`** — a systemd user *socket* unit owning the listening
   socket. The daemon is started on the first connection and may exit when nobody is
   connected; the socket outlives it.
3. **`catpuccin-stylus-host`** — the Firefox-spawned native messaging host, reduced to
   a stateless translator between the native-messaging frames and the daemon socket.
   It owns no socket and no state.
4. **`catpuccin-stylus`** — the CLI, a plain client of the same socket.
5. **The WebExtension** keeps everything it already proved: `theme.update()`,
   `insertCSS`/`removeCSS` in user origin, the per-tab decision, stale-sheet removal.
   Its `storage.local` is demoted to a *cache* that only shortens the repaint gap.
6. **`native/build/` and `build/` stay the compiler.** The runtime reads compiled CSS
   and the generated vocabulary; nothing compiles at switch time.

Option C's activation is folded into B's decomposition rather than treated as a
separate architecture: the daemon is written identically either way, and the
difference is only whether something keeps a process alive between requests. The
measurement says that costs nothing to change and 4.8 MiB to keep
([footprint](../evidence/phase-14/footprint.txt)).

## Alternatives rejected

* **Option A plus a state file** — the state would have two writers (the CLI and
  browser storage) with no arbiter, and the CLI could still not reach a browser that
  is closed. Rejected for [state-management.md](../state-management.md) §1's
  single-writer rule.
* **An always-running daemon with no socket activation (option B as stated)** — it
  works, but it spends a process for a service used a few times an hour, and it turns
  "the daemon is up" into a precondition that a user can get wrong. Socket activation
  is strictly better here and costs one unit file.
* **A daemon that binds its own socket** — then the socket's mode is the daemon's
  business rather than the unit's, and a stopped or crashed daemon leaves a node whose
  liveness has to be probed. Kept only as the documented fallback for machines without
  a user manager.
* **An `AF_UNIX` socket plus a TCP listener for remote clients** — rejected in Phase
  13 and again here: a port needs a policy and a lifetime story, and the theme
  selection must not become network-reachable.
* **A `SO_PEERCRED` allowlist of "the CLI" vs "the host"** — both are the same user, and
  that user can edit `state.json` directly, so the check would be theatre
  ([security.md](../security.md) §7). uid equality is the boundary.
* **Keeping the native side in Node because the PoC works** — a user installing a
  Firefox theme would have to install Node ≥ 22 first. The measured 44.9 → 4.8 MiB
  difference is a bonus; the deployment argument is the real one.
* **Rewriting the CSS compiler in the native language** — it would fork the single
  source of truth for the palette and the adapters, which AGENTS.md forbids. The
  compiler stays in Node and runs at build time.

## Consequences

* **Verified now**: the socket belongs to the unit and its mode (`0600`) comes from the
  unit; the daemon starts on demand, exits when idle, and leaves the socket active; a
  theme chose while no browser ran survived into the next daemon; one revision reached
  two subscribers; an acknowledgement meant "already on disk"; 100 concurrent mutations
  lost nothing; a `SIGKILL` left neither an orphan nor a wedged socket; a damaged file
  degraded to defaults under a new generation (109 assertions in `native/exp/`).
* **The state file is the user's**, in `$XDG_STATE_HOME`; the runtime path holds only
  the socket. A terminal script can read and change the theme with no browser, which is
  the property the PoC lacked.
* **A theme is a per-user decision, not a per-profile one.** Two profiles agree by
  construction. This is a behaviour change for anyone who relied on per-profile
  storage, and it is documented as such ([state-management.md](../state-management.md)
  §8).
* **One more unit to install and to reason about.** Mitigated by the fallback path (no
  unit, the host starts the daemon) and by `doctor` printing the unit's state.
* **Two socket-activation defaults must be overridden** — `SocketMode` (systemd's
  default is not 0600) and `RemoveOnStop` (default off leaves a node behind). Phase 19
  must ship both and assert them, as the socket gate does for its transient unit.
* **The Phase 13 gates remain the acceptance tests for the browser surface.** The
  architecture changes who owns the state, not what the browser does; a Phase 16 that
  cannot pass `verify-css.mjs` and `verify-theme.mjs` with the new host has not
  preserved the verified behaviour.
* **The PoC is not deleted.** `native/host/*.mjs` and `native/poc/` stay as the
  reference implementation and as the live gates' driver until Phase 16 reaches parity,
  then move to history with the gates still calling the new host. Phase 17 retired what
  could no longer run: the Manifest V2 extension and `native/poc/run-firefox.sh` are gone
  ([decision 0005](0005-extension-mv3.md)), and `native/host/catpuccin-stylus-host.mjs` is
  kept only because `native/exp/measure-footprint.mjs` measures it as the Phase 14
  baseline.
