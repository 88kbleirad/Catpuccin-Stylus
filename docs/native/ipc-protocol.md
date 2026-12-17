# IPC contract, v1

The contract between the three pieces that run on a user's machine: the CLI, the
native messaging host Firefox spawns, and the daemon behind the socket unit. The
contract is exercised end to end by `tools/native/verify-protocol.mjs` — 145 assertions
against the production binary, [evidence](evidence/phase-15/protocol-gate.txt) — and, for
the activation path, by `tools/native/verify-systemd.mjs`. The Phase 14 prototype's own
gates under `native/exp/` produced the original version of this contract
([evidence](evidence/phase-14/architecture-gate.txt), 90 assertions) and stay in the tree
so that evidence remains reproducible.

Scope of this document: §3 of the Phase 14 brief; §8 of the Phase 15 brief. State on disk is
[state-management.md](state-management.md); who may talk to the socket is
[security.md](security.md).

## 1. Transport

| | |
| --- | --- |
| endpoint | `AF_UNIX`, `SOCK_STREAM`, one socket, path `$XDG_RUNTIME_DIR/catpuccin-stylus/control.sock` |
| ownership | the systemd *socket* unit (`catpuccin-stylus.socket`); a fallback daemon binds it itself when there is no user manager |
| mode | socket `0600`, directory `0700` — a property of the unit, asserted in the socket-activation gate |
| framing | newline-delimited JSON: one UTF-8 JSON object per line, `\n`-terminated |
| line cap | 64 KiB per request; longer lines are refused with `bad-request` and the connection is closed |
| concurrency | one request may be in flight per connection; requests are handled in arrival order and mutations are serialised by the daemon |
| peers | every connection is checked against `SO_PEERCRED`; a uid other than the daemon's own is refused |

No TCP listener exists, in either process. Nothing about this contract needs root.

## 2. Envelope

Request (client → daemon):

```json
{"v": 1, "id": "c1", "method": "set-theme", "source": "cli", "params": {"flavor": "latte"}}
```

Response (daemon → client), exactly one per request, same `id`:

```json
{"v": 1, "id": "c1", "ok": true, "result": {"generation": "9f1c…", "revision": 12, "state": {"…": "…"}}}
{"v": 1, "id": "c1", "ok": false, "error": {"code": "unknown-flavor", "message": "unknown flavor \"nord\"; expected one of frappe, latte, macchiato, mocha"}}
```

Event (daemon → subscriber, no `id`, never a reply to anything):

```json
{"v": 1, "event": "state", "source": "cli", "generation": "9f1c…", "revision": 13,
 "state": {"…": "…"}, "policy": {"genericFallback": "opt-in", "experimentalAdapters": "allow"}}
```

**The effective view.** Every result that carries a state (`get-state`, `set-theme`,
`subscribe`, and every `state` event) carries the same four fields: `generation`,
`revision`, `state` and `policy`. `state` is exactly the persisted document, byte for
byte one shape; `policy` sits beside it because it comes from `config.json` and is never
written into the state file. A client must apply the pair: the selection says what to
paint, the policy says what may be painted.

| field | rule |
| --- | --- |
| `v` | required, integer, must equal `1`. Absent or different → `unsupported-version` |
| `id` | required, `[A-Za-z0-9_.:-]{1,64}`. A reply echoes it whenever the envelope was readable — including a version refusal, so a client speaking another version can match the refusal to its call; an unusable `id` is replaced by `""` rather than reflected |
| `method` | required, one of the six below |
| `source` | optional, `cli` / `host` / `system`; recorded in the state's `updatedBy` for the change log. Anything else is stored as `unknown` and never trusted |
| `params` | optional object; a method with no parameters ignores it, a method with parameters validates it |

`error.code` is the contract; `error.message` is for humans and may change.

## 3. Methods

| method | params | result | mutates |
| --- | --- | --- | --- |
| `get-state` | — | `{generation, revision, state}` | no |
| `status` | — | daemon-level facts (below) | no |
| `set-theme` | `{flavor?, accent?, squareUI?, typography?}` — at least one | `{generation, revision, state}` | yes |
| `subscribe` | `{since?, role?, profile?}` | `{generation, revision, resynced, role, state}` then events | optionally `role`/`profile` on the connection |
| `exclude-domain` | `{domain}` | `{generation, revision, exclusions}` | yes |
| `include-domain` | `{domain}` | `{generation, revision, exclusions}` | yes |

`status` answers `{daemon, version, build, protocol, generation, revision, updatedAt,
updatedBy, clients, subscribers, maxClients, uptimeMs, socket, socketActivated,
stateFile, configFile, configLoaded, logLevel, idleExitMs, flavors, accents}`. The
socket it reports is the one it actually serves (an inherited address, not the default
path), `idleExitMs` is the window in force, and `configLoaded` says whether a policy file
was read. It reports counts and paths, never a URL, a profile path or page content.

