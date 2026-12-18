# Changelog

All notable changes to this distribution are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the version
numbers follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
`package.json` holds the published version and every generated artifact carries it
as `@version` (see [docs/distribution.md](docs/distribution.md)).

## [Unreleased]

The AI-platform, Telegram, Meta and Google Workspace batches: eight more baseline
styles become adapters — two live-verified, six implementation coverage only — and
`experimental` becomes a **distribution boundary**, so an unverified style can no
longer reach the release artifact and each set updates from its own path. The
`chatgpt.com` port was then recovered onto the build the site serves today and its
logged-out shell measured, which leaves its signed-in app — like every other
unverified surface here — named as unmeasured in its `statusNote`.

### Added

- **Native 0.2.0 signed and published (Phase 25).** Mozilla's unlisted AMO channel
  validated and signed the reproducible candidate (`catpuccin-stylus@local` 0.2.0, add-on
  `3171836`, signed file `5422049`); the signed payload equals the candidate (five files
  byte-identical, AMO's re-serialized `manifest.json` canonically equal). The signed XPI
  installed permanently on Firefox 162.0.1 and 128.0esr with `signedState: 2` (484
  assertions each, including the release-archive gate), and the signed release was
  published as GitHub Release `native-v0.2.0` from tag `native-v0.2.0` after post-merge
  CI. `tools/native/lib/payload.mjs` compares payloads canonically, and permanence is
  proved by the extension surviving a browser restart where `isTemporary` is no longer
  exposed. The AMO listing stays unlisted; signed upgrade and arm64 runtime remain
  NOT VERIFIED. See [Phase 25](docs/native/evidence/phase-25/report.md).

- **Phase 23 compliance, signature-enforcement and signed-artifact gates.** A published
  compliance audit of the production XPI
  ([audit](docs/native/evidence/phase-23/compliance.md)): every extension→host frame is
  asserted against the artifact, the port's refusal vocabulary is exactly three fixed
  categories and none echoes a value from an input, no packaged file opens a network
  transport, and `required: ["none"]` is justified against the taxonomy and the
  native-messaging clause of the Add-on Policies. `npm run native:signature` proves the
  browser's own installer refuses the reproducible unsigned candidate (Firefox 162.0 and
  128.0esr, `-5`), `verify-installed.mjs` can install a Mozilla-signed artifact permanently
  and assert `signedState: 2` plus payload equality, and `package-release.mjs` takes
  `--signed-xpi/--signed-evidence` and records a signed artifact distinctly from the
  reproducible unsigned build. Remote CI, the AMO submission, the signed installation
  gate and publication were completed in Phase 25
  ([plan](docs/native/evidence/phase-23/plan.md)).

- **A native release candidate** (Phase 21): `npm run native:package` builds
  `catpuccin-stylus-native-0.2.0-linux-{amd64,arm64}.tar.gz` and an unsigned
  `catpuccin-stylus-native-0.2.0-unsigned.xpi` under `release/native/`, with an
  inventory and `SHA256SUMS`; `native:release-check -- --reproduce` rebuilds the Go
  binaries and the XPI independently and compares every byte. The XPI carries six
  allowlisted files and no debug interface: the harness hooks moved to
  `native/extension/test/`, which the isolated browser runner assembles, and the Go
  host excludes its debug bridge under the `production` build tag. Native **0.2.0**
  is a separate line from the Stylus **1.4.0** artifacts, keeps the frozen ID
  `catpuccin-stylus@local`, and installs from the extracted archive without a
  checkout. Permanent Firefox installation of the unsigned candidate is not
  supported; the unlisted AMO signing in Phase 25 made the signed artifact installable. The
  candidate declares `"data_collection_permissions": {"required": ["none"]}` — truthful
  because the extension sends the native host no data at all (Phase 22) — and keeps
  `strict_min_version` 128.0, so the compatibility contract is unchanged. Read
  [the native release guide](docs/native/release.md), the original
  [compliance review](docs/native/evidence/phase-21/compliance.md) and
  [the signing runbook](docs/native/signing.md).

### Changed

- **The installed unit's sandbox is measured on the platform that will run it** (Phase 24):
  `catpuccin-stylus install` starts one transient probe unit carrying the shipped
  file-system directives and writes them into the service unit only when the manager
  actually applied both mounts — observed in the probe unit's own `/proc/self/mountinfo`
  (a private `/tmp` is its own mount, `ProtectSystem=strict` remounts `/` read-only), not
  inferred from the manager's exit status, which reports success for a unit it leaves
  unconfined. On a platform whose user manager cannot apply them, the unit is written
  without that marked block, and the measured set plus the reason appear in the install
  report, in `install.json` and in `doctor`'s `sandbox` line. `CapabilityBoundingSet=` and
  `AmbientCapabilities=` are gone: a user service already starts with an empty `CapEff`, and
  the capability drop is fatal (`218`, `EXIT_CAPABILITIES`) where unprivileged user
  namespaces are restricted, as Ubuntu 26.04 ships them. The installed gate now probes the
  platform's own user manager beside the delegated one it runs in and asserts the unit it
  installed against the manager that will run it, so a directive the platform refused
  cannot survive in a shipped unit. See [security.md §4](docs/native/security.md) and
  [the Phase 24 evidence](docs/native/evidence/phase-24/report.md).

- Native policy reloads now reach open Firefox tabs even when the selected theme's
  revision is unchanged. The installed runtime gate requires real production systemd
  socket activation, with a disposable delegated manager and private session bus;
  Firefox permission Deny/Allow/revoke is verified through its actual UI. See
  [Phase 20.1](docs/native/evidence/phase-20.1/report.md).
