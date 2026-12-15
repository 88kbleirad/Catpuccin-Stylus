# State management

What the user's selection is, where it lives, how it is written so that no reader ever
sees half of it, and how the extension's own copy relates to it. §2 of the Phase 14
brief. The wire calls named here are specified in [ipc-protocol.md](ipc-protocol.md);
the experiments behind the claims are in `native/exp/`
([evidence](evidence/phase-14/architecture-gate.txt)).

## 1. One source of truth, two readers

| | path | who writes | who reads |
| --- | --- | --- | --- |
| **state** (single source of truth) | `${XDG_STATE_HOME:-~/.local/state}/catpuccin-stylus/state.json` | the daemon only | the daemon, the installer's `doctor`, the user |
| policy | `${XDG_CONFIG_HOME:-~/.config}/catpuccin-stylus/config.json` | the user (hand-edited) | the daemon at start-up and on `SIGHUP` |
| compiled CSS + routing + palette | `${XDG_DATA_HOME:-~/.local/share}/catpuccin-stylus/generated/…` | the installer (a Node build step) | the host |
| the extension's copy | `browser.storage.local` | the extension | the extension |
| the socket | `$XDG_RUNTIME_DIR/catpuccin-stylus/control.sock` | the socket unit / the fallback daemon | CLI and host |

Rules that follow from the table:

* **The daemon is the only writer of `state.json`.** A second writer would need a lock
  and a merge policy; a single writer needs neither, and the revision stays a
  truthful counter.
* **`browser.storage.local` is a cache, not an authority.** It lets the extension paint
  the last known flavour in the split second before the host's `subscribe` reply
  arrives. It is never the answer to "what is the theme": it is overwritten by the
  daemon's reply, and a stale cache can only ever be a brief wrong colour, never a
  wrong durable state.
* **Policy is separate from selection.** `config.json` is a human's decision about what
  the collection may touch; `state.json` is the current choice. They are merged into
  the *effective* state that is broadcast (below), so the extension never has to read
  two files or guess precedence.
* **Compiled CSS is data, not state.** It is replaced wholesale by an installer or an
  update, and it is reproducible from `src/` + `build/` at any time.

## 2. Schema

```json
{
  "schema": 1,
  "generation": "9f1c4a7d2e0b3856",
  "revision": 12,
  "updatedAt": "2026-12-15T03:10:36Z",
  "updatedBy": "cli",
  "theme": { "flavor": "mocha", "accent": "mauve" },
  "ui": { "squareUI": true, "typography": true },
  "exclusions": ["example.com"]
}
```

| field | meaning |
| --- | --- |
| `schema` | the file format. A file with another value is not migrated silently: it is kept aside and the defaults are used, because a wrong guess here would repaint every site |
| `generation` | 16 hex characters, created with the file, stable across clean restarts, **replaced when the history is lost**. Compared before `revision` |
| `revision` | monotonic per generation, +1 per accepted mutation. Never reused, never decremented |
| `updatedAt` / `updatedBy` | RFC 3339 UTC, and the requesting connection's `source` (`cli`, `host`, `system`, or `unknown`). Enough to answer "who changed this an hour ago" without a log file |
| `theme.flavor` | one of the four flavours the generated palette defines |
| `theme.accent` | one of the 15 accent colours, defaulting to `mauve` |
| `ui.squareUI` / `ui.typography` | the two collection-wide switches of `src/lib/square.less` and `src/lib/typography.less`, both default `true` |
| `exclusions` | lowercase DNS names, sorted and deduplicated, at most 2048. A domain excludes it *and* its subdomains, which is the rule `routing.json` already uses |

Defaults, used on first run and after an unusable file: `mocha` + `mauve` +
`squareUI` + `typography`, no exclusions — the collection's documented defaults, not a
new set of them.

## 3. Revision and generation

Two counters, because one is not enough:

