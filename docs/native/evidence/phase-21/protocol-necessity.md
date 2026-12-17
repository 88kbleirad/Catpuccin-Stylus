# Protocol necessity audit and minimization decision gate

Baseline `1aa327d8f3`. This document answers one question for every field the extension
sends to the native host: is it needed, who reads it, and can the extension decide the same
thing without it. It records the removal that was verified in this change and the protocol
options that need approval before they are implemented.

No manifest, compatibility or consent change was made. The per-tab report — the fields the
compliance review flagged as unused — was removed and re-verified.

## 1. Every extension → native host message

Direction and shape confirmed against `native/extension/background.js` and
`native/go/internal/host/host.go`. The host↔daemon channel is a different protocol
([ipc-protocol.md](../../ipc-protocol.md) §7) and never carries a tab.

| Message | Fields | Data category | Producer | Consumer (production) |
| --- | --- | --- | --- | --- |
| `hello` | `flavor` | extension setting (settings data) | `background.js:443` | host log line only, `host.go:242` |
| `hello` | `exclusions[]` | domains the user chose to exclude | `background.js:443` | host mirror seeded at `host.go:677` (`markReady`), consumed by `syncExclusions` (`host.go:531`) |
| `css-for` | `flavor`, `slug`, `request` | the domain of one tab being repainted | `background.js:237` (`dropSheet`) | `host.go:337` → `sheetFor` reads `generated/<flavor>/<slug>.css` |
| `ack` (`set-theme`) | was `flavor`, `accent`, `colors`, `windows` | settings + usage | `background.js:358` | **none**: `settle` (`host.go:422`) resolves the pending call and the payload is discarded; `host.go:508` ignores it (`if _, err := h.ask(payload)`) |
| `ack` (`inject-css`) | was `flavor`, `tabs[{url, applied, flavor, reason, removed, inserted, adopted, replaced, reloaded}]`, `styles`, `generic`, `resynced` | **browsing activity (URLs)** + usage | `background.js:382` | **none**: same `settle` path |
| `ack` (`set-exclusion`, `remove-exclusion`) | was `exclusions[]`, `tabs[...]` | settings + browsing activity | `background.js:385-398` | **none** |
| `state` (replies to `get-state`) | `flavor`, `accent`, `exclusions`, `colors` | settings | was `background.js:365` | **dead**: the host answers `get-state` itself from the daemon (`host.go:283`) and never forwards it |
| `status` (port) | the whole status report, per-tab `slug` | settings + browsing activity | was `background.js:399` | **dead**: nothing sends `status` over the port; the status page uses `runtime.onMessage` (`background.js:499`), which never travels the port |
| `error` | `reason`, `request` | diagnostic text | `background.js:360,387,400,438` | host journal warning (`host.go:203`) |

### Per-field necessity

**`hello.flavor` — not necessary.** `host.go:242` prints it in one log line and nothing else
reads it. The host knows the flavour from the daemon state it is pushing; the extension's
persisted flavour (`storage.local`, `background.js:19,63`) only matters before the first
push. Local processing replaces the transmission completely.

**`hello.exclusions` — an optimization, not a requirement.** `markReady` seeds the host's
mirror of what the extension already knows so `syncExclusions` does not re-send commands the
extension has applied. Without it the host starts from an empty mirror and re-sends
`set-exclusion` for every current exclusion — idempotent on the extension side
(`background.js:388` builds a set union) — and removes extension-side entries the daemon does
not have, which is what it already does today (`host.go:531-560`). The daemon remains the
source of truth; the domain enforcement itself already happens in the extension
(`hostMatches(state.exclusions, host)`, `background.js:183,209`). Local processing replaces
the transmission at the cost of a few round trips after a reconnect.

**`css-for.flavor`/`slug` — a fallback, and the only request that names a site.** `dropSheet`
(`background.js:232`) reaches this call only when the record has no bytes. The bytes normally
come from the session journal written before every insert (`background.js:301`) and validated
against the page's marker identity (`background.js:269`). What the host returns is a lookup
keyed by name, with no state of its own (`sheetFor`, `host.go:654`).

**Acknowledgement fields — none are read.** This is the finding the compliance review
recorded as F5: `settle` keys on `request` alone and every caller discards the reply. The
per-tab object contains the tab's `url`, which is browsing activity by the taxonomy's own
words, and it was transmitted for no purpose.