- The native Firefox extension now requests HTTPS access for the collection's own
  adapter and fallback domains, with broader access available only by explicit opt-in.
  Experimental adapters are disabled by default. Existing tabs recover their exact CSS
  removal bytes after a background restart even when the installed stylesheet changed;
  an unrecoverable legacy sheet keeps a visible reload request and blocks another insertion.
- Native acknowledgements no longer carry the per-tab report, the flavour and colour
  echoes, the exclusion echo or the window count: the host settled every call from the
  request id and read nothing else, so the tab's URL was crossing to another process for no
  purpose. The pass stays in the extension and reaches the browser gates only through the
  test assembly, which the production XPI does not contain. See
  [the protocol necessity audit](docs/native/evidence/phase-21/protocol-necessity.md).
- **The extension sends the native host no data at all** (Phase 22). `hello` is now a bare
  notification, the `css-for` request that named a tab's flavour and domain is removed (the
  removal bytes come from the session journal, and a record without them keeps the existing
  reload-request orphan path), and a refusal carries a fixed category instead of
  interpolated text: the only frames that cross are `{type}`, `{type, request}` and
  `{type, request, reason}`. The daemon's whole exclusion list travels the other way inside
  `inject-css` and replaces the extension's copy, so a domain the daemon stopped excluding
  still disappears from the browser. The manifest therefore declares
  `"data_collection_permissions": {"required": ["none"]}` while keeping Firefox 128 support;
  web-ext moved to the exact pin 10.10.0, because addons-linter 7.x rejected the declaration
  as reserved and 10.x parses it (allowing only the two version-mismatch warnings a 128.0
  minimum produces). See [decision 0008](docs/native/decisions/0008-protocol-minimization.md)
  and [the Phase 22 report](docs/native/evidence/phase-22/report.md).

- The chrome gate measures the selected tab's background rather than the first
  `.tab-background` in document order, and the coverage/switch gates inject their
  probes into the test assembly the browser actually loaded. Both made a gate that
  ran after another one fail on state it inherited rather than on a product defect.
- Firefox 128 popup corners are squared, and uninstall restores the effective Firefox
  stylesheet preference even after Firefox persisted it in `prefs.js`. See
  [Phase 20 coverage](docs/native/coverage.md) and
  [verification results](docs/native/evidence/phase-20/report.md).
- **The native side is an installation rather than a checkout** (Phase 19,
  [decision 0007](docs/native/decisions/0007-installation.md)): `catpuccin-stylus install`
  resolves the XDG layout with the daemon's own resolution (`state.ResolvePaths` plus
  `$XDG_BIN_HOME`), installs the executable, the `catpuccin-stylus-host` symlink the
  native messaging manifest points at, `flavors.json`, `routing.json`, `generic.json` and
  every compiled stylesheet under `$XDG_DATA_HOME`, renders the two shipped unit templates
  with absolute paths (a `%h`/`%S`/`%t` left outside a comment is a refusal, and the
  service unit is refused if its `ExecStart` no longer says `daemon --systemd`), writes the
  host manifest with exactly one allowed extension id, and drives `chrome install` for the
  browser's own interface instead of reimplementing it. Everything it creates is entered in
  `<data>/catpuccin-stylus/install.json` *before* it is created, so an interrupted run is
  recovered by the next `install`, a destination it did not write is a refusal until
  `--force` (and the replaced file is kept as `<path>.catppuccin-backup-<stamp>Z` and
  restored by `uninstall`), a symlink inside its own bases is never followed, and a
  reinstall after a build replaces its own untouched files while refusing a file the user
  has edited since. `--home DIR` pins `HOME` and all four XDG bases into one directory and
  never asks the machine's user manager for anything unless `--systemd` says so explicitly.
- `catpuccin-stylus uninstall` reverses that record — newest step first, directories
  deepest first, every file checked against the SHA256 the record lists — and removes only
  what it wrote: `state.json` and `config.json` are the user's and stay (with `--purge` as
  the explicit authorization), and a file changed since the installation is kept with a
  line saying so. Nodes are stopped and disabled before their unit files go.
- `catpuccin-stylus doctor` speaks four statuses — `PASS`, `WARN`, `FAIL` and
  `NOT VERIFIED` — and reports the record, the XDG paths and their permissions, the user
  manager and both unit states, the socket, IPC protocol compatibility, the recorded
  SHA256 of every installed data file, the host manifest's `path`/`allowed_extensions`, the
  profiles' sheet and preference, the resolved font, and the extension's connection. It
  never reports the extension as verified: the daemon counts subscribers but cannot see
  which process a subscriber is, so a manifest on disk is not evidence.
- The native gates register the temporary trees they create with the harness, which removes
  them on the way out (including on failure); the connection-cap test is root-caused rather
  than retried — it wrote to a connection before reading the refusal the daemon writes
  before closing it, so the write raced the close (40 consecutive runs of the single test
  now pass), and it additionally asserts the close and that the refused connection is never
  counted as a client.
- **The browser's own interface is a file the installer owns** (Phase 18,
  [decision 0006](docs/native/decisions/0006-userchrome.md)): `catpuccin-stylus chrome
  install` writes a flavour-agnostic `chrome/userChrome.css` into a profile — the radius
  tokens the chrome declares about itself (36 of them on Firefox 162, 26 non-zero) and the
  collection's machine-text stack on the chrome's text surfaces — and enables
  `toolkit.legacyUserProfileCustomizations.stylesheets` in a delimited block of the
  profile's `user.js`, so `chrome rollback` removes exactly what the install added. The
  sheet declares no colour, so a flavour switch still needs no restart; every declaration
  carries `!important` because a control profile of the same sheet without it squares
  nothing (26 of 26 radius tokens keep the browser's value, `--tab-border-radius` stays
  24px) and leaves the document root's font with the browser
  (`docs/native/evidence/phase-18/measurements.txt`).
