# Phase 21 — release engineering, signing and distribution

Baseline `8f3ce455ff`. Local release candidates built, inspected and installed from the
archive on Linux amd64 with Firefox 162.0 and 128.0esr. **Signed distribution is
BLOCKED:** no signed XPI exists, and no AMO submission was made or authorized. Remote CI
for this commit has not run. Nothing was tagged, pushed, merged or published.

| Claim | Status |
| --- | --- |
| Production XPI contains no debug interface | PASS — six allowlisted files, eleven debug requests refused on both the native and runtime interfaces |
| Artifacts reproducibly buildable from a clean tree | PASS — independent forced rebuild matched every archive, XPI, inventory and checksum byte |
| Archive installs and runs without a repository checkout | PASS — 391 assertions on both browsers, with the checkout masked by `InaccessiblePaths` |
| Signed XPI installation and upgrade | **BLOCKED** — requires an authorized Mozilla signing submission |
| Remote CI on the release commit | **NOT RUN** — no push was authorized |
| Linux arm64 runtime | **NOT VERIFIED** — cross-compiled only |
| Public AMO listing | **NOT AUTHORIZED** — not submitted |

## 1. Versions, identity and permission audit

Two product lines stay separate. The Stylus collection remains **1.4.0** with its
existing `dist/` and `experimental/` channels; the native application is **0.2.0** with
wire protocol **1**. `native/release/config.json` is the release contract: version,
protocol, pinned toolchain `go1.24.13`, architectures, build tags and the extension ID.
Packaging refuses to run when `native/go/internal/version` or
`native/extension/manifest.json` disagree with it, so the Go binary, the XPI manifest,
the archive and the inventory cannot drift apart.

The extension ID is **frozen** at `catpuccin-stylus@local`, shared by
`native/extension/resources.mjs`, the installed Native Messaging manifest's
`allowed_extensions`, and the release inventory. The historical `@local` suffix is
retained deliberately: changing it would create a different add-on rather than upgrade
the installed one. `strict_min_version` stays 128.0.

Permissions are unchanged from Phase 20.1 and were re-measured by the coverage gate: 23
required HTTPS patterns covering 29 shipped domains and subdomains, one optional
`https://*/*` grant requested only from the status button, plus `theme`,
`nativeMessaging`, `storage` and `scripting`. There is no `tabs` permission, no
authentication, no account access and no remote endpoint. Native Messaging is restricted
to the single frozen ID. Experimental adapters remain denied by default
(`ExperimentalDeny`), and the routing gate asserts it.

## 2. Production extension packaging

`native/extension/` now contains only production resources, enumerated by
`native/extension/resources.mjs`: `background.js`, `flavors.js`, `manifest.json`,
`status.html`, `status.js`, `theme-map.js`. Every harness hook moved to
`native/extension/test/background-test.js`; `native/extension/test/assemble.mjs` copies
the production files plus that module into a directory the browser runner loads through
`CATPPUCCIN_STYLUS_TEST_EXTENSION`. The Go host drops its debug bridge entirely under
the `production` build tag (`debug.go` has `//go:build !production`,
`debug_production.go` sets `debugAvailable = false`), and `push-css` plus every
`debug-*` message are refused even when a caller sets `--allow-debug` or
`CATPPUCCIN_STYLUS_DEBUG=1`.

`tools/native/package-extension.mjs` runs web-ext **8.9.0**, now an exact root
devDependency resolved from `package-lock.json` instead of an unpinned `npx` fetch. It
stages the source, regenerates `flavors.js` from `src/lib/palette.less` through
`build-flavors.mjs --extension-dir` (so a stale committed palette cannot ship), lints,
builds, then canonicalizes the ZIP: entry order sorted, timestamps fixed, offsets
rebuilt, because web-ext writes wall-clock dates. `verify-production-extension.mjs`
checks the actual bytes: exact allowlist, canonical ZIP, frozen ID, version against the
release contract, `background.scripts` order, absence of `externally_connectable`, and
that no script mentions a harness hook, probe or `insertLog`. It then loads the real
background scripts against a modeled browser and asserts all eleven debug requests are
refused over the actual native port and over runtime messaging, with zero privileged
side effects, while the production `status` report still works.

Final measurement: `web-ext lint` 0 errors, 0 warnings, 0 notices; XPI 13,120 bytes,
SHA-256 `066ffb1e5edef5c29ede0718ba67e9db8610b6b9e92b5072b7898d053a412f20`, six files,
verified for both the packaged candidate and the copy embedded in each archive. This is the
artifact after the [protocol minimization](protocol-necessity.md) removed the per-tab report
from the acknowledgements; the earlier candidate was 13,109 bytes
(`af1ced2f…`).

## 3. Native archives and reproducibility

`npm run native:package` compiles **fresh** sources for both architectures and for the
archive's resources: 17 adapters × 4 flavours plus the generic sheet are rebuilt into a
staging data directory (that is why `build-css.mjs` gained `--fresh-generic` and
`build-flavors.mjs` gained `--data-dir`/`--extension-dir` — the tracked artifacts are
never rewritten by packaging). Builds use `CGO_ENABLED=0`, `-trimpath`,
`-buildvcs=false`, `-ldflags=-s -w -buildid=`, `GOAMD64=v1`, `GOARM64=v8.0`, and the
pinned `go1.24.13`; a different toolchain is a refusal. The archive is a sorted `ustar`
written with `--mtime=@0 --owner=0 --group=0 --numeric-owner` and gzipped at level 9, so
the same tree gives the same bytes.

