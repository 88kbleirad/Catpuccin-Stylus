# Mozilla compliance review — native 0.2.0 candidate

Reviewed files: `native/extension/{manifest.json,background.js,status.js}`,
`native/go/internal/host/{host.go,messages.go}`, `native/go/internal/install/{install.go,layout.go}`,
`native/go/internal/state/store.go`. Candidate under review:
`release/native/catpuccin-stylus-native-0.2.0-unsigned.xpi`, SHA-256
`af1ced2f5d6f7ef98fecac2b26df909b0af4f810ced6b14bbc590f2a549c3cb1`, 6 files, 13,109 bytes.

**Outcome: the candidate cannot be submitted to AMO as it stands.** Three independent
requirements are unmet, and one of them (`§6.1.2`, unused data) is a policy violation
rather than a metadata gap. None of them can be fixed by a manifest edit alone, and every
fix changes product scope or the host protocol, so this review stops at the decision
boundary instead of guessing. Sections below separate what is verified from what is
blocked.

> **Update (Phase 23).** The declaration was audited against the current published rules
> (MDN, the built-in-consent article, Add-on Policies §6 with its native-messaging clause)
> in [the Phase 23 audit](../phase-23/compliance.md): the port reaches exactly three fixed
> refusal categories, no frame echoes an input, no packaged file opens a network transport,
> and the Firefox-139-and-earlier consent clause has no subject. Both whitelisted linter
> warnings are explained there. Signed installation, submission and publication remain
> blocked on an operator authorization.
>
> **Update (Phase 22).** Option C was chosen and implemented; F1–F4 are resolved and
> F5 is fixed. The extension→host frame set is now `{type}`, `{type, request}` and
> `{type, request, reason:<fixed category>}`, the manifest declares
> `"data_collection_permissions": {"required": ["none"]}` with `strict_min_version` 128.0,
> and the daemon's whole exclusion list travels to the extension inside `inject-css`.
> See [decision 0008](../../decisions/0008-protocol-minimization.md) and
> [the Phase 22 report](../phase-22/report.md). `css-for`, the last message that named a
> site, is removed; the one behaviour given up is exact removal for a record whose session
> journal is missing, which is the existing reload-request orphan path. Signed
> installation, AMO submission and publication remain blocked on authorization.

## 1. Primary sources

