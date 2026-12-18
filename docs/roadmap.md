# Roadmap

One phase at a time; each phase ends with `npm run build && npm run check` plus
evidence, and AGENTS.md requires a Vietnamese phase report.

## Phase 25 — AMO unlisted signing, signed installation and publication (done)

Native 0.2.0 was signed through Mozilla's **unlisted** AMO channel after explicit operator
authorization: AMO validated and signed the reproducible candidate (`catpuccin-stylus@local`
0.2.0, add-on `3171836`, signed file `5422049`). The signed artifact keeps the candidate's
identity and payload (five files byte-identical; `manifest.json` is re-serialized by AMO
and compared canonically by the new `tools/native/lib/payload.mjs`), carries Mozilla's
`META-INF/mozilla.rsa` chain, and installs permanently on stock Firefox 162.0.1 and
128.0esr with `signedState: 2`; permanence is proved by the extension surviving a browser
restart because Firefox 128/162 no longer expose `isTemporary` on the add-on wrapper. The
signed installation gate and the release-archive gate each pass 484 assertions on both
browsers, and the release directory passes `native:release-check -- --reproduce` with the
signed input (`reproducible: true`; the published tarballs reproduce from tag
`native-v0.2.0`).

The signed release was published as GitHub Release `native-v0.2.0` from tag `native-v0.2.0`
(commit `6ca3120c…`) on `2026-12-17T18:20:25Z`; its assets match the recorded digests in
`publication.json` and `SHA256SUMS`. The AMO
listing stays unlisted (no public AMO listing). Limitations: arm64 runtime is **NOT
VERIFIED**, signed upgrade is **NOT VERIFIED** (first signed release), Snap/Flatpak and
authenticated website surfaces were not re-tested. Evidence:
[`docs/native/evidence/phase-25/`](native/evidence/phase-25/report.md).

## Phase 23 — final compliance, signing and remote CI (done through Phase 25)

The Phase 21 review's open questions are closed as far as they can be without an account or
an authorization. [The compliance audit](native/evidence/phase-23/compliance.md) reads the
artifact against the current published rules — MDN's `browser_specific_settings`, the
Extension Workshop built-in-consent article, Add-on Policies §6 (including its
native-messaging clause) and the pinned addons-linter rule — and shows that the port
reaches exactly three fixed refusal categories, that no frame echoes a value from an input,
that no packaged file opens a network transport, and that `required: ["none"]` is accurate,
so the Firefox 139-and-earlier consent clause has no subject. Both whitelisted linter
warnings are explained, and Firefox 128 with the declaration present is measured, not
assumed.

