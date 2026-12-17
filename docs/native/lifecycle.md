# Lifecycle

§4 of the Phase 14 brief: what happens at every boundary — Firefox starting and
stopping, the daemon being absent or dying, a second window or profile, twenty swift
clicks on the same key. Rows marked *verified* were measured by the Phase 13 gates
([feasibility.md](feasibility.md)) or the Phase 14 experiments
([evidence](evidence/phase-14/architecture-gate.txt)); rows marked *designed* are
requirements for Phases 15–17.

## 1. Firefox starts

| step | actor | outcome |
| --- | --- | --- |
| 1 | Firefox loads the extension's background page | the cached flavour is applied immediately so the chrome is never unthemed (`storage.local` is a cache — [state-management.md](state-management.md) §1) |
| 0 | Firefox reads the native messaging manifest and spawns the host | **verified**: the Go host starts as `catpuccin-stylus-host`, opens its debug socket only when asked, and reports `hello` on stderr |
| 2 | extension calls `runtime.connectNative("catpuccin_stylus")` | Firefox spawns `catpuccin-stylus-host`; only Firefox can do this, which is why the host stays Firefox-spawned ([architecture.md](architecture.md) §2) |
| 3 | host connects to `control.sock` and sends `subscribe {role: host, profile, since}` | the socket unit starts the daemon if it is not running (**verified**: no daemon existed before the first connect) |
| 4 | daemon replies with the current state | host reads `generated/<flavor>/…` and posts `inject-css`; the extension repaints chrome and tabs |
| 5 | if the cached flavour differed from the daemon's | the extension's sheets are replaced through the verified remove-then-insert path (Phase 13 §2.5) |

Firefox's own `connectNative` retry semantics are not relied on: the host retries
connecting to the *daemon* on its own schedule (§4).

## 2. Firefox stops

| step | actor | outcome |
| --- | --- | --- |
| 1 | Firefox closes the native messaging port | the host's stdin ends |
| 2 | host answers what it already read, then exits | **verified** in Phase 16: an EOF drains the queue first (`verify-host.mjs`), and a cancelled context returns at once |
| 3 | daemon counts one fewer client | with `idleExitMs > 0` and no clients left, it exits after that window (**verified**: process count 0, socket unit still `active`) |
| 4 | the socket stays | the unit keeps it; the next client activates a fresh daemon (**verified**) |

No browser-side state has to be written for this to be safe: nothing was pending,
because the daemon persists before it acknowledges.

## 3. The daemon is absent, or dies

| situation | host behaviour | user-visible effect |
| --- | --- | --- |
| the socket unit starts it on demand | nothing to do | none |
| no unit installed, no daemon (fallback mode) | the host spawns the daemon (`catpuccin-stylus daemon`, single-instance guarded by the socket itself) | the first switch takes one process spawn longer (27 ms measured) |
| the daemon was started with `--systemd` and inherited nothing | it refuses to start and says so, instead of binding a socket the unit did not create | the unit's socket stays the only one; measured in the Phase 15 systemd gate §7 |
| the daemon is not reachable at all | connect fails, the host retries at 1 s, doubling to a 15 s cap (**verified** in Phase 13 §2.8: 8 s without a host, reconnected after 7 s with the stored flavour) | the terminal command says so; the browser keeps painting the cached flavour |
| the daemon dies with clients attached | every connection closes; the state file is intact (**verified**: revision and generation survive a kill and a restart) | at most one idle window of lost liveness; the next request re-activates |
| a second daemon is started by hand | it refuses to steal a live socket and exits non-zero (**verified**) | none |
| a stale socket node is left by a `SIGKILL` | a fallback daemon removes a node nobody answers on and binds (**verified**) | none |

## 4. The extension restarts (a reload, an update, `about:debugging`)

The background page re-runs from scratch: it re-applies the cached flavour, calls
`connectNative` again, and re-subscribes. Because a fresh connection is a fresh
`subscribe`, it always gets the current state — there is no "remember what I sent"
bookkeeping to get wrong. The per-tab records in the extension's memory
(`tabId → {slug, code}`) are lost with the page, which is why the extension must
treat a restart as "no sheets inserted": the first `inject-css` re-inserts everything,
and `removeCSS` on a removed tab is already `catch()`-guarded in the PoC.

Designed requirement for Phase 17: on `runtime.onInstalled`/`onStartup` the extension
must clear its record map before the first push, so an update can never leave a
record pointing at a sheet the browser no longer has.

## 5. New tabs and navigation

**Verified** (Phase 13 §2.7): a tab opened after the last push is themed with no
terminal request, because the extension keeps the last pushed stylesheet set and
re-runs the per-tab decision on `tabs.onUpdated` with `status === "complete"`.

The architecture does not move that decision:

```mermaid
sequenceDiagram
  participant T as Tab
  participant E as Extension
  participant D as Daemon
  T->>E: onUpdated status=complete
  E->>E: codeFor(tab): exclusion? adapter? generic?
  E->>T: insertCSS (user origin) after removeCSS of the previous sheet
  Note over E,D: the daemon is not involved: no URL leaves the browser
```

## 6. Multiple windows and multiple profiles

