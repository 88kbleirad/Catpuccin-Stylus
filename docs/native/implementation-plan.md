# Implementation plan, Phases 15–21

§6 and §7 of the Phase 14 brief: the technology decision, the distribution design, and
the sequence that turns the architecture in [architecture.md](architecture.md) into a
product without regressing anything Phase 13 verified. This document is the contract
for the next seven phases; each phase ends with its own gate plus `npm run build &&
npm run check` and a report, as `AGENTS.md` requires.

## 1. Sequencing principles

1. **The gates come first.** Every phase names the command that must go green, and no
   phase may rewrite a Phase 13 gate to make itself pass. `native/poc/verify-css.mjs`
   and `native/poc/verify-theme.mjs` are the definition of "live switching still
   works".
2. **One language at a time.** The native side moves to Go behind the versioned
   protocol; the build stays Node. Nothing is written twice to keep two runtimes alive.
3. **No silent behaviour change.** A change in what the browser does (per-profile
   state, a new permission, a new user-visible message) is documented in
   `CHANGELOG.md` and, where it is a decision, in an ADR under `docs/native/decisions/`.
4. **Every claim has a gate.** A phase that cannot run its gate on this machine says so
   explicitly and leaves the claim marked unverified, as Phase 13 did for
   authenticated surfaces.

## 2. Technology: what runs, and in what language

Measured on this machine (5 runs, `/proc/<pid>/status`;
[footprint.txt](evidence/phase-14/footprint.txt)):

| measurement | Go 1.27 prototype | Node 22 (Phase 13 host) |
| --- | --- | --- |
| resident memory, idle | 4.8 MiB | 44.9 MiB |
| resident memory, one subscriber | 5.1 MiB | not built |
| spawn → socket accepting | 27 ms | 26 ms |
| artifact on disk | 3.6 MiB static binary | 5.9 MiB of JS dependencies, plus a Node runtime |

| work | language | why |
| --- | --- | --- |
| daemon, host, CLI | **Go**, one static binary with subcommands | always-available, tiny, no runtime for the user to install; the standard library covers `AF_UNIX`, JSON, `SO_PEERCRED`, file IO and systemd socket activation (`LISTEN_FDS`/fd 3) |
| compiling adapters and the palette | **Node** (unchanged) | it is the single source of truth for `src/` and `dist/`; moving it would fork the compiler |
| repository gates and tooling | **Node** (unchanged) | same reason |

Rust is not chosen: it buys nothing over Go for stdio + JSON + `AF_UNIX` + file IO
here, and it adds a second toolchain (cargo) plus a build dependency to a repository
whose build is npm. If a future requirement needs memory-safety guarantees Go does not
give (not the case for this workload), it is a two-file change to revisit.

**Arrangement**: `native/go/` (module, `cmd/` + `internal/`), one binary acting as
`catpuccin-stylusd` (`daemon`), `catpuccin-stylus-host` (`host`), and
`catpuccin-stylus` (`set`, `status`, `exclude`, `include`, `flavors`, `paths`,
`doctor`). `native/exp/go`'s prototype is folded into it and then removed.

**Two pieces of generated vocabulary debt to pay off in Phase 15** (both named in
[architecture.md](architecture.md) §5):

1. the 15-colour accent set lives in `native/build/build-css.mjs`; it must move into
   `native/shared/flavors.json` (generated from `palette.less`) so the daemon validates
   against a generated artifact instead of a copy;
2. the `generated/` directory must be *installable*, i.e. the build must be able to
   write it under `$XDG_DATA_HOME` with a manifest of what it installed, so an
   uninstall can remove exactly what it added.

## 3. Phases

### Phase 15 — Native core (Go) — done

Delivered as specified below: `native/go/` (`cmd/catpuccin-stylus` plus
`internal/{client,config,daemon,logging,notify,protocol,state,vocabulary,version}`),
`native/systemd/catpuccin-stylus.{socket,service}`, the accent-vocabulary debt paid by
generating it, 47 Go tests and two gates (`npm run native:check` = unit + protocol +
systemd; 209 assertions). The decisions Phase 15 had to add are in
[decision 0003](decisions/0003-native-runtime.md); the evidence is in
[evidence/phase-15](evidence/phase-15/protocol-gate.txt). Two deviations from the plan
below, both deliberate: the `host` subcommand moves entirely to Phase 16, and the
connection cap / oversize / cross-uid cases were covered by the Go tests and the
protocol gate rather than by a new test-only surface.