* `revision` answers "is this newer than what I applied?" inside one history.
* `generation` answers "is this even the same history?" across a recovery. Without it,
  a state file that was lost and recreated at revision 0 would look *older* than the
  revision 5 a client is holding, and a client comparing only revisions could refuse a
  correct state.

A client therefore keeps `(generation, revision)` and treats a different generation as
"resync unconditionally". Both are asserted in the architecture gate (§4 and §8).

`revision` is *not* a durability counter: it describes what clients were told, not how
many writes hit the disk. A failed write never happens at all: persistence comes first
(§4), and the reply carries the revision that is already on disk.

## 4. Atomic persistence

Write-ahead, never in place:

```text
1. serialize the full next state to `.state-<random>.tmp` in the same directory (0600)
2. fsync the file
3. close it
4. rename() it over state.json        ← the only step a reader can observe
5. fsync the directory                ← the rename survives a power loss
6. only now set the in-memory state and broadcast the event
```

Consequences, all measured by the gate (§3 and §6 of the evidence):

* a reader sees the old file or the new one, never a partial one — a reader loop over
  100 concurrent mutations reported 0 damaged or regressed snapshots;
* an acknowledgement means "it is on disk": the file already carried revision 1 when
  the `set-theme` reply arrived;
* a crash between rename and fsync-of-the-directory can at worst lose the *latest*
  rename, and the file that remains is still a complete older state;
* a failure at any step returns `internal`, changes no memory, and broadcasts nothing.

Ordering rule for consumers: the daemon persists, then broadcasts. A subscriber can
therefore act on an event without asking whether the change is durable.

## 5. Recovery

A file the daemon **cannot read at all** — a permission error, a directory where the
file should be — is fatal: the daemon refuses to start. Starting from defaults there
would overwrite a selection it merely failed to read, which is the one outcome worse than
not starting.

| the file is… | behaviour | evidence |
| --- | --- | --- |
| missing (first run) | defaults, new generation, revision 0 | gate §1 |
| unparseable | kept aside as `state.json.corrupt-<unix>`, defaults, **new generation**, note on stderr | gate §8 |
| a different `schema` | defaults, note on stderr; the file is left in place for the user to inspect | designed; the schema guard is exercised only for the matching case today |
| holding an unknown flavour/accent | that field falls back to its default and the note says so; the rest is kept | designed (the vocabulary check runs on every load) |
| holding duplicate or unsorted exclusions | normalised on load | measured in the Phase 15 Go tests (`TestNormalizeDegradesFieldByField`) |
| unreadable (EACCES, EISDIR) | the start-up fails; nothing is overwritten | measured (`TestStoreDistinguishesMissingFromUnreadable`) |
| valid | used as is, revision continues, generation unchanged | gate §7 |

The rule behind the table: **degrade the smallest unit you can**. A damaged JSON
document loses everything because it cannot be read; one unknown field loses only that
field.

## 6. Policy file

`config.json` is optional and hand-edited; a missing file means the documented
defaults. It is read at start-up and on `SIGHUP`, never per request, so a request can
never be slowed down or steered by a file the user is editing.

A policy file that does not parse, names an unknown field, or leaves a value out of
range **fails the start-up** with the field named
([decision 0003](decisions/0003-native-runtime.md)). Silently falling back to defaults
would ignore an administrator's `experimentalAdapters: deny`, which is a decision about
what may be painted, not a preference. A `SIGHUP` reload that fails keeps the previous
policy and logs why.

```json
{
  "schema": 1,
  "genericFallback": "opt-in",
  "experimentalAdapters": "allow",
  "idleExitMs": 0,
  "maxClients": 16
}
```