- A `userChrome.css` this tool did not write is never overwritten silently: the install
  refuses without `--force`, keeps the file byte for byte under
  `userChrome.css.catppuccin-backup-<timestamp>Z`, and a rollback restores it. `doctor`
  reports per profile whether the sheet and the preference are in place, and every live
  gate now runs with the sheet installed in the profile it uses, so the Phase 13–17 gates
  (105 + 15 + 32 assertions) prove the sheet leaves the page side alone.
- **The browser side is Manifest V3** (Phase 17,
  [decision 0005](docs/native/decisions/0005-extension-mv3.md)): the background is the
  event page this Firefox runs (its `extensions.backgroundServiceWorker.enabled` is false
  and locked, and the manifest validator refuses a service worker on its own),
  `tabs.insertCSS`/`executescript` became `scripting.insertCSS`/`removeCSS` with
  `origin: "USER"` — so a page's own `!important` rule still loses — and the host
  permissions moved to `host_permissions` next to the API permissions.
- A stylesheet now carries its own identity in a `:root` custom property
  (`--catppuccin-stylus-sheet: <flavour>/<slug>/<hash8>`), so a background context that was
  suspended **adopts** what the pages already carry instead of inserting a second copy, and
  removes a sheet it did not insert by asking the host for the compiled bytes
  (`css-for`; the host echoes request ids on its replies). A burst of switches is debounced
  per tab — a push that arrives while a tab's repaint is running joins it and costs no
  insertion, and a push that arrives after that pass finished costs its own — so a burst
  ends on the last state and costs at most one `insertCSS` per switch (twelve switches
  measured 7 to 12 insertions per tab across repeated runs of the same burst).
- A pass that runs before the host has re-pushed after a suspension is a **no-op** instead
  of an untheming: it used to read "no payload" as "nothing belongs here", drop the sheet
  it had just adopted from the page through `css-for`, and leave the tab blank until the
  re-push inserted a sheet that had never been gone (measured in the rapid-switch gate: one
  run in ten on a browser that had accumulated fifty tabs, and one sweep inserted for all
  fifty).
- A failure is visible instead of silent: a `browser.action` badge (the flavour's own red)
  and a status page (`status.html`, opened from the toolbar button) showing the flavour,
  the host state, the generation and revision, the policy, the exclusions, the per-tab
  records and the last error. The payload's policy (`experimentalAdapters`,
  `genericFallback`) is enforced in the extension as well as in the host, including the
  rule that refuses the generic fallback on any domain the routing table covers.
- `native/poc/run-firefox.sh` (the Manifest V2 runner) is removed; a new gate,
  `native/poc/verify-rapid-switch.mjs` (32 assertions), covers the burst, the suspension
  recovery, the policy and the error surface, and `npm run native:firefox` runs it with the
  two Phase 13 gates (105 + 15 assertions, unchanged in what they assert).

### Added

- `catpuccin-stylus chrome` — `profiles` (discovery from `profiles.ini`, human and
  `--json`), `status`, `install`, `rollback` and `print`, each with `--profile`, `--name`,
  `--home`, `--dry-run`, `--force` and `--json`; the plan is printed before anything is
  written, and a second `install` on a profile that already carries the sheet is a no-op
  ([decision 0006](docs/native/decisions/0006-userchrome.md)).
- `npm run native:chrome` — `native/poc/verify-chrome.mjs`, 119 assertions: the installer's
  lifecycle on a temporary `HOME` (dry run, refusal, byte-identical backup, idempotency,
  rollback, an already-enabled preference, a directory that is not a profile), the sheet's
  identity (the stack `src/lib/typography.less` declares, the bytes the binary embeds, no
  colour), a before/after measurement in Firefox 162 with the `!important` control, and a
  live section where all four flavours switch with the sheet installed while the `theme`
  API paints and the chrome stays square. It joins `npm run native:firefox`.
- `npm run verify:repo-identity` — the repository's coordinates live in one place
  (`build/repo.mjs`) and are checked against the git remote (or
  `GITHUB_REPOSITORY` in CI), then scanned across the sources, the documentation
  and every artifact's metadata; `--online` probes the endpoints and separates the
  paths that are reachable today from the ones a push publishes
  ([decision 0021](docs/design/decisions/0021-repository-identity.md)).
- `npm run verify:evidence-privacy` — every screenshot in the repository and its
  PNG metadata, read back with zbar: a credential-shaped machine-readable payload
  fails, a public link is a note, and a file recorded as redacted must not decode
  its payload again ([decision 0022](docs/design/decisions/0022-evidence-privacy.md)).
- `chatgpt.com` recovered onto the build the site serves today (baseline id 57,
  state `experimental`, [decision 0020](docs/design/decisions/0020-chatgpt-recovery.md)):
  the adapter is no longer a transcription of id 57's token block — 0 of its 213
  custom-property names is declared by the 863 of the two bundles the browser
  loads (758 KB of CSS text) and 122 of its 136 selector parts match nothing — but
  a colour layer over the live build's stable hooks. Live-verified by
  `npm run verify:live:rendered` on the logged-out home in mocha and latte: the
  flavor's canvas and ink paint `html`/`body`, the 83–84 elements with a radius go
  to 0, the textarea takes the Maple stack and the page height is unchanged
  (`docs/evidence/chatgpt.com/live-rendered.json`, two screenshots). `npm run
  check` accounts for every declaration of id 57 (12 carried, 26 palette copies,
  213 dropped with a reason, 0 unexplained) and the fixture was rewritten for the
  new contract (70 checks, 35 per flavor). Unmeasured and named as such: the
  authenticated app, the popovers' hover/focus states, and a vacuous 0/0
  token-takeover assertion (the port declares no hex-valued custom property the
  page also defines). The gate needs `--user-agent`; the headless agent is served
  the Cloudflare interstitial instead of the page.