* Objective: the three processes of the architecture, with the protocol, the state
  file and the units, implemented and gated — no browser involved yet.
* Deliverables: `native/go/` (daemon, host skeleton, CLI); `native/systemd/`
  `catpuccin-stylus.socket` + `.service` with the properties in
  [security.md](security.md) §3–4; protocol implementation exactly as
  [ipc-protocol.md](ipc-protocol.md) defines it; migration of the accent list and the
  `generated/` install layout (§2); `native/exp/verify-architecture.mjs` promoted to
  `tools/native/verify-protocol.mjs` and pointed at the real binary, joined by a Go
  unit test.
* Gate: `npm run native:check` — the 90 protocol assertions against the product binary,
  plus: cross-uid refusal, the connection cap (`too-many-clients`), the 64 KiB refusal
  path, and the `config.json` policy merge.
* Exit: no assertion in the Phase 14 experiment is lost; the socket mode and
  `RemoveOnStop` come from the shipped unit files.

### Phase 16 — Parity and cutover — done

Delivered: the host is the same Go binary dispatched by its name
([decision 0004](decisions/0004-native-host.md)); the Phase 13 gates (`verify-css.mjs`,
`verify-theme.mjs`) pass **unchanged** against Firefox 162.0 with the Go host (15 + 90
assertions), two Firefox profiles share one revision and converge after a daemon restart
(24 assertions, `tools/native/verify-profiles.mjs`), and the host's stdout discipline is
its own gate (20 assertions, `tools/native/verify-host.mjs`). `native/host/*.mjs` and the
Phase 13 runner were left in place; `native/poc/run-firefox-go.sh` is the new runner and
`install.mjs --host-path` registers either host. Open for Phase 17: the browser lifecycle
of the *test harness* (a `web-ext` browser can outlive a stopped gate — recorded in
[evidence/phase-16/leak-check.txt](evidence/phase-16/leak-check.txt)).

* Objective: the Go host replaces the Node one behind the *same* extension, and the
  Phase 13 live gates pass unchanged.
* Deliverables: `native/go` `host` subcommand (native messaging frames ↔ daemon,
  `inject-css` built from `generated/`); the extension untouched; `native/host/*.mjs`
  moved to `native/poc/` with a note in [decisions/0001](decisions/0001-native-bridge.md).
* Gate: `node native/poc/verify-css.mjs` and `node native/poc/verify-theme.mjs` green
  against the Go host under `native/poc/run-firefox.sh` (Xvfb + a real Firefox), plus
  the two-profile case: two browsers, one daemon, one revision.
* Exit: the live switching behaviour is preserved by the gates that defined it, and the
  PoC is retired from the runtime path.

### Phase 17 — Extension productionization — done

Delivered as specified below, with four deviations, all in
[decision 0005](decisions/0005-extension-mv3.md): **no `background.service_worker`** — this
Firefox ships `extensions.backgroundServiceWorker.enabled` false *and locked*, and its
manifest validator refuses a service worker that is the only background environment, so the
event page is what MV3 means here (`background.scripts`, no `persistent`); the record map
gained a **sheet identity** (`--catppuccin-stylus-sheet`, read back from the page) plus the
host's new **`css-for`** request, because `removeCSS` is keyed by the bytes a terminated
context no longer holds; and the Phase 13 gates' `debug-eval` **transports a file** instead
of a code string, because MV3 refuses `eval`/`Function()` in the extension and in the
injected sandbox. The gates run at 105 (`verify-css.mjs`) + 15 (`verify-theme.mjs`) + 32
(`verify-rapid-switch.mjs`, new) assertions; `native/poc/run-firefox.sh`, the Manifest V2
runner, is gone. The fourth deviation is the last one: the rapid-switch gate asserts **at
most one `insertCSS` per switch** (measured 7 to 12 insertions for twelve switches across
repeated runs) instead of the "one `insertCSS` per tab" this plan asked for, because a
push that arrives after a tab's pass finished gets its own pass — the debounce bounds the
work, it does not make a burst cost a single insertion.