Archive layout (84 entries for amd64): `bin/catpuccin-stylus` (`0755`), then
`share/catpuccin-stylus/{systemd/catpuccin-stylus.{service,socket},flavors.json,routing.json,generic.json,generated/<flavour>/<slug>.css,extension/<XPI>}`,
and `share/doc/catpuccin-stylus/{README.md,LICENSE,release.md,THIRD_PARTY_NOTICES.txt,GO-LICENSE}`.
The installer's existing source resolver already looks in `<bin>/../share/catpuccin-stylus`
and reads the `systemd/` subdirectory, so the archive needed no resolver change.

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `catpuccin-stylus-native-0.2.0-linux-amd64.tar.gz` | 2,210,080 | `5511bda8c48856b6f84563c2b12ceb90feb1ffd9a9104cc278e3e2c7c08348e1` |
| `catpuccin-stylus-native-0.2.0-linux-arm64.tar.gz` | 2,085,789 | `ceeeaffaa85d61b5eb0cf689097f70c46a3edebc7499c66d1e7a6592b8e46539` |
| `catpuccin-stylus-native-0.2.0-unsigned.xpi` | 13,120 | `066ffb1e5edef5c29ede0718ba67e9db8610b6b9e92b5072b7898d053a412f20` |
| `catpuccin-stylus-native-0.2.0-release.json` | inventory | `a81322b8538fcb2df7ad8e8f88da3e43e8415902fdd06dc0a4bda9e252847b8f` |

These replace the pre-minimization candidates (`b5b56b67…`, `bdd13365…`, `af1ced2f…`,
`7fa28bdf…`), whose records above remain as the earlier verified revision.

`SHA256SUMS` covers all four files and is itself listed in the report. The inventory
records, per file, size, mode and SHA-256, plus the build settings, so an artifact can be
audited without the archive. `npm run native:release-check -- --reproduce` performs a
fresh forced Go build (`-a`) and a second independent XPI build, then compares the
archives, XPI, inventory and checksums byte for byte: **`reproducible: true`**. The
run also asserts the ELF architecture, the embedded build settings, four flavours of
stylesheets, and that the release host refuses debug even with the flag enabled.

Candidates are written to `release/native/`, not `dist/`: the Stylus `release:check`
gate treats `dist/` as a flat artifact listing validated against `dist/SHA256SUMS`, and a
nested directory there broke it (`EISDIR`). `release/` is a build output — reproducible
from the repository and rebuilt by CI — so it is git-ignored while its hashes are
recorded here.

arm64 is **cross-compilation only**. The archive builds, the ELF is aarch64, and the
packager refuses to claim runtime verification; it has not been executed on ARM
hardware. amd64 executes `catpuccin-stylus 0.2.0 (protocol 1)`.

## 4. Installation from the archive

`tools/native/verify-installed.mjs --archive <tar.gz>` (and
`verify-release-installed.mjs`) extracts the archive outside `/tmp` and `/var/tmp`
because the production unit uses `PrivateTmp=yes`, runs the extracted installer with
`--source <extract>/share/catpuccin-stylus`, and starts the installed units under a
disposable delegated `systemd --user` with its own session bus. The checkout is masked
with `InaccessiblePaths`, so the installed program cannot fall back to it; no Go build
and no test-extension assembly happens inside the gate. The production XPI from the
archive is installed through the real AddonManager and the production `status.html` is
read.

Both browsers: **391 assertions, exit 0, full chain PASS, cleanup PASS**.

| Browser | Runtime | Result |
| --- | ---: | --- |
| Firefox 162.0 `/var/tmp/catp16/firefox/firefox` | ~43 s | PASS |
| Firefox 128.0esr `/var/tmp/catp20/ff128/firefox/firefox` | ~46 s | PASS |

Verified in each run: no root; socket mode `0600` with directory `0700`; socket
activation on the first client, then `Type=notify`/`NotifyAccess=main` readiness; the
installed executable and the `catpuccin-stylus-host` symlink on the installed path; the
Native Messaging manifest authorizing only `catpuccin-stylus@local`; four flavours
painted in chrome and on a real GitHub tab without reload; the production status page
reporting connection, generation and revision; daemon restart and Firefox restart
preserving state; same-version archive reinstall per flavour keeping state, policy and
the chrome backup record; per-flavour uninstall/reinstall; uninstall restoring
`userChrome.css` and `user.js` byte for byte and the persisted `prefs.js` preference to
false; and final removal of processes, socket, units, enablement link and manifest.
No host debug socket was created (`ok production integration creates no host debug socket`).

The one initial Firefox restart is required for `userChrome.css`, exactly as documented;
flavour switching needs none.

## 5. Firefox 128 `Result=resources`