- `gemini.google.com` adapter (baseline id 77, state `partial`): the
  `--gem-sys-color--*` design-token layer, the Material (`--mat-*`), `--mdc-*`,
  `--gm3-*`, `--lumi-*`, `--bard-*` and `--gem-*` families, the app frame, the
  composer shell and the code/table surfaces, with 107 `rgba()` tints mapped to
  `fade()` of the palette step and the `.gradient-strip` rainbow written as palette
  stops. Live-verified by `npm run verify:live:rendered` on the logged-out app
  shell in mocha and latte: **459/459** custom properties the page itself defines
  take the port's value, **67 (mocha) / 97 (latte)** rounded elements go to 0, page
  height unchanged (`docs/evidence/gemini.google.com/live-rendered.json`). The
  conversation surfaces need an account and are named as unmeasured
  ([decision 0016](docs/design/decisions/0016-gemini.md)).
- `web.telegram.org` adapter (baseline id 65, state `partial`): Telegram Web A's
  `--color-*` token layer with its `R, G, B` companions, the accent ladder derived
  from `@accent` (largest channel delta 2/255 against the baseline's hand-mixed
  values) and the 21-colour peer family. Live-verified on the logged-out shells:
  `/a` **69/69** custom properties the page itself defines take over, 4 rounded
  elements → 0; `/k` and `/z` use an independent token family the baseline never
  named and are not themed (0/0 tokens, 12 rounded elements → 0 from the engine)
  (`docs/evidence/web.telegram.org/live-rendered.json`,
  [decision 0017](docs/design/decisions/0017-telegram.md)).
- `chatgpt.com` adapter (baseline id 57, state `experimental`): the theme-shell
  token block, the `--app-color-*` / `--color-surface-*` / `--color-token-*`
  families and the "ADD-ON PATCH" widget rules, with `@accent` and
  `defaultAccent: "mauve"` reproducing the baseline byte for byte. The public build
  no longer speaks the baseline vocabulary (0 of its 213 token names, 14 of its 159
  selector parts), so the adapter is implementation coverage with its own fixture
  and ships outside the release set
  ([decision 0014](docs/design/decisions/0014-chatgpt.md)).
- `claude.ai` adapter (baseline id 61, both `claude.ai` and `claude.com`, state
  `experimental`): Claude's `cds` system — a 35-step × 9-hue primitive ramp
  generated from the palette, the `H S% L%` semantic triplets, the component rules
  and the code-block surfaces. `claude.ai` answers HTTP 403 with a Cloudflare
  challenge and `claude.com` declares none of the baseline's 748 token names, so
  the adapter is implementation coverage and ships outside the release set
  ([decision 0015](docs/design/decisions/0015-claude.md)).
- The experimental distribution ([decision
  0013](docs/design/decisions/0013-experimental-distribution.md)): `npm run build`
  routes a `status: "experimental"` adapter to `experimental/<slug>.user.less` and
  derives `experimental/catppuccin-experimental.user.css`,
  `experimental/stylus-backup.json` and `experimental/SHA256SUMS` from exactly that
  set. `npm run check` holds each directory to its adapter set and the release
  artifact to its stable adapters; `npm run release:check` refuses a style in the
  wrong set. `experimental/` is generated (gitignored), `dist/` stays the published
  set.
- Per-adapter fixtures and expectations for the four ports (50 checks for
  chatgpt.com, 82 for claude.ai, 88 for web.telegram.org, 60 for gemini.google.com;
  both flavors by default). Each also passes a four-flavor run
  (`node tools/test-adapter.mjs <slug> --flavor latte,frappe,macchiato,mocha`:
  100 / 164 / 120 / 176 checks).
- `docs/evidence/{chatgpt.com,claude.ai,gemini.google.com,web.telegram.org}/`:
  access probes (the StyleX vocabulary, the Cloudflare challenge, the logged-out
  shells), the stylesheet-level token/selector inventories, the baseline mapping
  reports and the two live-injection runs.
- `docs/audit/risk-register.md` R-13: a port that drops a site's icon-font
  declarations can render a ligature name as text (Gemini's five families).
- `facebook.com` adapter (baseline ids 30 + 69, scope facebook.com /
  www.facebook.com / messenger.com, state `experimental`): 30 is the winner (122
  KiB, 72 selector groups) and 69's contribution is folded where it is not a
  smaller value for the same key — ten token names, while its 95 conflicting
  properties are dropped with a reason each. 82 radius tokens go through
  `#lib.square-tokens()`, the winner's `--ct-*` alias layer is kept with palette
  values, the accent family follows `@accent`, and the `R, G, B` triplets, the
  alpha values and `transparent` keep their types. Implementation coverage only:
  the log-in pages render but declare 3 and 0 custom properties, none of the
  baselines' 548/538 names, and `curl` answers HTTP 400
  (`docs/evidence/facebook.com/`).
- `mail.google.com` (ids 76 + 63 + 87, winner 76), `chat.google.com` (63 + 87,
  winner 87) and `meet.google.com` (87) adapters, all `experimental`: the Gmail
  lineage is three products, and each host gets its own adapter because Chat's and
  Meet's design-system layers (`--md-sys-*`, `--mat-sys-*`, `--google-neutral-*`,
  `--mdc-theme-*`) are not Gmail's (`--gm3-sys-color-*`). 63's private `--gm-*`
  palette copy is dropped token by token, the `R, G, B` companions are derived,
  the square policy runs through `#lib.square()`/`#lib.square-hard()` (no Google
  radius *token* exists), the accent follows `@accent` (default `mauve`), and 87's
  search-field/box/type normalisation is left to the site. Every host redirects
  this environment (sign-in or the Workspace marketing page) and declares none of
  the baselines' 192/192/123 names (`docs/evidence/{mail,chat,meet}.google.com/`).
