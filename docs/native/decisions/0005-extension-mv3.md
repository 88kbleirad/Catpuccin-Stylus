# 0005 — The extension is Manifest V3, written for the background Firefox actually runs

Status: accepted (Phase 17). Implements the extension half of
[implementation-plan.md](../implementation-plan.md) §3, and the R13/R14 work the brief
listed as "the extension becomes installable and robust, not just demonstrable".

## Context

The proof of concept was a Manifest V2 extension with a **persistent background page**:
`browser.tabs.insertCSS`/`removeCSS` per tab, a `chrome.origin` of `"user"` so a page's own
`!important` rule keeps losing, one in-memory map of *tab → the exact CSS that was
inserted*, and no user-visible surface at all (a failure went to stderr, where nobody
reads it).

Three of those do not survive Manifest V3:

* a persistent background does not exist in MV3 — the background becomes an event page
  that Firefox may terminate when it is idle;
* `tabs.insertCSS`/`tabs.removeCSS`/`tabs.executeScript` are Manifest V2 only, so the
  extension has to call `scripting.*`;
* `removeCSS` is keyed by the **bytes** that were inserted: a background context that was
  terminated no longer holds them, while the stylesheet it inserted is still in the page.

The naive migration (insert again, never remove) is worse than the problem: two sheets
carry two flavours, a later removal leaves one behind, and the Phase 13 gates assert
exactly that it does not happen ("after four flavours, one removal leaves nothing
behind", `native/poc/verify-css.mjs`).

## Decisions

1. **The background is the event page, not a service worker.** Firefox 162.0 ships
   `extensions.backgroundServiceWorker.enabled` **false and locked**
   (`greprefs.js`: `pref("extensions.backgroundServiceWorker.enabled", false, locked);`,
   from `modules/libpref/init/all.js`), and its manifest validator refuses a manifest
   whose only background environment is a service worker
   (`Schemas.sys.mjs` → `checkRequiredManifestBackgroundKeys`: *"background.service_worker
   is currently disabled. Add background.scripts."*). `Extension.sys.mjs`'s
   `workerBackground` reads the same pref, so declaring both keys would only be dead
   code. `background.scripts` is what this browser runs, and it is MV3: no `persistent`
   key, no MV2 fallback. Consequence: the background **can** be terminated, which is what
   decisions 3 and 4 answer.

2. **`scripting.insertCSS`/`removeCSS` with `origin: "USER"`.** `scripting.json`
   declares `CSSInjection.origin` (`USER`/`AUTHOR`) and the parent lowercases it before it
   reaches the layout code (`ext-scripting.js`: `options.cssOrigin =
   details.origin.toLowerCase()`), so the user origin — and with it the cascade property
   the Phase 13 gate acquired — is unchanged. `tabs.*` is gone from the extension, and
   `scripting` joins the API permissions; the host permissions moved to their own
   `host_permissions` list, which is what MV3 asks for and what makes the set auditable.

3. **The sheet carries its own identity, and the page is the record.** Every inserted
   sheet gets a trailing `:root{--catppuccin-stylus-sheet:<flavour>/<slug>/<hash8>}` rule.
   A user-origin rule on `:root` outranks any author rule, so a content script can read
   the value back with `getComputedStyle`, and `hash8` is the first 8 hex digits of the
   sheet's SHA-256, so a context that lost its memory learns *which bytes* are in the page
   instead of guessing. The in-memory map stays as the fast path; on a cold map (a fresh
   context, a resync) the extension reads the marker first and **adopts** the sheet
   instead of inserting a second copy.

4. **A sheet the context did not insert is rebuilt, not guessed at.** The extension asks
   the host for it: `css-for {flavor, slug}` → `{type: "css", css}` reads
   (removed in Phase 22 — [decision 0008](0008-protocol-minimization.md); the removal bytes
   now come from the session journal, and a missing one is the orphan reload path)
   `generated/<flavor>/<slug>.css` (no state, no history — the sheet is a pure function of
   the installed collection). The answer is only used when its hash still matches the
   marker in the page; otherwise the extension reports an orphan sheet on the badge
   rather than removing bytes that are not the right ones. This is the one request that
   travels extension → host, so the host now **echoes the request id** on every reply —
   without it the extension cannot tell an answer from an unsolicited message.

5. **A pass with no payload does nothing.** A suspension clears the payload and the record
   map at the same time, and the host re-pushes a moment later (the port reconnect spawns a
   new host, whose first push is a resync). A pass that ran in that gap used to treat "no
   payload" as "nothing belongs here" and *removed* the sheet the page was still showing:
   the record adopted from the page has no bytes, so the removal went through `css-for`,
   and the tab then ended up unthemed until the re-push inserted a sheet that had never
   been gone. Measured in this gate on a browser that had accumulated fifty tabs: one run in
   ten, and in that run one sweep inserted for all fifty of them, every entry reading
   `adoption: "not recovering and no record"`. Reproduced with a bounded in-memory trace of
   the decision path, which is what showed the payload-free sweep and the adoption in the
   same window. The rule is now explicit — `applyToTab` returns before it reads or writes a
   record when `push` is null — and the insert log keeps `recovering` and `adoption` so the
   next occurrence says why.

6. **A burst converges, and the debounce is per tab (`BURST_MS = 120`).** A pass belongs
   to a tab, not to a push: a tab that is already being repainted joins the running pass,
   which reads the *current* payload when it runs. A push a pass absorbs costs no insertion,
   but a push that reaches the tab after the pass finished gets its own pass: twelve switches
   written as fast as the terminal can write them therefore cost **at most** one `insertCSS`
   per switch, not one per tab. Measured over repeated runs of the same burst by
   `native/poc/verify-rapid-switch.mjs`, which prints the count: 7 to 12 insertions for
   twelve switches, one record per tab every time. The gate asserts the ceiling it can prove
   (`inserted <= switches`) rather than an equality the timing decides.

7. **The policy is enforced twice.** The host already filters the payload
   (`experimentalAdapters: deny`, `genericFallback: off`); the payload now also carries
   `policy`, each adapter's `status`, and `covered` — every domain the routing table
   names, whatever the policy did with the adapter — and the extension refuses to paint an
   experimental adapter and refuses the generic fallback on a covered domain itself. The
   `covered` rule is not redundant: the host filters an adapter *out* of the payload and
   cannot see that the fallback would then be the only sheet left for a domain that has a
   dedicated adapter.

8. **A failure is visible.** `browser.action` carries the badge: a failure sets `!` and
   the flavour's own `red` as its background, a push that reaches the tabs clears it, and
   the toolbar button opens `status.html` — the flavour, accent, host state, generation,
   revision, policy, exclusions, the per-tab records and the last error, refreshed once a
   second. The page reports what it rendered in its own `document.title`, which is the one
   surface a process without access to an extension page can read (Firefox refuses
   `scripting` injections into `moz-extension://` pages: the extension cannot hold a host
   permission for its own origin).

## Consequences

* The Phase 13 gates are unchanged in what they assert (105 + 15 assertions, all green on
  MV3); two of their mechanics changed: the probe that used to travel as a code string now
  travels as a content-addressed file (MV3 refuses `eval`/`Function()` in the extension
  *and* in the injected sandbox — measured: *"call to Function() blocked by CSP"*), and
  the exclusion/re-inclusion steps now wait for convergence through `debug-tab-state`
  instead of sleeping.
* `native/poc/run-firefox.sh` (the Manifest V2 runner) is gone: it loaded the same
  directory as the extension, which is MV3 now. `native/host/catpuccin-stylus-host.mjs`
  stays because `native/exp/measure-footprint.mjs` measures it as the Phase 14 baseline;
  nothing else runs it.
* Per-profile behaviour is unchanged: the extension keeps the flavour in
  `storage.local`, and the daemon remains the authority (`set-theme` from the extension is
  a request, not a decision).
* The extension ships the domains it was built for. Phase 19/20 own the full list, the
  installer and the signing; an adapter whose domain is missing from `host_permissions`
  is a sheet the extension cannot insert, and the payload's `covered` list is what makes
  that visible rather than silent.

## Limits, stated rather than hidden

* **`strict_min_version` is a claim, not a measurement.** The manifest declares Firefox
  128 (a supported ESR). Every API the extension calls is ≥ 102 per the compatibility data
  (`scripting.insertCSS`, its `origin`, `scripting.executeScript` with files, MV3 itself
  109+), and the 162.0 schema contains all of them — but **only Firefox 162.0 was
  executed** by the gates, so a 128-specific difference is untested.
* **A sheet inserted by a previous *version* of the collection** cannot be removed by
  name: its bytes are gone. The extension detects it (the marker's hash no longer matches
  the compiled sheet) and reports an orphan sheet on the badge instead of removing the
  wrong bytes; the next navigation replaces it.
* **The status page's DOM is not readable by a gate** (see
  [mv3-evidence.txt](../evidence/phase-17/mv3-evidence.txt) §5), so its rendering is
  asserted through the title it sets from the same report.
* **The `host_permissions` list is the harness's** (github.com, senglish.net,
  example.com). A production build needs every adapter's domains; Phase 19/20 own that
  list, the installer and the signing.