| key | values | meaning |
| --- | --- | --- |
| `genericFallback` | `off`, `opt-in` (default) | whether the collection's generic sheet may be applied to a domain no dedicated adapter covers. `off` means a site without an adapter is left alone |
| `experimentalAdapters` | `allow` (default), `deny` | whether `experimental`-state adapters may be served at all. A `deny` here is the policy expression of the distribution boundary the collection already has for `experimental/` |
| `idleExitMs` | integer, `0` = never | how long the daemon waits with no client before exiting. `0` is right for an always-on installation; a positive value is right for a workstation where the daemon should not linger |
| `maxClients` | integer | the connection cap, bounds-checked to 1..64 |

`genericFallback` and `experimentalAdapters` are *merged into the effective state* the
daemon broadcasts, so the browser and the terminal agree by construction:

```text
effective = state.json ⊕ config.json      (policy constrains, it does not select)
```

The adapter's own `status` (`supported` / `partial` / `experimental` / `unsupported`)
already travels in `routing.json`, so `experimentalAdapters: deny` is a filter over a
list the collection generates — not a second list to keep in step.

## 7. XDG paths

| purpose | variable | default | contents |
| --- | --- | --- | --- |
| configuration | `XDG_CONFIG_HOME` | `~/.config` | `config.json` |
| state | `XDG_STATE_HOME` | `~/.local/state` | `state.json` (and its kept-aside damaged copies) |
| data | `XDG_DATA_HOME` | `~/.local/share` | `generated/<flavor>/<slug>.css`, `routing.json`, `flavors.json` |
| runtime | `XDG_RUNTIME_DIR` | `/run/user/<uid>` | `control.sock` |

Rules the implementation follows, and the prototype already does:

* an **unset** `XDG_RUNTIME_DIR` (no session) falls back to a per-uid directory under
  `$TMPDIR` with mode 0700, and says so; a relative path in any XDG variable is
  ignored, as the specification requires;
* created directories get 0700 and are never re-chmodded if they already exist;
* the socket is 0600, the state file 0600, and the state file's temporary sibling is
  created with 0600 by `mkstemp` semantics;
* the daemon's socket override is `CATPPUCCIN_STYLUS_DAEMON_SOCKET`, **not**
  `CATPPUCCIN_STYLUS_SOCKET`: Phase 13 used the latter for the *host's* socket and the
  gates still do, so a production process that read it would dial a browser's debug
  bridge ([decision 0004](decisions/0004-native-host.md));
* nothing is written outside the four rows above except the Firefox locations the
  installer manages ([implementation-plan.md](implementation-plan.md) §4);
* `catpuccin-stylus paths` prints the resolved paths, so a bug report can be answered
  without guessing (the Phase 14 prototype implements the three it uses — runtime,
  socket, state; Phase 15 adds the configuration and data directories).

## 8. Multiple profiles and windows

State is **per user, not per profile**. Consequences to keep in mind:

* two Firefox profiles both receive the same revision and paint the same flavour —
  that is the intended meaning of "one source of truth", and it is why the PoC's
  per-profile `storage.local` had to be demoted to a cache;
* the host reports an opaque, hashed profile identity to `subscribe` so `status` can
  say "two hosts are attached"; the daemon stores nothing about it. A profile *path*
  never leaves the browser — see [security.md](security.md) §6;
* an exclusion is a user decision, so it applies to every profile as well. A
  per-profile exclusion is deliberately not modelled: it would need a second axis in
  the file and a second meaning for "the current state".

## 9. Migration from the Phase 13 PoC

The PoC's durable state lives in each profile's `browser.storage.local`
(`flavor`, `accent`, `exclusions`). A one-shot migration is part of Phase 15/16, not
of this design:

1. the first host to connect sends what it found in storage inside its `subscribe`
   (`origin: "poc-storage"`) and nothing else;
2. the daemon adopts it **only if** `state.json` does not exist yet, and records
   `updatedBy: "migration"`;
3. the extension then forgets it wrote anything: the cache is replaced by the
   daemon's first reply.

If two profiles disagree, the first one to connect wins and the second is overwritten;
that is a real, documented consequence of making the user the unit of state, and it is
strictly better than the PoC's silent per-profile divergence.