- `npm run audit:consolidation` and its four reports
  (`docs/audit/{x.com,youtube.com,gmail.google.com,facebook.com}-consolidation.json`),
  wired into `npm run audit:gate`: one row per declaration of every member of every
  consolidation group — 11,123 declarations — with its relation to the winner,
  its class and its outcome, so "the winner wins" is a measured, reasoned outcome
  and a loser's declaration is never discarded because the winner lacks it.
- The per-channel update URLs: `build/build.mjs` stamps `dist/…` into a release
  artifact and `experimental/…` into an experimental one, `build/check.mjs`
  requires each artifact to name its own channel and validates **both** unified
  artifacts, `tools/release-check.mjs` asserts the pairing over every style, and
  `npm run verify:install --experimental` verifies the experimental channel end to
  end — install from its own path, its own update path (offer, apply, new code
  served), the flavor switch reaching a page an experimental adapter scopes to, and
  a browser restart (`docs/evidence/install/experimental-report.json`). Decision
  0013 is amended accordingly; the mismatch it had recorded as a limitation is
  closed.

### Changed

- `tools/verify-live-rendered.mjs` measures what the site actually declares:
  the token read falls back from `:root` to `<body>` (Gemini declares its token
  layer on the body, so a root-only read measured 1 token instead of 459); a token
  declared for several selectors with different values is accepted if any of them
  is the computed value (Gemini's composer redeclares
  `--mat-form-field-filled-container-color`; the old read produced 12 false
  mismatches); and the font-stack assertion is skipped with a note when the
  sampled control is a rich-text editor, which the typography policy deliberately
  leaves alone (the collection never fonts those). The evidence files of the 1.4.0
  ports were taken before these changes; their token counts are the root-read
  numbers and remain what they measured then.
- `tools/test-adapter.mjs`: `notEquals` accepts a palette/role token (`@text`,
  `@red`), so a fixture can state "not the pole" without restating a palette value
  — claude.ai's ramp checks use it.
- `tools/verify-square.mjs`: a *zeroed* corner/shape token
  (`--mat-sys-corner-*`, `--mdc-shape-*`, `--lumi-sys-shape--corner-*`) counts as a
  radius declaration, because a design system does not always spell its radius
  tokens with "radius" and `#lib.square-tokens()` is the only route that reaches
  that geometry; the gate still fails on any other change those names could carry.
  Without it, gemini.google.com's 31 shape tokens failed the gate.
- `build/build.mjs` and `tools/release-check.mjs`: `build({ experimentalDir })`
  builds the same two-set split at another root, and the release gate replays both
  sets to prove reproducibility (`experimental/` may hold the generic fallback's
  files, so its `SHA256SUMS` is compared line by line instead of whole-file).
- `docs/maintenance/compatibility.md` §3 and `docs/release-checklist.md`: promoting
  an adapter moves its artifact from `experimental/` to `dist/` on the next build.
- `tools/verify-install.mjs`: a `--experimental` channel mode alongside the release
  and backup modes; the release mode's assertions are unchanged, and the
  experimental one asserts the channel (update URL, block separation, update
  cycle) plus "the style applies", not a measured theme.
- `docs/audit/migration-coverage.md`, `README.md` and the compatibility table:
  26 of 32 styles migrated (was 21), 0 blocked and 0 pending (was 5 and 0), 17
  adapters of which 6 are `experimental`; the four new adapters and the Gmail
  family's split are documented.