| Source | Published | Used for |
| --- | --- | --- |
| [Add-on Policies §6](https://extensionworkshop.com/documentation/publish/add-on-policies/) | 2026-12-02 | Definition of transmission, prohibited transmission, consent split |
| [Firefox built-in consent for data collection and transmission](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/) | 2026-12-02 | Taxonomy, `required`/`optional` rules, no-data declaration, Firefox ≤139 behaviour |
| [MDN `browser_specific_settings`](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/browser_specific_settings) | current | Mandatory `data_collection_permissions` for new submissions from 2025-11-03; allowed values per list |

Quoted as the basis of the findings:

- Policies §6: *"For the purposes of this policy, data transmission refers to any data
  that is collected, used, transferred, shared, or handled outside of the add-on or the
  local browser."*
- Policies §6, same section: *"If the add-on uses native messaging, the Add-on Policies
  (including those related to user consent and control) apply to any data sent to the
  native application as well."*
- Policies §6.1.2: *"Transmitting or facilitating the transmission of ancillary
  information (e.g. any data not required for the add-on's functionality as stated in the
  description) is prohibited."*
- Policies §6.2.1: an add-on that uses the built-in experience *"must accurately state the
  data collection practices in the extension manifest, including when it does not collect
  data"*.
- Policies §6.2.2: an add-on compatible with Firefox 139 or earlier, or not using the
  built-in experience, must give the user *"a clear way to control the add-on's data
  transmission immediately after installation"*, contained within the add-on.
- Built-in consent page, taxonomy: `browsingActivity` is *"Information about the websites
  users visit, such as specific URLs, domains, or categories of pages users view"*;
  `technicalAndInteraction` is *"Device and browser info, extension usage and settings
  data, crash and error reports"*, and *"This data permission must be optional"*.
- Built-in consent page, older versions: *"If your extension collects data and a user
  installs it on Firefox for desktop 139 or earlier … it must display a custom data
  collection experience."*
- MDN: `browser_specific_settings.gecko` *"Must be provided with details specified for …
  `data_collection_permissions` for new extension submitted to addons.mozilla.org from
  November 3, 2025."* Its `required` list allows `none` or personal categories only —
  `technicalAndInteraction` appears in the `optional` list alone.

The published date of the two Extension Workshop pages (2026-12-02) is after the
2025-11-03 rule, so both already describe the rule as in force.

## 2. What the candidate actually does

Two components, one machine, no network path:

- The extension talks to the native host over Firefox's native-messaging stdio channel
  (`browser.runtime.connectNative(HOST)`, `HOST = "catpuccin_stylus"`,
  `native/extension/background.js:18,428`). The host is the `catpuccin_stylus` stdio
  program registered in the Native Messaging manifest.
- The host talks to the per-user daemon over a Unix socket. The extension never touches
  that socket.
- No network call exists in either component: the only URL-shaped API in the extension is
  `browser.permissions.contains({ origins: [...] })` (`background.js:190`), and the host
  imports `net` for a Unix `net.DialTimeout` (`native/go/internal/host/debug.go:37`) —
  nothing in the Go tree imports `net/http`. This was re-checked with a repository search
  over `native/extension/*.js|*.html` and `native/go/**/*.go`.

### Data crossing to the native application

Every message below is posted by `background.js` and received by the host process.

| Message | Fields | Code reference |
| --- | --- | --- |
| `hello` | `flavor`, `exclusions[]` | `background.js:465` |
| `css-for` | `flavor`, `slug` (the tab's domain) | `background.js:232` |
| `inject-css` ack | `flavor`, `styles`, `generic`, `resynced`, and `tabs[]` where each entry is `{url, applied, flavor, reason, removed, inserted, adopted, replaced, reloaded}` | `background.js:380-400`, per-tab values built at `background.js:274-300`, posted back at `background.js:457` |
| `set-theme`/`get-state`/`exclusion` acks | `flavor`, `accent`, `colors`, `exclusions[]`, `generation`, `revision`, and `tabs[]` again for exclusion changes (`background.js:411,417`) | `background.js:353-417` |
| `error` | `reason` (free text, e.g. the rejected domain at `background.js:409`) | `background.js:422,460` |

### What stays inside the browser

- The status report (`background.js:100-113`, keys `tabs[].tabId/flavor/slug/bytes/
  inserted/inserts`) is served over `browser.runtime.onMessage` (`background.js:521`) to
  the extension's own status page (`status.js:5-22`). It is not sent to the host.
- The selected flavour, accent and exclusions are persisted with
  `browser.storage.local` (`background.js:19,59-67`) — local browser storage.
- Session storage keeps a sheet identity per tab and, by explicit design, nothing else:
  *"Keep only the current sheet per tab, never URLs or page content"*
  (`background.js:33-35`).

### What the native host does with it

- `state.json` persistence of flavour, accent and exclusions (`state/store.go:195`
  `Save`).
- Journal lines: `"the extension is up", "flavor", flavor` (`host.go:242`) and
  `"applied", "revision", "flavor", "accent", "exclusions"` (count only, `host.go:519-524`).
- **The per-tab reports are never read.** The host has no reference to `tabs`, `url`,
  `applied`, `inserted` or `removed`: acknowledgements only unblock the awaiting caller
  (`host.go:422` `settle`), and their content is discarded. The daemon's `StatusResult`
  (`protocol.go:144-166`) has no per-tab or URL field, so the terminal `status` command
  cannot use them either. Confirmed with a repository search over `native/go/**/*.go`
  excluding tests.

## 3. Findings

**F1 — No declaration, and one is mandatory (blocker).** The packaged manifest carries
`browser_specific_settings.gecko` with only `id` and `strict_min_version`; there is no
`data_collection_permissions` key. Verified on the built XPI:

```
unzip -p catpuccin-stylus-native-0.2.0-unsigned.xpi manifest.json | jq .browser_specific_settings
{"id":"catpuccin-stylus@local","strict_min_version":"128.0"}
```

Per MDN, that key is mandatory for extensions newly submitted from 2025-11-03, so an AMO
submission of this exact artifact is rejected or bounced back before review.

**F2 — `"required": ["none"]` would be false (blocker).** F1 forces a declaration, and
the tempting value is `none` because nothing leaves the machine. Both primary sources
reject that reasoning: transmission is defined as data *"handled outside of the add-on or
the local browser"*, and the policies explicitly extend to *"any data sent to the native
application"*. The extension sends the domain of every tab it styles, its exclusion list,
its flavour/accent and per-tab results to a separate process. A `none` declaration would
be an inaccurate manifest statement under §6.2.1.

**F3 — `technicalAndInteraction` cannot be required (blocker).** The flavour, accent,
extension colours, per-tab applied status and error reasons are *"extension usage and
settings data"* under the taxonomy. That category is allowed only in `optional`, so a
truthful declaration needs `optional: ["technicalAndInteraction"]` — and optional data must not be transmitted without the user's opt-in. Today those fields are sent unconditionally
on every push (`host.go:237-262` pushes, extension answers with the flavour and the tab
reports), with no consent gate anywhere: the extension's permission handling is limited to
host origins — `browser.permissions.contains` for a tab's host (`background.js:190`) and the
status page's `browser.permissions.request({ origins: optional })` (`status.js:96`) — and
`data_collection` appears nowhere in `native/`, `src/` or `tools/`.

**F4 — Firefox ≤139 has no built-in consent, and the manifest supports 128.0
(blocker).** `strict_min_version` is `128.0`, so the add-on *is* compatible with Firefox
139 and earlier, and the built-in consent experience only exists from 140. Policy §6.2.2
therefore requires a consent experience implemented inside the add-on for those users —
*"unmissable"*, single page, separate choices for personal and technical data, with
declining limited to the unavailable data. Official options are to raise
`strict_min_version` to 140, to disable the collection on older versions, or to build that
experience.

**F5 — Unused per-tab reports are transmitted (policy violation) — FIXED.** The `url` field
and the whole per-tab status object crossed to the host and were discarded there (§2).
Policy §6.1.2 prohibits transmitting information not required for the add-on's stated
functionality. The manifest description states the functionality as applying the flavour a
terminal command sends and the collection's compiled stylesheets "to the tabs they match" —
per-tab URLs are not part of it.

Fixed in the change that follows this review: the acknowledgements now carry the request id
alone (`native/extension/background.js:356-400`), which removes the per-tab URLs, the
applied status and its counters, the flavour/accent/colour echoes, the exclusion echo and
the window count, and deletes the two unreachable cases that would have returned a report on
request (`get-state`, `status`). What a pass decided stays in the extension's memory
(`lastPass`) and reaches the browser gates only through the test assembly, which the
production allowlist gate proves is not in the XPI. Re-verified: routing 974, css 105,
theme 15, rapid-switch 32, coverage 31, permissions 22, chrome 125, profiles 28, production
XPI (six files, eleven debug refusals), reproducible rebuild `true`, and the archive
installed on Firefox 162 and 128 with 391 assertions each. The remaining transmission is
`hello {flavor, exclusions}`, `css-for {flavor, slug}` and a refusal reason string; see
[the protocol necessity audit](protocol-necessity.md).

**Verified non-findings.** The extension ID `catpuccin-stylus@local` matches the Native
Messaging allowlist exactly (`install.go:417-423`, `layout.go:33`), the XPI is MV3 with a
frozen ID and no `externally_connectable`, permissions are limited to `theme`,
`nativeMessaging`, `storage`, `scripting`, 23 required HTTPS patterns and one optional
`https://*/*` grant, no `tabs` permission is requested, no credentials or telemetry
endpoint exist, and the host logs no URL. These were re-verified against the packaged
artifact, not against the working tree.

## 4. Options

[The protocol necessity audit](protocol-necessity.md) supersedes this section with the
field-level analysis and a recommendation: removing the two remaining `hello` fields and the
`css-for` request makes `required: ["none"]` truthful without touching the compatibility
contract. The options below remain the record of the review that produced F1-F5. Every option
needs authorization because each changes what the product supports or what the protocol
carries; the per-tab report removal is the only part that was applied.

**A — Ship on Firefox 140+ only.** Set `strict_min_version: "140.0"`, keep `F5` fixed,
and declare the categories honestly. Smallest change, single supported path, built-in
consent covers the install flow, no new UI. Cost: the verified Firefox 128 environment
stops being installable, so the Phase 20.1/21 128 runs become historical compatibility
evidence rather than a supported target.

**B — Keep Firefox 128 support.** Add the in-add-on consent experience (in-add-on page,
persisted opt-out, and honouring it in the host channel) so §6.2.2 is satisfied, fix
`F5`, declare `required: ["browsingActivity"]` with `optional: ["technicalAndInteraction"]`
gated on the user's choice. Keeps both verified environments and the current feature set;
costs a new user-facing surface, new state, new tests, and re-verification of every
browser gate — a feature-sized change this phase is not authorized to make.

**C — Minimal-declaration variant of A or B.** Additionally stop sending settings/diagnostic
data that the host does not need, so the declaration can be `required: ["browsingActivity"]`
with no optional list: drop `flavor` from `hello`/`css-for` where only diagnostics used it,
and keep error text only where the failure surface needs it. Narrower declaration, more
protocol churn, and the taxonomy question ("is the selected flavour technical data?") is
still a reviewer's call — worth asking AMO explicitly if the operator prefers the smallest
declaration.

**Recommendation.** Option **A** plus the `F5` fix and the safe declaration
`{"required": ["browsingActivity"], "optional": ["technicalAndInteraction"]}`, with the
flavour/status fields gated on the optional grant. Firefox 128 and 139 are past their
supported life, the built-in experience is the officially recommended route for new
extensions, and `required: ["browsingActivity"]` is defensible because per-site styling
cannot work without knowing the site. If 128 support is a product requirement, choose **B**
and accept the new UI as required work.

## 5. Exact patch for the recommended option (not applied)

After authorization, `native/extension/manifest.json` gains, inside
`browser_specific_settings.gecko`:

```json
"data_collection_permissions": {
  "required": ["browsingActivity"],
  "optional": ["technicalAndInteraction"]
},
"strict_min_version": "140.0"
```

with `F5` fixed in the same change: remove `url` and the per-tab status object from the
`inject-css` and exclusion acknowledgements (`background.js:380-417`, `274-300`; the
in-browser status report at `background.js:100-113` may keep the tab table, since it never
leaves the browser), and gate the remaining settings/usage fields on
`permissions.getAll().data_collection` containing `technicalAndInteraction`
(`permissions.request({ data_collection: ["technicalAndInteraction"] })` in a user-activated
handler). Then re-run, in this order: `verify-production-extension` (allowlist, ID,
version, canonical ZIP), `verify-routing` and `verify-coverage` (static), the browser gates
(`verify-css`, `verify-rapid-switch`, `verify-permissions`, `verify-chrome`, coverage,
profiles), and the archive installed gate on the supported Firefox. `verify-production-extension`
asserts the manifest against `native/release/config.json`, so the new key and the raised
minimum version need contract assertions there rather than in a gate-only check.

## 6. Release blockers and status

| Item | Status |
| --- | --- |
| Production XPI identity, contents, ID, allowlist, permissions | Verified on the artifact |
| `data_collection_permissions` declaration | **Blocked** — no truthful value is possible without a product decision (F1–F4) |
| Unused per-tab URL transmission | **Defect open** — F5, to fix in the same change |
| AMO submission | Not attempted; requires authorization, credentials and the declaration above |
| Signed XPI, permanent install, signed upgrade | **Blocked** — see [the signing runbook](../../signing.md) |
| Remote CI on the release commit | Not run; no push authorized |

The remaining work is therefore a decision (A, B or C) plus one implementation change with
its verification. The rest of the release candidate — archives, checksums, reproducibility,
installed lifecycle, permissions bootstrap, documentation — is unchanged and still verified
as reported in [the Phase 21 report](report.md).