**Persistence and logging.** The extension persists `flavor`, `accent` and `exclusions` in
`browser.storage.local` (`background.js:19,59-67`) and one sheet `{identity, code}` per tab
in `browser.storage.session` (`background.js:301`) — both local to the browser and never
transmitted as such. The daemon persists the same three settings in `state.json`
(`state/store.go:195`); the host itself holds no state. The only host log lines that touch
this data are `host.go:242` (`flavor`) and `host.go:519-524` (revision, flavour, accent,
exclusion **count**): no URL and no domain is logged on either side.

## 2. Can matching and exclusion stay inside the extension?

**Yes, and they already do.** The host pushes the routing table and the extension decides:

- `host.go:611` pushes `adapters[{slug, domains, status, css}]`, plus the generic
  `{domains, css}` pair and `covered[]`, with every state change.
- `background.js:204-224` (`codeFor`) matches the tab's own hostname against
  `entry.domains` (`hostMatches`, `background.js:183`), refuses an experimental adapter the
  policy denies, applies the generic fallback only for a host `covered[]` does not claim, and
  refuses a host it holds no permission for (`browser.permissions.contains`,
  `background.js:190`).
- Exclusions are decided the same way, in `background.js:209`.
- The 17-adapter, four-flavour, policy, subdomain, restriction and navigation assertions in
  `tools/native/verify-routing.mjs` (974 assertions) all run against that local decision.

So no browsing data is needed for routing. The only messages that ever named a site were the
per-tab report (now removed) and `css-for` (the remaining item, §4).

## 3. What this change removed (verified)

Production acknowledgements now carry the request id alone, and the per-tab pass stays in the
extension's memory:

| Removed | Was | Replacement |
| --- | --- | --- |
| `tabs[]` including `url`, `applied`, `reason` and the counters | ack for `inject-css`, `set-exclusion`, `remove-exclusion` | `lastPass` (`background.js:46-50`), read by the browser gates through the test assembly and by the routing harness through its own accessor |
| `flavor`, `styles`, `generic`, `resynced` echoes | ack for `inject-css` | nothing: no consumer existed |
| `flavor`, `accent`, `colors`, `windows` | ack for `set-theme` | nothing in production; the test assembly recomputes the window count for the theme gate |
| `exclusions[]` echo | ack for the two exclusion commands | nothing: the host gets the list from the daemon |
| `case "get-state"` | a latent path that would return the exclusions and colours on request | deleted: unreachable and unused |
| `case "status"` | a latent path that would return the per-tab report on request | deleted: unreachable, and it would have named sites |
| the domain echo in the refusal text | `not a domain: ${message.domain}` | `not a domain`: a domain the user typed is not diagnostic material for another process |

The test-only reconstruction lives in `native/extension/test/background-test.js`, which the
production allowlist gate proves is not in the XPI, and `native/poc/verify-routing.mjs` reads
the pass through an accessor exported by its own harness. No gate lost an assertion.