- `src/sites/chatgpt.com/meta.json`: its `statusNote` re-measured
  (694 elements, 38 hashed `--x---…` properties, 0 of the baseline's 213 names);
  one run hit a transient Cloudflare interstitial, recorded as such.
- `docs/maintenance/compatibility.md`: the `experimental` row now means "in
  `experimental/`, not in the release artifact"; the evidence table lists the four
  new adapters.
- `docs/audit/migration-coverage.md`: 21 of the 32 baseline styles are migrated
  (was 17), 5 blocked (was 9), 0 pending (was 3); batches 4 and 5 are done and the
  Gmail/Facebook batch is batch 6.
- `README.md`, `docs/distribution.md`, `docs/roadmap.md`, the decision index and
  the architecture's isolation invariants describe the two artifact sets and the
  four new adapters.

### Fixed

- **Typography checks could report an absent font as installed.** CI now provisions
  Maple Mono NF CN v7.9, checks the faces Chromium renders with and without Maple,
  and reserves exact pixel comparisons for the recorded reference environment
  ([decision 0023](docs/design/decisions/0023-typography-reproducibility.md)).
- **Repository URLs named a repository that does not exist.** The artifacts, the
  documentation, the issue templates and the site metadata spelled
  `Catppuccin-Stylus` (the palette's spelling) where the repository is
  `Catpuccin-Stylus` — 313 occurrences in 49 files, so every install and update
  URL was a 404. The coordinates now live in `build/repo.mjs` and
  `npm run verify:repo-identity` checks them from outside the repository
  ([decision 0021](docs/design/decisions/0021-repository-identity.md)).
- **Four committed screenshots carried a Telegram login QR**
  (`docs/evidence/web.telegram.org/live-rendered-{a,k}-{latte,mocha}-mauve-sw1.png`):
  the regions are replaced with opaque pixels, the payloads are recorded as
  SHA-256 prefixes only in `docs/evidence/redactions.json`, every capture is now
  redacted by `tools/lib/redact.mjs` before the file is written, and
  `npm run verify:evidence-privacy` refuses a credential that is readable again
  ([decision 0022](docs/design/decisions/0022-evidence-privacy.md)).
- `tools/lib/cdp.mjs` now registers an `exit` hook that kills the browser it
  spawned: a gate that throws *before* `chrome.close()` — a page that never
  rendered, a failed CDP call — used to leave the headless Chromium instance
  running. Two of them survived the chatgpt.com gate's Cloudflare-interstitial
  failures (measured: `ps` still listed the browsers and their crashpad handlers
  minutes later); the hook closes the browser on the throwing path, and `close()`
  removes the hook so an intentional teardown is unchanged.
- `web.telegram.org`'s `baseline.added` patterns matched the Less source
  (`fade(`, `mix(`, `@`) while `npm run check` compares the *compiled* artifact,
  so 67 legitimate declarations were reported as undeclared; the patterns now name
  the compiled forms (hex, `rgba()`, RGB triplets with fractional channels).
- Experimental artifacts polled the release update path (`…/main/dist/…`), so an
  installed experimental style would have received the release style's updates;
  every artifact now names its own channel's path, and both channels are verified
  by the gates above.
- `claude.ai`'s primitive ramp was emitted with a unitless `mix()` weight, which
  Less reads as a fraction of one percent: every step collapsed onto its anchor
  (`--cds-gray-450` was the ink instead of `@overlay0`). With percentage weights
  (and the arguments in pole → hue order) step 450 is the hue itself and the ladder
  is monotonic in both flavors. The same transcription had lost the commas of
  twelve selector lists (`:root .cds-root …`, `input select textarea`, the two
  focus lists, the `:has()` lists), turning each list into a descendant chain that
  matched nothing; the baseline's lists are restored and the fixture asserts
  `.cds-root`'s values take over.
- `docs/maintenance/compatibility.md`: the generated artifact column named
  `dist/<slug>.user.less` for every state, so an `experimental` adapter's row
  pointed at a file the build never writes; `tools/lib/compatibility.mjs` names the
  set the state ships in (`experimental/<slug>.user.less`), and §4's evidence table
  gains the four phase-9.5 adapters (facebook.com, mail.google.com,
  chat.google.com, meet.google.com).
- `docs/audit/migration-coverage.md`: the Gmail and Facebook consolidation groups
  still read "76 (blocked)" and "30 (blocked)"; both winners are migrated, and the
  table now states each group's measured outcome. The honest-status paragraph named
  two `experimental` ports as if the list were complete; it now names all six.
- `tools/audit/migration.mjs`: the adapters were read in `readdir` order, so an id
  several of them carry (63, 87) mapped to whichever entry came last on that
  machine — the committed inventory or coverage table could disagree with a fresh
  run. The list is sorted by slug and every carrier is named (`carried by the
  chat.google.com, mail.google.com adapters`).

## [1.4.0] - 2026-12-13

The X/Twitter consolidation: the domain's four baseline styles become one adapter,
every declaration of the reviewed style is dispositioned, and the port — which had
been "not live-verifiable here" since phase 1 — is measured on the real site.

### Added

- `x.com` consolidated from baseline ids **34, 62, 74 and 81** (`baseline.ids`,
  winner 81): id 81's native token layers (`--x-*` by role, the Jetfuel
  `--color-*` triplets computed from the flavor's palette, the Tailwind `--tw-*`
  ring/shadow, its own §02b/§02c corrections) as the core, id 74's page-level
  overrides (testids, inline `style=` matchers, atomic classes, media viewer) kept,
  id 62's five extra keys and id 34's two dropped with a reason. Live-verified by
  `npm run verify:live:rendered` on the logged-out landing page and the login flow
  in mocha and latte: **92 of 92 custom properties the page itself defines take
  over**, 13/12 rounded elements go to 0 (12 stay 12 with the switches off), the
  canvas and ink follow the flavor and the page height does not move
  (`docs/evidence/x.com/live-rendered.json`). The adapter's state moves from
  `partial` to `supported`, with the signed-in surfaces named as unmeasured.
- `docs/design/decisions/0012-x-consolidation.md`: the review of all 1,202
  `(selector, property)` keys id 81 adds to id 74, the accent policy that decides
  every 74-vs-81 disagreement, id 34's invalid `domains: ["x.com/home"]` scope, the
  alternatives rejected and the limitations (signed-in surfaces, the flattened ramp
  steps, the marketing subdomains).
- `docs/audit/x-consolidation.json` and `npm run audit:x-consolidation`: one row
  per declaration of the four styles (2,450 rows) with its class (native design
  token, component override, duplicate, cascade conflict, square policy,
  colour-scheme policy), its outcome (folded, taken from another id of the merge,
  superseded by the style's own later correction, adapted with a documented
  decision, not carried with its `baseline.dropped` reason) and the reason id.
  `npm run audit:gate` now fails when the file is stale, when a key matches no
  rule, when a rule matches nothing or when an adaptation has no documented
  decision.
- `tools/lib/palette.mjs`: the shared palette view (what "the same declaration"
  means across a baseline's own colour copy, the modern colour syntax and a port's
  tokens), imported by `build/check.mjs` and the audit tools so they cannot drift.
- `npm run verify:live:rendered` takes `--user-agent` (x.com answers the headless
  Chromium agent with HTTP 403 and the real desktop one with 200 — which is why
  this adapter had no live evidence until now) and `--min-elements` for a page that
  is legitimately sparse (a consent interstitial, a deprecation notice).

### Changed

- `build/check.mjs` resolves a baseline's `--xm-*` palette copy (x.com's) before
  comparing, so a port that writes `@surface0` compares equal to a baseline that
  wrote `var(--xm-surface0)`; the prefix list lives in `tools/lib/palette.mjs`.