### 3.1 Why `set-theme` carries the switches

The brief fixes six methods and puts the flavour, the accent, the square-UI switch and
the typography switch in the same state. They are one user decision ("how should the
collection look"), they move in the same revision, and splitting them into a
`set-options` method would create two ways to change one state file. `set-theme` is
therefore a patch over the *appearance group*: absent fields are left alone, and a
patch with no field at all is `invalid-params`. A future release may add methods; the
version field is what makes that safe.

### 3.2 Idempotence

Every accepted mutation advances the revision, including one that sets a value it
already had. That keeps revisions a strict record of what clients were told, and it
makes a repeated command harmless: the client re-applies the state it receives either
way. A client that wants to avoid the write can compare `get-state` first; the daemon
does not do that comparison on its behalf, because "the same value" is a judgement the
caller owns.

## 4. Errors

| code | when |
| --- | --- |
| `bad-request` | the line is not JSON, is not an object, the `id` is missing or malformed, or the line exceeds 64 KiB |
| `unsupported-version` | `v` is absent or is not this daemon's version |
| `unknown-method` | `method` is not one of the six |
| `invalid-params` | `params` do not match the method's schema (a wrong type, an empty patch) |
| `unknown-flavor` | `flavor` is not one of the four the generated palette defines |
| `unknown-accent` | `accent` is not one of the 15 accent colours |
| `not-a-domain` | `domain` is not a lowercase DNS name of at most 253 bytes with 63-byte labels and at least one dot |
| `too-many-clients` | the connection cap (16) is reached; the socket is closed right after |
| `internal` | the state could not be persisted, or the exclusion cap (2048) is reached |

A refused request changes nothing: validation runs before any write, and the gate
asserts that the 18 refused requests of its §2 leave the revision at 0.

## 5. Subscription, resync and coalescing

`subscribe` is how a native messaging host follows the state.

1. The reply carries the **current** state, so a client never has to ask twice. It is
   the "hello" of the new architecture: the Phase 13 host sent
   `{type: "hello", flavor, exclusions}` and got the compiled sheets back; the
   production host sends `subscribe {role: "host", profile, since}` and gets the state
   plus the address to push it to.
2. `resynced` is `true` when the caller must re-apply everything: no `since`, or a
   `since` that is not the current revision. A client that is already at that revision
   may skip the repaint.
3. Afterwards every accepted mutation produces one `state` event per subscriber, with
   a strictly increasing `revision` on that connection. **Intermediate revisions may be
   coalesced away**: the daemon keeps at most one unsent event per client, so a burst
   of 20 switches can arrive as 3 events and the last one is always newest. A client
   must apply the last event it receives and must not assume it saw every intermediate
   state. The gate asserts the ordering and the coalescing explicitly.
4. `generation` changes only when the history was lost (a damaged file, a first run).
   A client compares `(generation, revision)`: a different generation means resync
   unconditionally, even if the revision looks newer.

## 6. Reconnection

| situation | behaviour |
| --- | --- |
| the daemon is not up (no socket) | the client connects, the socket unit starts it; the CLI reports `no running bridge at …` only if there is no unit and no fallback |
| the daemon dies with clients attached | every connection is closed; each client reconnects with a capped backoff and resyncs through `subscribe` |
| the host is up before the daemon | the host retries with the same capped backoff (Phase 13 measured 1 s → 15 s), then resyncs |
| the socket file is stale | a fallback daemon that binds removes a node nobody listens on; the gate covers a SIGKILL left-over |

Retry schedule (host side, inherited from the verified Phase 13 behaviour): start at
1 s, double, cap at 15 s, reset to 1 s on a successful message.

## 7. The two protocols are not the same protocol

The host↔extension channel keeps the Phase 13 command names, because that is the part the
gates proved on a live browser, but since Phase 22 the extension sends no data with them
([decision 0008](decisions/0008-protocol-minimization.md)). Since Phase 16 the host is the
Go binary (`catpuccin-stylus-host`, a name-dispatched symlink to the same executable —
[decision 0004](decisions/0004-native-host.md)); it holds no state and refuses `debug-*`
unless it was started with `--allow-debug`. The host is the translator:

| extension message | daemon call | back to the extension |
| --- | --- | --- |
| `hello` | `subscribe {role: "host", profile, since}` | on the reply: `inject-css` for the current flavour |
| `set-theme {flavor}` | `set-theme {flavor, source: "host"}` | `ack`; the CSS follows as a `state` event |
| `get-state` | `get-state` | `state` |
| `set-exclusion {domain}` | `exclude-domain {domain}` | the `state` event drives a re-push |
| `remove-exclusion {domain}` | `include-domain {domain}` | same |

`hello` is a notification: it says the extension is listening so the host can push the
daemon's state, and it carries no flavour and no exclusion list. The two exclusion commands
are accepted for a terminal or a debug bridge that drives a daemon-side change; the running
extension never sends them, and the host no longer pushes them either — the daemon's whole
exclusion list travels in `inject-css` (below), so a domain the daemon stopped excluding
disappears from the browser without the browser reporting what it held.

The Phase 17 `css-for {flavor, slug}` request is **removed**. It existed because
`scripting.removeCSS` is keyed by the exact bytes that were inserted and a terminated
background context no longer held them; the extension now keeps those bytes in the session
journal it writes before every insert, which survives a suspension. A record whose journal
is missing cannot be removed exactly: the tab keeps the sheet, the badge and the status page
ask for a reload, and no site name is asked of the host. So the extension makes **no
request** of the host at all, and nothing it sends names a site, a flavour or a setting.
[The minimization review](evidence/phase-21/protocol-necessity.md) records the field-level
analysis and [decision 0008](decisions/0008-protocol-minimization.md) the decision.

**An acknowledgement carries the `request` it answers and nothing else.** The host settles
a pending call from that field and reads no other part of the reply (`settle` in
`native/go/internal/host/host.go`), so the extension stopped sending the per-tab decision,
the flavour echo, the extension colours, the exclusion echo and the window count: a tab's
URL is browsing data, and the acknowledgement is not a reason to hand it to another
program. What a pass decided stays in the extension's memory (`lastPass`,
`native/extension/background.js`); the status page reads its own report over
`runtime.onMessage`, which never travels the port, and the browser gates read the pass
through the test assembly as a test-only field
(`native/extension/test/background-test.js`), which the production XPI does not contain.