Two defects showed up only when the rapid-switch gate was repeated in one environment, and
both are fixed in it: a pass that ran with **no payload** (the gap between a suspension and
the host's re-push) used to remove the sheet it had just adopted from the page, and a
`scripting` injection whose frame went away answers with a hole rather than a refusal. The
harness's own leftovers — the profile copy web-ext leaves under `$TMPDIR` per browser start,
the daemon the two-profile gate takes with it — are measured in
[evidence/phase-17/leak-check.txt](evidence/phase-17/leak-check.txt) and stay open.

* Objective: the extension becomes installable and robust, not just demonstrable.
* Deliverables: Manifest V3 (`background.service_worker`, `scripting.insertCSS`/
  `removeCSS`); the record map cleared on `runtime.onStartup`/`onInstalled`; resync
  handling (`generation`, `resynced`); per-burst debounce; `experimentalAdapters`
  policy enforcement; a visible error surface (a badge or a page) instead of silent
  stderr; permissions unchanged except where a new adapter's origin requires it.
* Gate: the two live gates on MV3 + a new rapid-switch gate (N switches, one
  `insertCSS` per tab, the page ends themed once) + the record-map reset asserted
  through the `debug-tab-state` hook.
* Exit: an MV3 build passes everything the MV2 build passed.

### Phase 18 — `userChrome.css` (the brief's R13) — done

* Objective: square the chrome and force Maple Mono where `insertCSS` cannot reach,
  with a rollback that a user can trust.
* Deliverables: a **flavour-agnostic** `userChrome.css` (radii and font only — colours
  stay with the Theme API, so a runtime flavour change still needs no restart); profile
  discovery from `profiles.ini`; `toolkit.legacyUserProfileCustomizations.stylesheets`;
  a timestamped backup of any existing file; `--rollback`.
* Gate: chrome radii measured before/after (the Phase 6 square gate's technique), the
  pref set, the backup byte-identical to the original, and `--rollback` restoring it.
* Exit: one restart, measured; the static sheet provably does not fight the Theme API.

### Phase 19 — Installer and `doctor` — done

Delivered as specified below, with the decisions in
[decision 0007](decisions/0007-installation.md). `catpuccin-stylus install` resolves the
XDG layout with the daemon's own resolution (`state.ResolvePaths` plus `$XDG_BIN_HOME`),
installs the executable and the `catpuccin-stylus-host` symlink the host manifest points
at, the three tables and every compiled stylesheet under `$XDG_DATA_HOME`, renders the
shipped unit templates with absolute paths, registers the native messaging manifest with
one allowed extension id, and drives `chrome install` for the browser's own interface.
Every artifact is entered in `<data>/install.json` *before* it is written, so an
interrupted run is recovered by the next install; a destination the record does not own is
a refusal until `--force`, with the replaced file kept and restored by `uninstall`; a
symlink inside the installation's own bases is never followed; a failed first installation
leaves nothing and a failed reinstall gives back the installation it found. `--home DIR` is
a sandbox that never asks the machine's user manager for anything unless `--systemd` says
so. `uninstall` reverses the record — newest step first, directories deepest first, each
file checked against its recorded SHA256 — keeps `state.json`/`config.json` unless
`--purge`, and keeps a file that changed since the installation with a line saying so.
`doctor` speaks `PASS`/`WARN`/`FAIL`/`NOT VERIFIED` across the executable, the vocabulary,
the record, the XDG paths and modes, the two units and the manager, the socket, protocol
compatibility, the recorded hashes, the host manifest, the profiles' sheet and preference,
the resolved font and the extension's connection — which it never reports as verified,
because the daemon counts subscribers but cannot see which process a subscriber is.

* Objective: `catpuccin-stylus install` on a clean machine, and an uninstall that
  removes exactly what it added.
* Deliverables: `install` / `uninstall` / `doctor` / `paths`; host manifest written to
  `~/.mozilla/native-messaging-hosts/` (or the system-wide path when asked) with
  `allowed_extensions` = one id; the two unit files activated
  (`systemctl --user enable --now catpuccin-stylus.socket`); `generated/` and
  `flavors.json` installed under `$XDG_DATA_HOME` with a manifest; the state directory
  created 0700; `--home` for a sandboxed run (as `native/install.mjs` already does for
  the PoC's tests).
* Gate: a clean install into a temporary `HOME` + a real Firefox launch from that HOME
  reaching the daemon, then `uninstall` leaving no file the manifest did not list, and
  `doctor` printing socket mode, unit state, manifest path and version.
* Exit: install → use → uninstall is one gate, and nothing outside the documented paths
  is touched.

### Phase 20 — Production coverage and installed integration

The product checkpoint requested before signing. See [coverage.md](coverage.md) and
[evidence/phase-20/report.md](evidence/phase-20/report.md). It covers the 17 adapters,
production host permissions, deterministic routing, live switching/recovery, installation
rollback and Firefox 128/162 compatibility. Full installed-unit activation requires a
real isolated user manager; a blocked environment is recorded as BLOCKED, never PASS.
Signing and distribution remain deferred until this checkpoint is accepted.
Phase 20.1 closes the real installed-systemd and optional-permission UI gates on
Firefox 162; see [the final validation](evidence/phase-20.1/report.md). Distribution
remains deferred; authenticated coverage and the stated platform limits are unchanged.

### Distribution — release candidate built, signing blocked

Phase 21 builds the candidates locally: `npm run native:package` writes
`release/native/catpuccin-stylus-native-0.2.0-linux-{amd64,arm64}.tar.gz`, the unsigned
XPI, an inventory and `SHA256SUMS`; `native:release-check -- --reproduce` proves a
byte-identical independent rebuild; `native:installed --archive` installs from the
extracted archive under real systemd and passed 391 assertions on Firefox 162 and 128.
See [the Phase 21 report](evidence/phase-21/report.md) and
[the release guide](release.md). Still deferred, in this order: the compliance decision and its implementation
([review](evidence/phase-21/compliance.md) — the manifest cannot state a truthful
declaration and still be submittable as it stands), an authorized unlisted AMO signing
submission, a signed-XPI installation and upgrade gate, remote CI on the release commit,
then tags and publication. The original scope of this section stands:

* Objective: a user can install the signed extension and the native side without a
  checkout of this repository.
* Deliverables: an XPI build (`web-ext build`), **a signed XPI** (see §4), SHA256SUMS,
  a versioned tarball of the native side, and the documented alternative for managed
  machines (`policies.json` / a bundled XPI, see §4).
* Gate: the signed XPI installs from file on a release Firefox; the installer detects a
  version mismatch between the signed XPI's declared id and the host manifest's
  `allowed_extensions` and refuses; checksums verify.
* Exit: install-from-nothing works on a machine without this repository.

### Phase 21 — Hardening and release

* Objective: the security table in [security.md](security.md) §4 and §8 becomes
  evidence, and the phase-4 hygiene list is not crowded out.
* Deliverables: an IPC fuzzer (random bytes, random JSON, oversized lines) over the
  daemon's parser; the unit sandbox directives exercised through an installed unit;
  the DoS caps asserted; `docs/native/*` finalized with what changed; a migration
  section for users coming from Stylus (the PoC's storage migration included).
* Gate: `npm run native:check` + the fuzz run + the installed-unit gate + `release:check`.
* Exit: every "designed" row in [security.md](security.md) is either verified or
  explicitly accepted as residual risk with an owner.

## 4. Distribution design (the brief's §7)

### 4.1 Firefox signing

* **Release and Beta Firefox require a signed add-on.** Unsigned extensions load only
  in Developer Edition, Nightly and ESR, with `xpinstall.signatures.required` toggled
  off — not a shipping path
  ([signing overview](https://extensionworkshop.com/documentation/publish/signing-and-distribution-overview/)).
* **Signing is through AMO.** Two channels fit: a public AMO listing, or
  **self-distribution ("unlisted")**, which produces a signed XPI that is not listed
  and is installed from a file. Both are reachable with `web-ext sign` (v8 supports
  initial submission for the unlisted channel) or the AMO APIs.
* **An add-on id is mandatory**: `browser_specific_settings.gecko.id`. It must be the
  same string the host manifest lists in `allowed_extensions`, and it must never change
  after release (a different id is a different add-on). The PoC uses
  `catpuccin-stylus@local`; the deferred distribution phase decides the permanent id
  and freezes it.
* Consequence for the carry: the extension's `strict_min_version` and the `theme` /
  `scripting` API surface must be checked against the oldest Firefox the project
  supports, which is a Phase 17 deliverable, not an assumption.

### 4.2 Native host registration

| scope | path | notes |
| --- | --- | --- |
| per user (chosen) | `~/.mozilla/native-messaging-hosts/catpuccin_stylus.json` | no root, matches the PoC's tested path |
| system-wide (optional) | `/usr/lib/mozilla/native-messaging-hosts/catpuccin_stylus.json` | for a packaged install; root at install time only, never at runtime |

The manifest is `{name, description, path, type: "stdio", allowed_extensions: [id]}`,
with an **absolute** `path` (required on Linux) and exactly one allowed extension id
([native manifests](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_manifests)).
Firefox passes the manifest path and the add-on id to the host as argv on start, which
the host can use to double-check that it was started by the right extension.

### 4.3 `userChrome.css`

* Firefox reads `chrome/userChrome.css` from the profile root only when
  `toolkit.legacyUserProfileCustomizations.stylesheets` is `true`
  (`GlobalStyleSheetCache::InitFromProfile`, `layout/style/GlobalStyleSheetCache.cpp`).
  Mozilla documents the whole mechanism as **unsupported**
  ([support.mozilla.org](https://support.mozilla.org/en-US/kb/userchromecss-js-usercontent-unsupported)),
  so the installer must treat it as best-effort and say so.
* **Design rule**: the sheet is flavour-agnostic — it squares radii and sets the
  machine-text stack, and never writes a colour, because colours are the Theme API's
  job and a static file cannot follow a runtime flavour
  ([feasibility.md](feasibility.md) §3, R13).
* Installation is: locate the profile(s), create `chrome/`, back up an existing
  `userChrome.css` to `userChrome.css.catpuccin-backup-<timestamp>`, write the sheet,
  set the pref, and tell the user one restart is needed. Rollback restores the newest
  backup or removes the file if there was none.

### 4.4 Profile discovery

* The documented Linux default is `~/.mozilla/firefox`
  ([Profiles Service](https://firefox-source-docs.mozilla.org/toolkit/profile/index.html));
  `profiles.ini` lists the profiles (`Path=`, `IsRelative=`, `Default=`), and an
  installation may have its own default per install directory. Profiles can also be
  selected by `-profile`/`--profile`, which the installer must respect.
* Snap and Flatpak relocate the whole tree (the source docs note Snap's legacy
  per-install behaviour), so discovery must never *assume* the default path: the
  installer takes `--profile DIR` and `--home DIR` (the PoC's `install.mjs` already has
  the latter) and only auto-discovers what it can prove exists.
* **Not verified in Phase 14**: the Snap/Flatpak paths and a real multi-profile
  machine. Phase 19's gate must run against at least two profiles in a temporary HOME.

### 4.5 Rollback and uninstall

| step | who | what it leaves |
| --- | --- | --- |
| `userChrome.css` | installer | the newest backup restored, or the file removed |
| the pref | installer | set back to its prior value when the installer changed it |
| host manifests | installer | removed (both scopes it wrote) |
| units | `systemctl --user disable --now catpuccin-stylus.socket` | unloaded; a transient node is not left because `RemoveOnStop=yes` |
| `generated/` + `flavors.json` | installer | removed per the installed-file manifest |
| `state.json` | **the user's** | preserved unless `--purge` is passed explicitly |

The rule: an uninstall removes what the installer created and never what the user
authored. `state.json` is the user's file, and `config.json` doubly so.

## 5. What must not regress

| invariant | enforced by |
| --- | --- |
| `src/lib/palette.less` is the only palette source; no generated artifact restates a colour | `npm run verify:palette` |
| adapters stay in `src/sites/*/`, built by `build/` — the native side compiles them, never re-implements them | `npm run check`, `npm run test:adapters` |
| live switching: chrome + already-open tabs, no reload, no restart | `native/poc/verify-css.mjs`, `native/poc/verify-theme.mjs` (Phase 16 onward: against the Go host) |
| `dist/` is exactly what the build produces | `npm run check` + the CI `dist` job |
| the collection's documented defaults (Mocha, square, typography) | `build/check.mjs`, `verify:architecture` |
| no root, no TCP listener, no history/credential collection | [security.md](security.md) §2, and Phase 21's gate |

## 6. Risks

| risk | mitigation |
| --- | --- |
| a signed XPI requires an AMO account and signing service | signing is deferred beyond the production coverage checkpoint; distribution will evaluate the unlisted channel, with a public listing optional |
| MV3 migration changes `insertCSS` semantics (`scripting` instead of `tabs`) | Phase 17 runs the Phase 13 gates again; the user-origin property is re-measured, not assumed |
| `userChrome.css` is unsupported by Mozilla and can break between releases | flavour-agnostic, radii/font-only, backed up, and rolled back by one command |
| per-user state is a behaviour change for per-profile users | documented in `CHANGELOG.md` and [state-management.md](state-management.md) §8; a profile is not a state boundary in this design |
| two runtimes (Go for the runtime, Node for the build) | the seam is one directory of generated files; the runtime never calls Node |
| the installer writes into `~/.mozilla`, outside our XDG paths | it does so by Firefox's design, only at install time, reversibly, and the manifest records what was written |