Phase 20.1's failure happened during daemon activation, before Firefox started, with
`Result=resources` (`ExecMainCode=0`, `ExecMainStatus=0`), while the root filesystem held
24 MiB. The exact failing system call was never captured, and that journal only retained
the gate's nonzero exit. After reclaiming this project's own obsolete verification
caches (roughly 770 MiB on root and 258 MiB of relocated toolchain on `/data`, nothing
belonging to the user), a scoped extracted-artifact activation reached READY=1 and
launched Firefox 128; the full production-XPI run then passed all 391 assertions.

Storage exhaustion is therefore the supported environmental explanation and the failure
**does not reproduce**. It is not proof of the internal systemd cause, and no host cgroup
permission, unit hardening or persistent configuration was changed to obtain the pass.

## 6. CI, publication boundaries and remaining gaps

`.github/workflows/native-candidate.yml` packages the candidates, verifies contents,
checksums and an independent rebuild (`--reproduce`), keeps them as review artifacts, and
runs the archive installed gate with `ubuntu-latest`'s systemd and Firefox. It has
`permissions: contents: read`, no token, no signing step, no tag and no release API, so
it cannot publish. The existing `ci.yml` static, native and browser jobs are unchanged
apart from installing `zip`; `release.yml`'s draft-release flow and the Stylus gates were
not modified. Workflow syntax: actionlint v1.7.7 clean for both changed workflows.

Verification after the last edits:

| Gate | Result |
| --- | --- |
| `npm run native:package` | PASS — 3 artifacts, 2 architectures, production XPI |
| `native:release-check -- --reproduce` | PASS — `reproducible: true` |
| `verify-production-extension.mjs` | PASS — six files, eleven debug refusals |
| Archive installed, Firefox 162 / 128 | PASS — 391 / 391 assertions |
| `npm run native:browser`, the default list in one session (css / theme / rapid-switch / coverage / permissions / chrome / profiles) | PASS — 105 / 15 / 32 / 31 / 22 / 125 / 28 |
| `verify-routing` / `verify-coverage` (static) / `verify-protocol` / `verify-host` | PASS — 974 / 138 / 146 / 71 |
| `npm run lint` / `check` / `verify:evidence-privacy` | PASS — 57 scripts, 134 JSON, 197 links / 17 adapters / 117 screenshots |
| `go -C native/go vet -tags production` / `host` tests | PASS |
| actionlint | PASS |

Two gate defects were fixed because they made a *combined* run fail on inherited state,
never on a product defect, and both are now asserted:

- `verify-chrome.mjs` measured `querySelector(".tab-background")`, the first tab in
  document order. After another gate left unselected tabs first, that tab is transparent
  and the wait could never converge, even though the selected tab was painted (measured:
  toolbar `rgb(239,241,245)`, selected tab `rgb(204,208,218)`, sidebar `rgb(230,233,239)`
  for latte). It now measures `gBrowser.selectedTab`.
- `verify-coverage.mjs` injected its probe files into the production extension directory
  while the browser ran the staged test assembly, so `scripting.executeScript` answered
  "unknown error". It now uses `CATPPUCCIN_STYLUS_TEST_EXTENSION`, like the CSS and
  rapid-switch gates and `verify-routing.mjs`.

An earlier attempt to mask the first symptom by widening the paint deadline to 20 s was
reverted: the deadline is 4 s again, and convergence measures 350-370 ms.

## 7. Final release approval preparation

The candidate is built and installed-verified, but it is **not approvable yet**, and the
release approval phase established exactly why:

- [Mozilla compliance review](compliance.md): the manifest has no
  `data_collection_permissions` declaration, which AMO requires for extensions newly
  submitted from 2025-11-03; `"required": ["none"]` would be false because data reaches the
  native application; `technicalAndInteraction` may only be optional and is currently sent
  unconditionally; and `strict_min_version` 128.0 puts the candidate in policy 6.2.2, which
  requires an in-add-on consent experience for Firefox 139 and earlier. The review also
  found that the per-tab URL reports the extension sends to the host are never read there,
  which policy 6.1.2 prohibits. Three options with their exact patches are recorded, and
  none was applied because each changes product scope and needs authorization.
- [Signing runbook](../../signing.md): prerequisites, credentials that must stay outside the
  repository, the exact unlisted `web-ext sign` invocation, how to verify the signed bytes
  against this candidate, and the two gate changes the signed artifact needs. Submission is
  unauthorized and was not attempted.
- [Pull request preparation](pull-request.md): branch, base, the 14-commit range, the
  proposed body, and the commands that are ready but deliberately not run.

Remaining limits, stated rather than implied: signed installation, signed upgrade, AMO
submission and remote CI are **BLOCKED / NOT RUN**; arm64 runtime, Firefox Snap/Flatpak,
authenticated site surfaces, distribution-independent upgrades from an earlier release,
and whole-application resource soak are **NOT VERIFIED**. The AMO declaration for data
collection is a review decision, not something to assert away: the extension sends theme
state, exclusions and per-tab URL/applied reports to the *local* native host, so a
`"required": ["none"]` claim must be justified against Mozilla's current definitions
before any submission. No consent UI or new feature was added in this phase.