**Every reply echoes the `request` it answers.** The host's id is the only thing the
extension echoes: an answer is `{type: "ack", request: <id>}`, a refusal is
`{type: "error", request: <id>, reason: <category>}` where the category is a fixed string
rather than interpolated content. The vocabulary the port can actually reach is exactly
three categories — `unknown flavor`, `unknown message type`, `the message failed` (Phase 23
[compliance audit](evidence/phase-23/compliance.md) §2). The handler also has a fourth
literal, `message must be an object`, which the port never reaches: a frame without the
host's request id is ignored as unsolicited, and the in-browser runtime listener answers
only a status request. The detail of a failure stays in the extension's own badge and
status page. The host→extension direction is not minimized the same way: it is the native
application talking to the add-on, and its `error` frames still carry the daemon's text.

**The push carries what the extension needs to decide, not only the sheets**:

```json
{"type": "inject-css", "flavor": "mocha", "generation": "9f1c…", "revision": 12,
 "resynced": false, "exclusions": ["excluded.example"], "covered": ["github.com", "…"],
 "policy": {"genericFallback": "opt-in", "experimentalAdapters": "allow"},
 "adapters": [{"slug": "github.com", "domains": ["github.com"], "status": "supported", "css": "…"}],
 "generic": {"domains": ["example.com"], "css": "…"}}
```

`status` lets the extension refuse an experimental adapter a denying policy should not have
sent; `covered` names every domain the routing table carries, **including the adapters the
policy filtered out**, which is how the generic fallback is refused where a dedicated
adapter exists; `resynced` says the extension has to re-derive what the tabs carry instead
of trusting its own bookkeeping (Phase 17, [decision 0005](decisions/0005-extension-mv3.md));
`exclusions` is the daemon's whole exclusion list, which the extension adopts as its own
copy (Phase 22, [decision 0008](decisions/0008-protocol-minimization.md)).

The daemon never carries a stylesheet: `inject-css` is built by the host from
`native/generated/<flavor>/…`, exactly as the PoC did, so the browser still never
re-implements the compiler. The `debug-*` hooks stay behind
`CATPPUCCIN_STYLUS_DEBUG=1` and are never reachable from the daemon.

## 8. A client state machine

```mermaid
stateDiagram-v2
  [*] --> connecting
  connecting --> live: connect / subscribe
  connecting --> backingOff: error
  backingOff --> connecting: after backoff
  live --> live: state event / apply + ack
  live --> resyncNeeded: reply says resynced
  resyncNeeded --> live: re-apply everything
  live --> backingOff: connection closed
```

The CLI is a two-state subset: connect, one request, print, exit. It never
subscribes unless the user asks for a live view, which keeps `catpuccin-stylus`
usable from a script and from a shell prompt with the same latency.