## Alternatives considered

| alternative | why not |
| --- | --- |
| declare `background.service_worker` and keep `scripts` as a fallback | the pref is locked off, so the service worker never runs; `checkRequiredManifestBackgroundKeys` would have refused the manifest if it were the only environment, and `preferred_environment` would only document a path no gate can execute |
| keep `persistent: true` | not a Manifest V3 key; Firefox ignores it, and the page is still an event page |
| re-insert on every push and never remove | the exact failure the Phase 13 gates were written to catch: four flavours would leave four sheets |
| persist *tab → bytes* in `storage.session` instead of the marker | the bytes are up to 120 KB per tab; a durable copy is a quota problem, and it still cannot describe a sheet inserted by a previous *version* of the extension |
| write the probe source into the extension at gate time as a single file | Firefox caches a compiled script by URL, so every probe after the first would run the first probe's code; the gate names each probe file by the digest of its source |
| `userChrome.css` for the tab stylesheets too | the browser UI *is* the Theme API's job (R13); `insertCSS` is the content side, and the two stay separate |

## Verification

`native/poc/verify-css.mjs` (105), `verify-theme.mjs` (15), `verify-rapid-switch.mjs` (32,
new: a twelve-switch burst, a background context that lost its memory, the policy probes,
the error surface) and `tools/native/verify-profiles.mjs` (24) against Firefox 162.0;
`npm run native:check` (Go tests + protocol + systemd + host, 45 assertions);
`npm run build && npm run check && npm run lint`. Evidence:
[docs/native/evidence/phase-17](../evidence/phase-17/), with the Firefox facts above in
[mv3-evidence.txt](../evidence/phase-17/mv3-evidence.txt).