The signed path is implemented and every part of it that does not need an AMO artifact is
verified: `native:signature` proves the browser's own installer refuses the reproducible
unsigned candidate on Firefox 162.0 and 128.0esr (so a permanent install is evidence of a
real signature, not of a bypass); `verify-installed.mjs` gains a permanent install mode that
asserts `signedState: 2`, non-temporary installation and payload equality with the
reproducible candidate, repeating the control first; `package-release.mjs` gains
`--signed-xpi/--signed-evidence` and records a Mozilla artifact as `signed: true` while
keeping the unsigned hash as provenance. The push, PR, AMO submission, signing, signed
installation gate and publication were completed in [Phase 25](#phase-25--amo-unlisted-signing-signed-installation-and-publication-done),
and the whole procedure is written out in [the Phase 23 plan](native/evidence/phase-23/plan.md).
No product file changed in this phase.

## Phase 22 — the data-collection declaration and the minimized protocol (done)

The Phase 21 [compliance review](native/evidence/phase-21/compliance.md) and
[protocol necessity audit](native/evidence/phase-21/protocol-necessity.md) left one
question open: what the extension sends the native host, and whether a truthful AMO
declaration can be made while Firefox 128 stays supported. Option C was implemented
([decision 0008](native/decisions/0008-protocol-minimization.md)): `hello` is a bare
notification, `css-for` — the last request that named a tab's flavour and domain — is
removed (the removal bytes come from the session journal written before every insert, and a
record without them keeps the existing reload-request orphan path), and a refusal carries a
fixed category instead of interpolated text. The only frames that cross are `{type}`,
`{type, request}` and `{type, request, reason}`; both `verify-routing` (loading the production
file alone) and `verify-production-extension` assert that against the artifact.

The daemon's exclusion list now travels the other way inside `inject-css` as the whole list,
and the extension replaces its copy with it: the host's mirror and `syncExclusions` are
deleted, yet a domain the daemon stopped excluding still disappears from a profile that held
it, which the Go test and the routing gate both assert. The manifest declares
`"data_collection_permissions": {"required": ["none"]}` with `strict_min_version` 128.0, and
`native/release/config.json` carries both so packaging and verification refuse a drift. The
development pin moved to web-ext 10.10.0, because addons-linter 7.x rejected the declaration
as reserved and 10.x parses it; the only lint diagnostics allowed are the two
version-mismatch warnings a 128.0 minimum produces for a key that exists from 140.

Gates: `go test ./...` and `go vet` (default and `production`); `verify-host` 70,
`verify-routing` 985, `verify-production-extension`, `verify-protocol` 146,
`verify-systemd` 64, `verify-install` 152; the browser suite in one session on Firefox 162
(css 105, theme 15, rapid-switch 32, coverage 31, permissions 22, chrome 125, profiles 28);
the archive installed gate with the new candidate on Firefox 162 and 128.0esr (391
assertions each, full chain and cleanup); `native:package` plus
`native:release-check -- --reproduce` (`reproducible: true`). Evidence:
[`docs/native/evidence/phase-22/`](native/evidence/phase-22/report.md). Signed installation
and AMO submission were later completed in Phase 25; remote CI was not run in Phase 22.

## Phase 19 — Linux installer, uninstaller and `doctor` (done)

The native side stopped being a checkout. `catpuccin-stylus install` resolves the XDG
layout with the daemon's own resolution (`state.ResolvePaths` plus `$XDG_BIN_HOME`),
writes the executable and the `catpuccin-stylus-host` symlink the native messaging
manifest points at (the name is what makes the one binary answer as the host), installs
`flavors.json`, `routing.json`, `generic.json` and every compiled stylesheet under
`$XDG_DATA_HOME`, renders the two shipped unit templates with absolute paths — refusing a
`%h`/`%S`/`%t` left outside a comment, or a service unit whose `ExecStart` no longer says
`daemon --systemd` — registers the host manifest with exactly one allowed extension id,
and drives `chrome install` for the browser's own interface rather than reimplementing
it. Every artifact is entered in `<data>/catpuccin-stylus/install.json` *before* it is
created, so an interrupted run is recovered by the next `install`; a destination the
record does not own is a refusal until `--force`, and the file it replaces is kept as
`<path>.catppuccin-backup-<stamp>Z` and restored by `uninstall`; a symlink inside the
installation's own bases is never followed; a reinstall after a build replaces the files
it wrote and refuses one the user has edited since. A failed first installation leaves
nothing at all, and a failed reinstall gives back the installation it found. `--home DIR`
pins `HOME` and all four XDG bases into one directory and never asks the machine's user
manager for anything unless `--systemd` says so; where no manager is reachable, the units
are installed, the record says they are not active, and `doctor` says **not verified**
rather than pretending.

`catpuccin-stylus uninstall` reverses that record — newest step first, directories
deepest first, each file checked against its recorded SHA256 — stops and disables the
socket before its unit files go, keeps `state.json` and `config.json` because they are
the user's (`--purge` is the explicit authorization), and keeps a file that changed since
the installation with a line saying why. `doctor` now speaks `PASS`/`WARN`/`FAIL`/
`NOT VERIFIED` across the executable, the vocabulary, the record, the XDG paths and their
modes, the manager and both units, the socket, IPC protocol compatibility, the recorded
hashes of every installed data file, the host manifest's `path` and `allowed_extensions`,
the profiles' sheet and preference, the resolved font, and the extension's connection —
which it never reports as verified, because the daemon counts subscribers but cannot see
which process a subscriber is. Decisions:
[native 0007](native/decisions/0007-installation.md).

Gates: the new `tools/native/verify-install.mjs` **152 assertions** (`npm run native:install`,
inside `npm run native:check`) — a clean sandbox, a `--dry-run` that leaves the tree unchanged,
the installation and its record, the installed units verified with `systemd-analyze`, the
installed binary and host link speaking the extension's own frames, socket activation
driven by the installed unit's own `ExecStart` with all four flavours switched over the
socket, state persistence across a daemon restart, idempotence, a refusal that changes
nothing, `--force` with backup and restore, an uninstall that leaves only what was there
before, a failed install that rolls itself back, and the harness's own cleanup on a
successful and on a failing run — plus the Go tests (13 in `internal/install`, 9 in
`internal/systemd`), `npm run native:check` (protocol 146 assertions, systemd 64, host 45)
and the Phase 13–18 live gates unchanged (105 + 15 + 32 + 119 assertions). Evidence:
`docs/native/evidence/phase-19/`.

## Phase 18 — `userChrome.css`, the brief's R13 (done)

The one surface a WebExtension cannot reach — the browser's own interface — is now a file
the installer owns. `native/go/internal/chrome/userChrome.css` is flavour-agnostic by
construction: it redefines the radius tokens the chrome declares about itself (the whole
`*radius*` inventory minus the two circle tokens, so a status dot stays a circle) and puts
the collection's machine-text stack — the list `src/lib/typography.less` declares — on the
surfaces the chrome draws text in. It declares no colour: the palette stays with the
`theme` API, so a flavour chosen at runtime still needs no restart, which the gate
re-measures per flavour with the sheet installed. Every declaration carries `!important`,
and the gate proves why with a *control profile*: the same sheet with every `!important`
stripped squares nothing (26 of the 36 radius tokens the chrome declares keep the browser's
value, `--tab-border-radius` among them) and leaves the document root's font with the
browser. Measurements: `docs/native/evidence/phase-18/measurements.txt`.

`catpuccin-stylus chrome profiles|status|install|rollback|print` discovers profiles from
`profiles.ini` (three Linux roots, `[Install…]` is not a profile, an absent directory is
reported as such), plans before it writes so `--dry-run` and the real run print the same
list, refuses to replace a `userChrome.css` it did not write unless `--force` (keeping that
file byte for byte under `userChrome.css.catppuccin-backup-<timestamp>Z`), records what it
did in `chrome/.catppuccin-stylus.json`, is idempotent, and undoes exactly that on
`rollback` — including the `user.js` it created. The preference Firefox needs goes into a
delimited block of the profile's `user.js` rather than into `prefs.js`, which Firefox
rewrites at shutdown; `doctor` now reports whether a profile carries the sheet and the
preference. Decisions: [native 0006](native/decisions/0006-userchrome.md).

Gates: the new `native/poc/verify-chrome.mjs` **119 assertions** (`npm run native:chrome`,
inside `npm run native:firefox`), the Phase 13–17 gates re-run with the sheet installed in
the profile every live gate uses (`verify-css` 105, `verify-theme` 15, `verify-rapid-switch`
32), `tools/native/verify-profiles.mjs` 24, and `npm run native:check` (Go tests, the
protocol gate, the systemd gate, the host gate's 45 assertions). Evidence:
`docs/native/evidence/phase-18/`.

## Phase 17 — Extension productionization (done)

The browser side is Manifest V3: the background is the **event page** Firefox actually
runs (`extensions.backgroundServiceWorker.enabled` is false and locked in this build, and
the manifest validator refuses a service worker on its own —
[decision 0005](native/decisions/0005-extension-mv3.md)), `tabs.insertCSS`/`executeScript`
became `scripting.insertCSS`/`removeCSS`/`executeScript` with `origin: "USER"` (the user
origin is what keeps a page's own `!important` rule losing — the assertion the Phase 13
gate was written around), and the host permissions moved to `host_permissions`.

Because an event page can be terminated while its stylesheets stay in the pages, the sheet
now carries its own identity in a `:root` custom property and the extension reads it back
after a restart: it **adopts** what the page has instead of inserting a second copy, and it
removes a sheet it did not insert by asking the host for the compiled bytes (`css-for`,
which made the host echo request ids on its replies). A burst of switches is debounced per
tab; a pass that runs with no payload at all — the gap between a suspension and the host's
re-push — does nothing rather than untheming the page; a push that arrives while a tab's
repaint is running joins it, so a burst ends on the
last state and costs at most one `insertCSS` per switch — twelve switches measured 7 to 12
insertions per tab across repeated runs of the same burst; the payload's policy
(`experimentalAdapters`, `genericFallback`) is enforced in the extension as well as in the
host, including the rule that refuses the generic fallback on a domain the routing table
covers; and a failure is visible — a badge with the flavour's own red, and a status page
(`status.html`, opened from the toolbar) that renders the whole report.

Gates: `native/poc/verify-css.mjs` 105, `verify-theme.mjs` 15, the new
`native/poc/verify-rapid-switch.mjs` 32 (a twelve-switch burst, a simulated suspension,
the policy probes, the error surface), `tools/native/verify-profiles.mjs` 24, plus
`npm run native:check` (45 assertions in the host gate). Evidence:
`docs/native/evidence/phase-17/`.

## Phase 16 — Native messaging host parity and cutover (done)

The Firefox-spawned host is now the same Go binary, dispatched by its own name
(`catpuccin-stylus-host`), with stdout reserved for frames, an ordered work queue so the
reader can always deliver the reply a command is waiting for, and a drain on EOF. It owns
nothing: the extension's `set-theme`/exclusion messages become daemon calls, the daemon's
events drive the pushes (exclusions, then the compiled stylesheets, then the chrome), and
the broadcast policy filters `experimental` adapters and the generic fallback here rather
than in the browser. The Phase 13 gates run unchanged against Firefox 162.0 — 15 painted
chrome surfaces and 90 website assertions — and two profiles share one revision, survive a
daemon restart and converge (`docs/native/evidence/phase-16/`). Decisions:
[native 0004](native/decisions/0004-native-host.md).

## Phase 15 — Production Linux daemon and IPC (done)

The Phase 14 architecture, implemented: one static Go binary in `native/go/` with the
daemon, the terminal client, the IPC client library, the state store, the versioned
protocol and the diagnostics; `native/systemd/` carries the socket and service
templates (`SocketMode=0600`, `DirectoryMode=0700`, `RemoveOnStop=yes`, `Type=notify`,
`Restart=no`, and the sandbox directives); logging is a journald stream with the syslog
priority in each line. `npm run native:check` runs 47 Go tests, a 145-assertion protocol
gate over the real binary and CLI, and a 64-assertion systemd gate that creates a
transient unit pair instead of installing anything. The Phase 14 prototype stays frozen
under `native/exp/` as the source of the phase-14 evidence. Decisions:
[native 0003](native/decisions/0003-native-runtime.md); evidence:
`docs/native/evidence/phase-15/`.

## Phase 14 — Linux native architecture (done)

The production architecture behind the Phase 13 bridge: a per-user daemon behind a
systemd user *socket* unit (`catpuccin-stylus.socket`) owns the state file and the
fan-out, a thin Firefox-spawned host translates native-messaging frames, and the
extension keeps the chrome and per-tab work it proved. `docs/native/architecture.md`
holds the option comparison, `ipc-protocol.md` the versioned contract,
`state-management.md` the single source of truth and its atomic write, `security.md`
the boundaries, `lifecycle.md` every start/stop/reconnect path,
[decision 0002](native/decisions/0002-native-architecture.md) the decision, and
[native/implementation-plan.md](native/implementation-plan.md) the plan for Phases
15–21 plus the distribution design. Three experiments under `native/exp/` (109
assertions, `npm run native:check`) establish the claims; the CSS engine, the
adapters and the Phase 13 browser gates are untouched.

## Phase 0 — baseline audit (done)

`docs/audit/baseline.md`, `style-inventory.json`, `risk-register.md`,
`compatibility-matrix.md`, reproducible with `npm run audit:inventory` and gated
by `npm run audit:gate`. The audit corrects several claims of the first
inventory (font/`@font-face` counts, ids 79/80/81's scope, `@var` styles) and
records the x.com/home coverage gap as R-10 — **closed** in phase 9 batch 3
(decision 0012): the gap was id 34's scope, which was not a domain.

## Phase 1 — core architecture (done)

`docs/design/architecture.md` plus decisions 0004–0006: the distribution model
(generated per-site artifacts), the adapter contract and isolation invariants,
and the limits of centralized configuration. The library was split into
`palette` / `semantics` / `square` / `typography` modules, `tools/new-site.mjs`
scaffolds adapters, and `npm run verify:architecture` proves that one flavor and
accent selection reaches every adapter while each artifact stays inside its own
`@-moz-document` scope. The build is deterministic and
`build/baseline.lock.json` freezes the migration reference.

## Foundation (pre-phase 1, done)

Shared palette library, build pipeline, verification harness, and one reference
port (`x.com`, baseline id 74) that proves the pipeline end to end.
See `docs/design/decisions/0001-foundation.md`.

## Phase 2 — palette engine (done)

`src/lib/palette.less` (26 official colours × 4 flavors) plus
`src/lib/semantics.less` (33 roles, an `-rgb` companion per solid role,
`#lib.scheme()`), documented in `docs/design/palette.md` and gated by
`npm run verify:palette`: 4 flavors × 15 accents = 3600 role values, the
color-scheme per flavor, the shipped adapters following the flavor without an
edit, and no colour literal in a shared module other than the palette.
See `docs/design/decisions/0007-palette-engine.md`.

## Phase 3 — square UI engine (done)

`src/lib/square.less` with three routes — zero the site's own radius tokens, reset
`border-radius` (shorthand plus the four logical corners and the control pseudos),
and an escalated variant for sites whose `!important` radius rules fight back —
all behind the collection-wide `squareUI` switch (default on). Documented in
`docs/design/square-ui.md` and gated by `npm run verify:square`: buttons, inputs,
cards, dialogs, menus, message bubbles, scrollbars and pseudo-elements are square
in headless Chromium with byte-identical geometry, hit-testing and click handlers
between the switch states; the documented exception (identity imagery) and the
pinned limitation (an id-selector `!important` radius) are asserted rather than
hidden. See `docs/design/decisions/0008-square-ui.md`.

## Phase 4 — typography engine (done)

`src/lib/typography.less` behind the collection-wide `typography` switch (default
on): code, `kbd`/`samp`, plaintext form controls and code-editing regions get
`Maple Mono NF CN` (family names verified against the v7.9 release files with
`fc-scan`), everyone else keeps the site's font. Documented in
`docs/design/typography.md` — including the OFL-1.1 licensing, the local-install
guide and the fallback stack — and gated by `npm run verify:typography`, which
measures the same page with the font installed *and* with it hidden, so both halves
of the acceptance gate are evidence rather than assumption. See
`docs/design/decisions/0009-typography.md`.

## Phase 6 — testing and validation (done)

`tools/validate.mjs` drives the fixture matrix (four flavors, square/typography
switches, font installed and hidden, desktop/mobile viewports, zoom, dynamic DOM
and SPA navigation, cross-adapter isolation) with controlled baseline-versus-themed
measurements, `tools/benchmark-injection.mjs` measures the stylesheet injection and
recalculation cost, and `docs/testing/validation-report.md` records the results,
the WCAG AA findings and the axes this environment cannot run (Firefox computed
values, authenticated pages). The verification scope and its gaps are stated
explicitly; no authenticated page is claimed.

The migration work inside this phase's slot continues below.

## Consolidation — duplicated ports (queued)

One style per domain, replacing the duplicate sets listed in
`docs/baseline-inventory.md`:

| Order | Domain group | Baseline ids | Notes |
| --- | --- | --- | --- |
| 1 | reddit.com / old.reddit.com | 33, 75, 82 | **done** — `dist/reddit.com.user.less`, see `docs/design/decisions/0002-reddit.md` |
| 2 | tiktok.com | 32, 72, 84 | **done** — `dist/tiktok.com.user.less`, see `docs/design/decisions/0003-tiktok-scoping.md`; the three styles merge, the square policy moves to `#lib.square-hard()` and the port is verified against the live DOM (66 → 0 radiused elements, `docs/evidence/tiktok.com/`) |
| 3 | youtube.com | 70, 79, 80 | **done** — `dist/youtube.com.user.less`, see `docs/design/decisions/0011-youtube.md`; the port carries 80 (winner) + 79 and disposes the disabled 70 as superseded (its selectors are the pre-2026 vocabulary 80 measures as dead), and it is verified live on the home, results and watch pages (190/190 declared tokens taking over, 188/640/648 rounded elements → 0) |
| 4 | mail.google.com / chat.google.com / meet.google.com | 63, 76, 87 | **done** — three adapters, one per product (76 wins in mail, 87 in chat and meet), all `experimental`: the hosts redirect this environment and declare none of the baselines' 192/192/123 token names, see `docs/design/decisions/0019-gmail.md` |
| 5 | facebook.com / messenger.com | 30, 69 | **done** — one adapter, `experimental`: 30 is the winner (122 KiB, the heaviest style of the export), 69's contribution is folded or dropped with a reason per property, and the log-in pages declare none of the baselines' 548/538 names, see `docs/design/decisions/0018-facebook.md` |
| 6 | gemini.google.com | 77 | **done** — one adapter, `partial`, token layer measured live on the logged-out shell (459/459 custom properties the page defines take over, 67/97 rounded elements → 0), see `docs/design/decisions/0016-gemini.md` |
| 7 | chatgpt.com | 57 | **done** — one adapter, `experimental`: the public build replaced the token vocabulary the baseline speaks (0 of 213 names, 122 of 136 selector parts today), so it ships outside the release set; the adapter was recovered onto the live build in phase 10.1 (`docs/design/decisions/0020-chatgpt-recovery.md`, mechanism superseding `0014`) |

Each port must declare `match` domains, keep a `baseline` pointer, and switch to
`themeMode: "auto"` where the site has a light/dark toggle. A port that replaces
several baseline styles for one domain declares `baseline.ids` plus the
`baseline.winner` whose values win on conflict (see `src/sites/reddit.com/`).

Reddit's port shows the two open items a later phase has to revisit: classic
`old.reddit.com` has no verified selectors yet (id 82 left its candidate list
commented out), and id 33's layout preferences ship as opt-in switches.

## Phase 3 — remaining single-site ports (done)

`dictionary.cambridge.org` (56), `vietnamlinuxfamily.net` (67), `github.com` (68)
— batch 1; `senglish.net` (83, 85) — `docs/design/decisions/0010-senglish.md`;
`x.com/home` (34) — batch 3, its scope was not a domain (it applied to nothing)
and the page family is covered by the x.com adapter's `domain("x.com")` scope
(`docs/design/decisions/0012-x-consolidation.md`); and phase 9.4's four:
`chatgpt.com` (57) and `claude.ai` (61) as `experimental` ports, `web.telegram.org`
(65) and `gemini.google.com` (77) as `partial` ones measured live where the site
lets this environment in ([phase 9.4](#phase-94--ai-platforms-and-telegram-web-done)
below).

## Phase 9 — consolidation and the remaining ports

The batches in `docs/audit/migration-coverage.md`:

* **batch 1 (done)** — `dictionary.cambridge.org`, `vietnamlinuxfamily.net`,
  `github.com`;
* **batch 2 (done)** — `youtube.com` (80 + 79, 70 superseded), decisions 0011;
* **batch 3 (done)** — `x.com` (74 + 81, 34 and 62 folded): the port follows
  id 81's native token layers, every declaration of all four styles is accounted
  for by `npm run check` and dispositioned in `docs/audit/x-consolidation.json`,
  id 34's invalid `domains: ["x.com/home"]` scope is replaced by the adapter's
  `domain("x.com")`, and the result is measured live on the landing page and the
  login flow — which needed the gate's new `--user-agent` flag, because x.com
  answers the headless Chromium agent with HTTP 403 while `curl` and a desktop
  agent get 200. Decision 0012 also reviewed the three YouTube validation gaps the
  previous batch left open (scroll-container metric, scope breadth, the generic
  fallback's guard) in `docs/design/decisions/0011-youtube.md` § Follow-up;
* **batch 4 (done)** — `chatgpt.com` (57) and `claude.ai` (61): both ship
  `experimental`, built to `experimental/` and never into the release artifact
  (decisions 0014, 0015, 0013);
* **batch 5 (done)** — `web.telegram.org` (65) and `gemini.google.com` (77): both
  ship `partial` with live evidence for the reachable token layer and the
  account-only surfaces named as unmeasured (decisions 0017, 0016);
* **batch 6 (queued)** — the Gmail (`76 + 63 + 87`) and Facebook
  (`30 + 69`) sets: behind a sign-in wall and an HTTP 400.

## Phase 9.4 — AI platforms and Telegram Web (done)

Four more baseline styles become adapters, and the distribution learns to keep
implementation coverage out of the release set:

* `gemini.google.com` (77, `partial`) — token layer live-verified on the logged-out
  app shell (459/459 custom properties the page itself defines take over; 67
  (mocha) / 97 (latte) rounded elements → 0; the conversation surfaces need an
  account), see `docs/design/decisions/0016-gemini.md`;
* `web.telegram.org` (65, `partial`) — the A client's `--color-*` token remap
  live-verified (`/a` 69/69, 4 rounded elements → 0); `/k` and `/z` use an
  independent token family the baseline never named and are not themed, see
  `docs/design/decisions/0017-telegram.md`;
* `chatgpt.com` (57, `experimental`) and `claude.ai` (61, `experimental`) —
  implementation coverage only (a replaced token vocabulary; an HTTP 403 with a
  Cloudflare challenge), each with a fixture, a declaration-by-declaration
  accounting and its own decision record (0014, 0015);
* the experimental distribution (decision 0013): `experimental/` holds an
  `experimental` adapter's artifact and its own unified style, backup and
  `SHA256SUMS`, `npm run check` holds each directory to its set, and
  `npm run release:check` refuses a style in the wrong one;
* three fixes to `tools/verify-live-rendered.mjs` that the Gemini shell forced —
  the token read falls back to `<body>`, a token declared for several selectors is
  accepted if any declared value is the computed one, and the font-stack assertion
  is skipped for a rich-text editor (which the typography policy leaves alone);
* `docs/audit/risk-register.md` R-13 records the icon-font drop a port inherits
  from the collection's font policy, and R-11 notes which of the blocked styles now
  have ports and which states they carry.

Remaining: nothing from the export — phase 9.5 below completes it.

## Phase 9.5 — Meta and Google Workspace (done)

The last five blocked styles become adapters (all `experimental`, all outside the
release set), the consolidation of every group becomes machine-readable, and the
experimental channel gets its own update path and its own acceptance run:

* `facebook.com` (30 + 69, `experimental`) — the heaviest style of the export
  consolidated with the small one: 1909 declarations dispositioned (1699 carried,
  108 merge-resolved, 102 dropped with a reason), 82 radius tokens through
  `#lib.square-tokens()`, the accent family on `@accent`
  (`docs/design/decisions/0018-facebook.md`);
* `mail.google.com` (76 + 63 + 87), `chat.google.com` (63 + 87) and
  `meet.google.com` (87), all `experimental` — the Gmail lineage split by product
  because the three design systems are not one, with every declaration of the three
  ids either carried or dropped with a reason naming the sibling
  (`docs/design/decisions/0019-gmail.md`);
* `npm run audit:consolidation` — one machine-readable row per declaration of every
  member of every consolidation group (11,123 declarations across x.com,
  youtube.com, gmail.google.com and facebook.com), with the relation to the winner,
  the declaration's class and the outcome; wired into `npm run audit:gate`, and it
  fails when a migrated member's declaration has no outcome;
* the per-channel update URLs and their verification: stable artifacts poll
  `dist/`, experimental ones `experimental/`, `npm run check` validates both
  unified artifacts, and `npm run verify:install --experimental` proves the
  experimental channel end to end (decision 0013, amended);
* `docs/audit/risk-register.md` R-11 now states that every style of the export has
  an adapter and which states they carry; `docs/audit/migration-coverage.md`
  reports 26 migrated, 0 blocked, 0 pending.

Remaining after this phase: nothing from the export. The open work is the quality
of what is there — authenticated evidence by an issue reporter (R-11), the icon-font
drop (R-13), and the phase 4 hygiene list below.

## Phase 10.1 — chatgpt.com recovery (done)

The first adapter whose site was reworked under it becomes a measured theme again:

* `chatgpt.com` (57) — the shell is reachable and was measured, so the port was
  rewritten as a colour layer over the live build's stable hooks and verified in
  mocha and latte (canvas and ink, 83–84 → 0 radiused elements, height unchanged); the
  24 KB token block is gone with the measurement that nothing declares it (0 of 213
  names) and every dropped declaration carries a reason, while the authenticated app
  is named as unmeasured and keeps the adapter `experimental`
  (`docs/design/decisions/0020-chatgpt-recovery.md`);
* the fidelity accounting and the fixture follow the new contract (70 checks), and
  the live gate's Cloudflare caveat (`--user-agent`) is recorded rather than hidden.

Remaining: the authenticated surfaces (R-11) — promotion to `partial` waits for
account-held evidence.

## Phase 8 — maintenance and expansion (done)

One website added end to end (the acceptance proof) plus the workflow that keeps
the collection maintainable:

* `docs/design/adding-a-website.md` — the adapter workflow: metadata contract,
  tokens only, fixture and expectations, live evidence, compatibility state,
  distribution, and what must *not* change;
* **per-adapter tests**: `src/sites/<slug>/tests/{fixture.html,expect.json}` and
  `npm run test:adapter -- <slug>` / `test:adapters`, which also enforce the static
  rule that an adapter never restates a palette value and never sets `font-family`;
* **compatibility states** (`supported` / `partial` / `experimental` /
  `unsupported`) declared in `meta.json`, documented in
  `docs/maintenance/compatibility.md`, and checked by `verify:compatibility`
  against the tree;
* **upstream change detection**: `upstream:snapshot` (live HTML, stylesheets,
  selector/custom-property inventory, HTML markers), `upstream:audit` (obsolete
  tokens hard, missing markers soft, client-rendered shells recorded as such) and
  a weekly `upstream.yml` that opens one issue when the fingerprints move;
* **scheduled regression** (`regression.yml`): adapter tests, fixture matrix, live
  gates and the Stylus install acceptance weekly, one issue on failure;
* **issue intake**: a broken-theme form and a website-request form, plus
  `sanitize-dom` and `docs/maintenance/dom-evidence.md` for authenticated-page
  reports;
* **generic fallback evaluated** (`docs/design/generic-fallback.md`,
  `build/generic.mjs`, `verify:generic`): experimental, outside `dist/`, and refused
  for any domain a dedicated adapter covers, including subdomains;
* **`news.ycombinator.com`** added as the acceptance proof: scaffold → port →
  fixture and expectations → `check` → live gate → `supported` state, with no other
  adapter, no shared module and no gate touched (measured: 5 of 246 visible
  elements keep their own background, page height 1465 → 1468 px).

## Phase 4 — hygiene

* Re-check every `!important` against the "site injects styles after load" rule
  and drop the ones that turn out to be unnecessary.
* Review the square-corner policy per site: replace the universal `*` rule where
  the site's own radius list is exhaustive.
* Publish `dist/` (update URLs) and document installation in `README.md`.