| case | behaviour |
| --- | --- |
| several windows, one profile | one host process; `theme.update()` is per-window on the browser side, and the extension probes the focused window (Phase 13 §2.3 records that the read-back is empty in Firefox 162, which is why the pixels are the evidence) |
| several profiles at once | one host process **per browser process**; both subscribe to the same daemon and receive the same revision (**verified** with two subscribers) |
| a profile with two windows in different workspaces | unchanged: tabs are per-tab, not per-window |

Consequence to document for users: the theme and the exclusions are per *user*, not
per profile. That is the deliberate meaning of "one source of truth"
([state-management.md](state-management.md) §8).

## 7. Rapid consecutive theme changes

**Verified**: 20 switches in a burst arrived as a strictly increasing set of events,
the last one equal to the final revision; intermediate revisions may be coalesced
away. The rules this implies:

* the daemon never writes two revisions' worth of events to one client at once: at most
  one unsent event per client, newest wins;
* a client must apply the **last** state it has and must not replay missing ones: the
  state is idempotent and complete, not a delta;
* a host therefore pushes compiled CSS for the latest revision only. Reading two
  stylesheets for two intermediate revisions would be wasted work the coalescing
  exists to avoid;
* the extension should debounce its own per-tab work rather than serialising every event,
  which is a Phase 17 requirement. Delivered as a pass per tab that absorbs the pushes
  arriving while it runs: the bound Phase 17 measured is **at most one `insertCSS` per
  switch**, not one per burst ([native 0005](decisions/0005-extension-mv3.md) §5).

## 8. Stale CSS removal

The mechanism is unchanged, because it is the part that was measured: the extension
keeps the exact code string it inserted per tab and calls `removeCSS` with the
**identical** string before inserting the next one, in user origin
(Phase 13 §2.4–2.5). The architecture adds only this constraint: on a resync
(`generation` changed, or a fresh `subscribe` after a reconnect), the extension must
treat its record map as empty and clear every tab it can reach before re-injecting,
otherwise a sheet inserted before the daemon was reachable could outlive its record.

## 9. Restricted pages

**Verified** (Phase 13 §2.9): `about:`, `view-source:`, `moz-extension:` and any
non-`http(s)` tab has no host permission and receives no record. Nothing in the new
architecture changes that: the decision stays in the extension, and the daemon has no
concept of a page at all. `browser.theme.update()` still colours the chrome on those
pages, which is what a user expects.

## 10. systemd stop and shutdown order

| event | behaviour |
| --- | --- |
| the first connection | starts the daemon; with `Type=notify` the manager waits for the daemon's `READY=1` before the unit is `active` (**verified**: the unit becomes active only once the daemon is listening) |
| `systemctl --user stop catpuccin-stylus.socket` | the socket unit stops; the daemon is **not** signalled by that stop, and leaves on its own idle exit (**verified**) — a stop never leaves an orphan, and never costs a theme change |
| `systemctl --user stop catpuccin-stylus.service` | the daemon goes; the socket unit stays `active` and starts a fresh daemon on the next connection, with the same generation and revision (**verified**) |
| `SIGTERM` | a clean exit: clients are closed, the state is already on disk, and a socket the daemon bound itself is removed (**verified** in both gates) |
| `SIGHUP` | the policy file is read again and re-sent to every subscriber; an invalid file is refused and the previous policy is kept (**verified**) |
| a crash | the manager does **not** restart the service (`Restart=no`); the socket unit still holds the listener and starts the next daemon on the next connection (designed; the socket re-activation itself is verified) |
| session logout / `$XDG_RUNTIME_DIR` removal | the socket and the daemon go away with the runtime directory; the state file is in `$XDG_STATE_HOME` and survives (that is the point of the split) |
| reboot | the state file survives; the first client after login activates a daemon and gets the same revision and generation |

A **required** service unit is deliberately avoided: with `WantedBy=default.target` and
no client at boot, the daemon would occupy memory for a service used a few times a
day. Socket activation is what removes the need for that choice.

## 11. Upgrade

| what changes | how it takes effect |
| --- | --- |
| new compiled CSS / new adapters | the installer rewrites `generated/`; the next `state` event (or the next `subscribe`) makes the host read the new files — no daemon restart needed |
| a new binary | in flight daemons keep running the old image until they exit; the next activation or request starts the new one (Linux keeps the replaced inode alive) |
| what the manager recorded | the daemon's log reaches the user journal with `MESSAGE`, `PRIORITY` (from the line's syslog prefix) and `_SYSTEMD_USER_UNIT`, so `journalctl --user -u catpuccin-stylus.service PRIORITY=3` works without libsystemd (**verified**) |
| new `config.json` | `systemctl --user reload catpuccin-stylusd` (SIGHUP) re-reads policy without dropping subscribers |
| a new extension version | normal Firefox update; the extension re-subscribes and resyncs (§4) |
| a schema change | `schema` is bumped; an old file is kept aside and the new default is used, with a note (the recovery table in [state-management.md](state-management.md) §5) |

Ordering rule for the installer: write the new CSS and the new binary **before**
restarting the unit, and never rewrite `state.json` (it belongs to the user).