- `build/check.mjs` fails on a custom property a port reads and never declares,
  when one of the baseline styles it replaces declared it or when the name belongs
  to a palette copy — the class of bug that had left 235 `var(--ctp-*)` references
  in the YouTube port. Self-tested by injecting two such references into that
  adapter and watching the check fail.
- `tools/verify-live-rendered.mjs` measures the page height on the element that
  actually scrolls (`document.scrollingElement`, plus the deepest inner scroller it
  records) instead of `document.body`, which is 0 on YouTube and one viewport on
  TikTok — the height assertion could not fail on either. The unthemed reading is
  now taken on the same page load as the themed one, after the rendered element
  count holds still, so a lazy-loading page or a virtualised feed no longer
  measures its own churn. The font-stack assertion runs only when the page has a
  textual control, like `verify:live` always did.
- Re-measured with the fixed gate: YouTube home 1,000 → 1,000, results 7,612 →
  7,612, watch 4,658 → 4,658 px, radii 188/1,102/1,047 → 0 and 190/190 tokens taken
  over on each, plus `music.youtube.com` (canvas and tokens apply, radii 1 → 0, no
  layout change); TikTok 78 → 0 with the switches on and 58–76 unchanged with them
  off.
- `docs/audit/risk-register.md`: R-10 (documented coverage the harness does not
  verify) and R-09 (squaring avatars) are closed for x.com with the mitigation that
  was executed; `docs/audit/migration-coverage.md` now reports 17 migrated styles,
  0 pending, 9 blocked.

## [1.3.0] - 2026-12-13

The YouTube consolidation batch: the two enabled styles of the export become one
adapter, the third is measured and disposed, and the port is the first one verified
on three pages of a single website.

### Added

- `youtube.com` adapter (baseline ids 80 + 79, state `supported`): YouTube's own
  token layers (`--yt-sys-color-baseline--*`, the hashed `--t<hex>` family, the
  `--yt-lightsource-*` variables JavaScript writes from the thumbnail palette),
  plus the masthead, search box, cards, watch page, comments, Shorts, live chat and
  the ambient-mode layers. Live-verified by `npm run verify:live:rendered` on the
  home, results and watch pages in mocha and latte: 190/190 declared custom
  properties take over YouTube's own values, 188/640/648 rounded elements go to 0
  (`docs/evidence/youtube.com/live-rendered.json`).