Verified after the change: routing 974, css 105, theme 15, rapid-switch 32, coverage 31,
permissions 22, chrome 125, profiles 28; production XPI gate (six files, canonical ZIP,
eleven debug refusals); reproducible rebuild `true`; archive installed on Firefox 162 and
128, 391 assertions each. One earlier four-gate run lost its browser mid-sequence under load
(the runner's bridge socket disappeared) and the same command then passed twice; it did not
reproduce as an assertion failure and is recorded rather than hidden.

## 4. Options

### Option A — Firefox 140+, declarations

| | |
| --- | --- |
| Protocol changes | none beyond §3; `hello`/`css-for` may stay |
| Manifest | `"required": ["browsingActivity"]`, `"optional": ["technicalAndInteraction"]`, `strict_min_version` `"140.0"` |
| Minimum Firefox | **140** — the built-in consent experience is the only consent mechanism, and it exists from 140 |
| Consent behaviour | built-in: the install prompt lists the required category; the optional technical toggle appears in the prompt, and optional technical data must then be gated on the grant (`permissions.getAll().data_collection`, `permissions.request({data_collection:[...]})`) |
| Compatibility impact | Firefox 128/139 users cannot install; the verified 128 environment becomes historical evidence only |
| Regressions required | manifest assertions in `native/release/config.json` + `verify-production-extension`; a newly built Firefox 140+ environment for the installed gate (none exists here); permission gate re-run |
| Uncertainties | whether the reviewer accepts `browsingActivity` as required; whether gating the flavour/status fields is user-visible behaviour the product wants |

### Option C — minimized protocol, no site data

| | |
| --- | --- |
| Protocol changes | §3, plus `hello {type}` (drop `flavor` and `exclusions`), plus `css-for` removed entirely (extension keeps the journal; the host loses `MessageCSSFor`, `sheetFor`, `safeSegment` and their tests), plus `error` reduced to a fixed category with no interpolated content |
| Manifest | `"required": ["none"]` — truthful only with **all** of the above; the field set that still crosses is `{type:"hello"}`, `{type:"ack", request}` and `{type:"error", request, reason:<category>}` |
| Minimum Firefox | **128.0 unchanged** — nothing is transmitted, so no consent experience is required on any version and policy §6.2.2 never applies |
| Consent behaviour | none needed and none added; Firefox shows the "doesn't collect data" install text from 140 and ignores the key before that |
| Compatibility impact | the browser contract is unchanged; the product loses exact removal in the one recovery case where the session journal is missing (extension updated while a tab kept an older sheet, or the journal was evicted): the tab then reports "orphan stylesheet; reload required" — an already implemented, already verified outcome (`verify-routing` orphan assertions) |
| Regressions required | a frame-level assertion that no extension→host frame carries anything but `type`/`request`/`reason` (record `postMessage` in the routing harness and assert the key set); the suspension case re-run with a cleared journal to assert the orphan path; `host_test.go` and `verify-host.mjs` section 6 updated for the removed request; production XPI gate extended to drive `inject-css` against the modeled browser and assert the reply's key set; both archive installed runs re-run |
| Uncertainties | whether Mozilla reads control frames or a fixed refusal category as "data" at all; whether dropping the host's diagnostics for a refused command is acceptable support-wise |

### Option C+D2 — keep exact removal without naming the site

`css-for {digest}`: the extension sends the 8-hex-digit sheet digest it already carries in
the page marker (`background.js:148-160`) and the host returns the sheet whose digest
matches, scanning `generated/` instead of resolving a name. It is implementable, but it is
**obfuscation rather than elimination**: the digest is computed from a slug-specific public
stylesheet, so a host that holds the same table can still map it back to the site it themes.
It buys the recovery case at the cost of a new protocol shape and a new gate, and it does not
strengthen the declaration. Recorded as available, not recommended.

## 5. Recommendation

**Option C.** It is the only option that removes every field the taxonomy has a category for,
and it does so without touching the compatibility contract or adding a consent experience:
`required: ["none"]` is then a statement about a frame set that carries no category data at
all, rather than an argument about whether a local native application counts. It keeps all
four pillars the product is built on — terminal exclusion management, multi-profile
synchronisation, live switching and persistent configuration — because every one of them is a
host→extension push or a local browser store:

| Pillar | After C | Evidence |
| --- | --- | --- |
| Terminal exclusion management | unchanged: the CLI writes the daemon list, the host pushes it down (`syncExclusions`) | `verify-install`, `verify-css` exclusion assertions |
| Multi-profile synchronisation | unchanged: the daemon is the source of truth for every profile | `verify-profiles` (28 assertions) |
| Live switching | unchanged: `set-theme` + `inject-css` pushes | `verify-theme`, `verify-css`, `verify-rapid-switch` |
| Persistent configuration | unchanged: `storage.local` + daemon `state.json` | `verify-install` restart assertions |

What it costs, stated plainly: the per-tab report leaves the process (done), the flavour and
the exclusion list stop being echoed to the host, and the extension loses the ability to
remove a sheet it has no bytes for in one narrow recovery case, which becomes the existing
reload request. Option A remains the choice if a `browsingActivity` declaration is preferred
over removing `css-for`, and it is the only option that cannot keep Firefox 128.

## 6. Decision gate

| Decision | Status |
| --- | --- |
| Remove unused per-tab URLs and applied-status data | **Done and verified** (Phase 21) |
| Remove the remaining `hello` fields and `css-for`; declare `none` | **Done and verified** (Phase 22, [decision 0008](../../decisions/0008-protocol-minimization.md)) |
| Raise `strict_min_version` to 140.0 (option A) or keep 128.0 (option C) | **Decided: option C** — 128.0 kept |
| Any consent experience | **Not needed** — nothing the add-on collects crosses to the native application |
| AMO submission, signing, publication | **Not attempted** — unchanged from the compliance review |

§3 was implemented in Phase 21 and §4's option C in Phase 22. One correction the
implementation made to §1's field analysis: with `hello.exclusions` gone, the host's mirror
of the extension's list starts empty, so the per-domain reconciliation loop of §1 could no
longer remove an entry the daemon had dropped. The exclusion list therefore travels as a
whole list inside `inject-css` and the extension replaces its copy with it, which preserves
exact reconciliation without either process reporting what the browser held. The manifest,
`css-for` and the host's request handling were removed as §4 described; the remaining state
is recorded in [the Phase 22 report](../phase-22/report.md).