- `docs/design/decisions/0011-youtube.md`: the batch's claim, evidence, mechanism,
  the alternatives rejected (merging id 70, a `regexp()` scope) and its
  limitations (the live-chat and Shorts surfaces are unverified; the scope is wider
  than the baseline's).
- `npm run verify:live:rendered -- --label <prefix>`: one adapter can now ship
  evidence for several pages, because the label keeps the variants from overwriting
  each other and every record names the page it measured.

### Changed

- `tools/port-baseline.mjs` finds palette copies anywhere on a line instead of only
  at the start, and drops the declaration alone: a style that packs several copies
  onto one line (`--ctp-mauve: #cba6f7; --ctp-red: #f38ba8;`) used to lose the
  siblings of the dropped copy and keep hundreds of references to custom properties
  it no longer defined.
- `tools/verify-live-rendered.mjs` samples textual form controls only for the
  font-stack assertion; `input:not([type="hidden"])` picked YouTube's hidden
  `<input type="file">` and asserted the shared stack on a control that keeps the
  browser's font by policy.
- `docs/audit/migration-coverage.md` and `docs/audit/migration-inventory.json`:
  id 70 (disabled, the pre-2026 markup vocabulary) is `superseded` with its 722
  keys absent from the winner measured, and the queue drops from three YouTube
  styles to none.

## [1.2.0] - 2026-12-11

The baseline migration continues: three more styles from the original Stylus
export become dedicated adapters, and the migration itself becomes a checked,
machine-readable inventory.

### Added

- `dictionary.cambridge.org` adapter (baseline id 56, state `supported`): the CDO
  shell, entry, definition and search surfaces. Live-verified on the home and
  dictionary pages — 51 → 0 rounded elements, page height 4712 → 4712 px
  (`docs/evidence/dictionary.cambridge.org/live-report.json`).
- `github.com` adapter (baseline id 68, state `supported`): a GitHub Primer token
  layer (`--bgColor-*`, `--fgColor-*`, `--borderColor-*`, `--button-primary-*`),
  syntax highlighting and the contribution calendar. Live-verified on the
  logged-out home page — 152 → 0 rounded elements, 37 stylesheets fetched with the
  page (`docs/evidence/github.com/live-report.json`).
- `vietnamlinuxfamily.net` adapter (baseline id 67, state `supported`): the site's
  own token layer, its brand accent and the component colours the baseline
  measured on the live app. Live-verified — 246 → 0 rounded elements
  (`docs/evidence/vietnamlinuxfamily.net/live-report.json`).
- `docs/audit/migration-coverage.md` and `docs/audit/migration-inventory.json`: the
  disposition of all 32 baseline styles (migrated / pending / duplicate /
  superseded / blocked / excluded) with the reason and the evidence for each, plus
  the `(selector, property)` diff of every consolidation group against its winner
  (`npm run migration:report`).
- `tools/port-baseline.mjs` (`npm run port:baseline -- <id> --slug <slug>`): the
  transcription step of a port — palette values become tokens, the style's own
  palette-copy layer is dropped, everything the palette cannot express stays
  byte-identical, and the mapping report lands in `docs/evidence/<slug>/`.

### Changed

- `chatgpt.com` stays `experimental` after the recovery: the reachable shell is
  measured but the port's broad hooks (`form`, `dialog`, `pre`, `a`) were not
  measured against the signed-in app, so nothing unverified enters the release set
  ([decision 0020](docs/design/decisions/0020-chatgpt-recovery.md)). Its
  `statusNote`, the compatibility table and the README row now state what the live
  shell proves and what it does not.
- `build/check.mjs` resolves dictionary.cambridge.org's `--ced-*` palette copy and
  compares a baseline that uses the modern colour syntax (`rgb(17 17 27 / 85%)`) in
  the legacy form Less emits (`rgba(17, 17, 27, 0.85)`).
- `tools/test-adapter.mjs` accepts `"equals": "@accent", "alpha": 0.4`, so a
  fixture can state a tinted expectation without repeating a palette value.
- GitHub's accent family and dictionary.cambridge.org's links follow `@accent`;
  both adapters default to the accent their baseline hardcoded (blue and lavender),
  so the default output is byte-identical to the baseline.

## [1.1.0] - 2026-12-11

The maintenance release: a maintenance workflow around the adapters, one new
website, and the checks that keep the collection's two invariants — no duplicated
palette, no adapter interfering with another.

### Added

- `news.ycombinator.com` adapter (`news.ycombinator.com`, state `supported`):
  the beige shell, the orange header bar, the story and comment roles and the
  forms, verified live on the public front page — 5 of 246 visible elements keep
  their own background, page height 1465 → 1468 px
  (`docs/evidence/news.ycombinator.com/live-report.json`).
- Per-adapter tests: `src/sites/<slug>/tests/{fixture.html,expect.json}` and
  `npm run test:adapter -- <slug>` / `npm run test:adapters`, which also enforce the
  static contract that an adapter never restates a palette value and never sets
  `font-family`.
- Compatibility states: `status`/`statusNote` in every `meta.json`,
  `docs/maintenance/compatibility.md`, and `npm run verify:compatibility` so the
  documented table cannot drift from the tree.
- Upstream change detection: `npm run upstream:snapshot` records what each live
  page and its stylesheets contained, `npm run upstream:audit` compares the
  adapters with the committed snapshot, and `.github/workflows/upstream.yml` runs
  both weekly and opens one `upstream-change` issue when the fingerprints move
  (`docs/maintenance/upstream.md`).
- Scheduled regression testing: `.github/workflows/regression.yml` runs the
  adapter tests, the fixture matrix, the live gates and the Stylus install
  acceptance every week, and opens one `regression` issue on failure.
- Issue intake: a broken-theme form and a website-request form, plus
  `npm run sanitize-dom` and `docs/maintenance/dom-evidence.md` for authenticated
  page reports — what to capture, what the sanitizer strips, and what never to send.
- `docs/design/adding-a-website.md`: the adapter workflow end to end.
- An evaluation of generic fallback theming (`docs/design/generic-fallback.md`,
  `build/generic.mjs`, `npm run verify:generic`): experimental, generated outside
  `dist/`, and **refused** for any domain a dedicated adapter covers, including
  subdomains — so a fallback can never fight an adapter.

### Changed

- `npm run new-site` scaffolds `status`, `tests/fixture.html` and
  `tests/expect.json` alongside `meta.json` and `style.less`, and prints the
  workflow above.
- `build/check.mjs` and `tools/lint.mjs` validate the compatibility state; the
  `meta.json` contract no longer requires a `baseline` pointer (a brand-new adapter
  has none) and now requires a `status`.

### Fixed

- The first upstream audit flagged two classes the live Hacker News stylesheet no
  longer defines (`.storylink`, `.navs`) in the new adapter; both were removed
  before release. `.commtext` is kept and reported as a soft finding: it exists on
  comment pages, which the front-page snapshot does not contain.

## [1.0.0] - 2026-12-11

First public distribution: a single installable UserCSS for every supported
website, a matching Stylus backup, and a gate that installs both in a clean
browser profile.

### Added

- `dist/catppuccin.user.css` — one UserCSS for x.com, reddit.com, senglish.net and
  tiktok.com, with the flavor, accent and the two collection-wide switches
  (`squareUI`, `typography`) plus Reddit's two per-site switches.
- `dist/stylus-backup.json` — the same styles as a Stylus export, so one file
  restores the whole collection.
- `dist/SHA256SUMS` — checksums of every published file.
- `reddit.com` adapter (baseline ids 33, 75, 82): Reddit's colour tokens, square
  corners through `#lib.square-tokens()`/`#lib.square-hard()`, and two opt-in
  layout switches, off by default (decision 0002).
- `tiktok.com` adapter (baseline ids 32, 72, 84): the Semi and TUX/UI token layers,
  verified against the live feed — 174 tokens taken over, 0 elements with a radius
  (decision 0003).
- `npm run verify:live:rendered` — a CDP gate for websites that render their DOM
  with JavaScript, and `npm run verify:install` — the acceptance gate that loads
  the real Stylus extension in a clean profile, installs the artifact, changes the
  flavor and verifies the theme and the configuration across a browser restart.
- `.github/workflows/ci.yml` and `.github/workflows/release.yml`: build, lint,
  every gate, and a release that needs an explicit approval.
- `docs/release-checklist.md`, `docs/distribution.md`, this changelog.

Earlier, unreleased development (kept for context, shipped in 1.0.0): the shared
library (`palette`, `semantics`, `square`, `typography`), the build and check
pipeline, the baseline audit, the `x.com` and `senglish.net` adapters, and the
phase 6 validation matrix.

[Unreleased]: https://github.com/88kbleirad/Catpuccin-Stylus/compare/v1.4.0...HEAD
[1.4.0]: https://github.com/88kbleirad/Catpuccin-Stylus/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/88kbleirad/Catpuccin-Stylus/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/88kbleirad/Catpuccin-Stylus/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/88kbleirad/Catpuccin-Stylus/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/88kbleirad/Catpuccin-Stylus/releases/tag/v1.0.0
