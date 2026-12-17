# Phase 22 — the data-collection declaration and the minimized extension protocol

Baseline `57b7710e5b`. Implements option C of the Phase 21
[protocol necessity audit](../phase-21/protocol-necessity.md) and
[decision 0008](../../decisions/0008-protocol-minimization.md): the extension no longer
sends the native host any data, the manifest declares
`"data_collection_permissions": {"required": ["none"]}`, and `strict_min_version` stays
128.0. Nothing was tagged, pushed, merged, signed or published; AMO submission remains
unauthorized.

| Claim | Status |
| --- | --- |
| Extension→host frames carry no field the taxonomy has a category for | PASS — `{type}`, `{type, request}`, `{type, request, reason:<fixed category>}`, asserted against the packaged artifact and against the production file alone |
| `css-for`, the last request that named a site, is removed | PASS — the host refuses it as an unknown message and reads no file |
| Exclusion reconciliation survives without the `hello` list | PASS — the daemon's whole list rides `inject-css` and the extension replaces its copy (Go test + routing gate) |
| A truthful declaration, with Firefox 128 kept | PASS — `required: ["none"]`, `strict_min_version` 128.0, installed and run on Firefox 128 and 162 |
| Signed installation and AMO submission | **BLOCKED** — requires an authorized submission |
| Remote CI on this commit | **NOT RUN** — no push was authorized |
| Linux arm64 runtime | **NOT VERIFIED** — cross-compiled and byte-checked only |

## 1. What changed

**Extension (`native/extension/background.js`).** `hello` is `{type: "hello"}`; the
`css-for` call, the pending-call bookkeeping and its timeout are deleted; `dropSheet`
removes only the bytes it holds and reports an orphan otherwise; `inject-css` adopts the
`exclusions` array the host sends as the extension's whole list; refusals carry a fixed
category (`message must be an object`, `unknown message type`, `unknown flavor`, `the
message failed`) instead of interpolated content. The detail of a failure stays in the
badge and the status page, which never travel the port.

**Host (`native/go/internal/host/`).** `MessageCSSFor`/`MessageCSS`, `sheetFor`,
`sheetName`, `stringSlice`, the exclusion mirror and `syncExclusions` are deleted;
`markReady()` takes no seed; `injectPayload` adds `"exclusions"` from
`view.State.Exclusions`. The `set-exclusion`/`remove-exclusion` *commands* remain in
`dispatch` so the debug bridge (and therefore every browser gate) can drive a daemon-side
change exactly as a terminal does.

**Manifest and release contract.** `native/extension/manifest.json` declares
`"required": ["none"]`; `native/release/config.json` records `strictMinVersion` and
`dataCollection`, and `package-extension.mjs`, `verify-production-extension.mjs` and
`verify-release.mjs` refuse a manifest that differs.

**web-ext pin.** `addons-linter` 7.x (through web-ext 8.9.0) validated the manifest against
the declared minimum Firefox and rejected the key as `DATA_COLLECTION_PERMISSIONS_PROP_RESERVED`.
The development dependency moved to the exact pin **10.10.0** (addons-linter 10.17.0),
which parses the declaration. The two remaining lint diagnostics are
`KEY_FIREFOX_UNSUPPORTED_BY_MIN_VERSION` and its Android twin — the honest consequence of a
key newer than the declared minimum — and `package-extension.mjs` allows exactly those two
codes and throws on any other warning or error.

## 2. Every frame the extension sends, asserted on the artifact

`tools/native/verify-routing.mjs` loads `native/extension/background.js` **alone** (no test
assembly), records every `port.postMessage`, and asserts the key set of each frame and that
no frame's JSON contains `http(s):` or a domain. `verify-production-extension.mjs` drives
the same paths against the packaged XPI and additionally drives `inject-css` with a stale
exclusion list and asserts the acknowledgement is exactly `{type: "ack", request}`.

| Frame | Keys asserted |
| --- | --- |
| `hello` | `type` |
| acknowledgement of `set-theme` / `inject-css` | `type`, `request` |
| refusal of an unknown or malformed message | `type`, `request`, `reason` (fixed category) |

The test assembly (`native/extension/test/background-test.js`) is not in the XPI; it now
keeps the *browser's* message for a failing `debug-*` hook and records that failure on the
badge and the status page, so the gates still read a real refusal (an illegal URL, a denied
host permission) without a production frame gaining detail.

## 3. Candidate artifacts

`npm run native:package` built fresh sources for both architectures; `npm run
native:release-check -- --reproduce` rebuilt the Go binaries (`-a`) and the XPI
independently and compared every archive, XPI, inventory and checksum byte:
**`reproducible: true`**. Candidates live in `release/native/` (git-ignored build output).

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `catpuccin-stylus-native-0.2.0-linux-amd64.tar.gz` | 2,207,686 | `67aac988ed506b7309d659b5c67a63a3ed19c7489552f30ba896b037f31ed271` |
| `catpuccin-stylus-native-0.2.0-linux-arm64.tar.gz` | 2,082,745 | `e1925931684c30d48ef6fa180ecd684a16999873f627cbb85aa5be801437aabb` |
| `catpuccin-stylus-native-0.2.0-unsigned.xpi` | 13,225 | `04964b5040e1e69e32e7b3de80e6c1a8beaa567caccf06c27062a58aa5653b1a` |
| `catpuccin-stylus-native-0.2.0-release.json` | inventory | `7ae3d8741ed92c8aedbaf86a8527c96d703986027d31f6fb94cddc1e8512e888` |

The XPI is still six allowlisted files and canonical (sorted entries, fixed dates). It
replaces the Phase 21 candidate `066ffb1e…` (13,120 bytes); the difference is the manifest
declaration plus the shrunk `background.js`.

## 4. Gates after the last edits

| Gate | Result |
| --- | --- |
| `go vet ./...` and `go vet -tags production ./...` | PASS |
| `go test ./...` (host, daemon, install, protocol, state, chrome, systemd, client, config, vocabulary) | PASS |
| `verify-host.mjs` | PASS — 70 assertions, including "a request that names a site has nowhere to go" |
| `verify-routing.mjs` | PASS — 985 assertions (was 974), including the production frame set |
| `verify-production-extension.mjs` | PASS — six files, declaration vs contract, canonical ZIP, eleven debug refusals, minimized frame set |
| `verify-protocol.mjs` / `verify-systemd.mjs` / `verify-install.mjs` | PASS — 146 / 64 / 152 |
| Browser gates, Firefox 162, one session | PASS — css 105, theme 15, rapid-switch 32, coverage 31, permissions 22, chrome 125, profiles 28 |
| Archive installed gate, Firefox 162 | PASS — 391 assertions, full chain, cleanup |
| Archive installed gate, Firefox 128.0esr | PASS — 391 assertions, full chain, cleanup |
| `npm run lint` / `check` / `verify:evidence-privacy` | PASS — 57 scripts, 135 JSON, 246 links / 17 adapters / 117 screenshots |
| `npm run build` / `check` | PASS — the Stylus artifacts rebuild unchanged |
| actionlint | not run — no workflow file changed in this phase |

Evidence files: the gate logs above are in this directory (`go-tests.txt`, `verify-*.txt`,
`runner.txt`, `installed-162.*`, `installed-128.*`, `package-release.txt`,
`lint-check.txt`).

## 5. Two gate adaptations, not product defects

- The browser gates read a real failure off the badge and the status page. When the
  production catch began sending a fixed category, a failing `debug-open-tab` (an illegal
  URL) reached the chrome/coverage gates with no detail and no badge. The test assembly now
  catches a failing `debug-*` hook itself, records it with `note` exactly as production
  does, and returns the browser's message — while the production frame keeps its category.
  Both halves are asserted (`verify-routing`, `verify-production-extension`).
- `verify-routing.mjs` drove exclusions by calling the extension's `set-exclusion` handler
  directly; that handler is gone, so the gate now pushes the `exclusions` array the host
  sends. The Go test that asserted two-way reconciliation was rewritten around the new
  mechanism and still asserts both directions, plus that the host sends no per-domain
  exclusion command.

## 6. Environment note (pre-existing, not a product finding)

Running the browser gates under the runner means a private `HOME`, so Fontconfig sees no
`~/.fonts` unless the caller supplies one: `env.sh` writes `FONTCONFIG_FILE=''` when the
caller has none, and an empty value leaves Fontconfig with no fonts at all. The chrome
gate's "actually renders Maple" assertion then fails on a build whose sheet is correct.
The documented Phase 20.1 procedure applies:
`FONTCONFIG_FILE` pointing at a file that includes `/etc/fonts/fonts.conf` and the Maple
directory (here `/tmp/catp22-fonts.conf`), exported for the whole run. Every browser and
installed result above was produced with it. No product code, font config or gate was
changed to obtain it.

## 7. Limits

arm64 builds and its ELF is aarch64, but it has not run on ARM hardware: **NOT VERIFIED**.
Signed installation, signed upgrade, AMO submission and publication remain **BLOCKED** on an
operator authorization; nothing in this phase touched credentials, the signed artifact or
the public listing. Firefox Snap/Flatpak, authenticated site surfaces and distribution
upgrades from an earlier release remain **NOT VERIFIED** as before. Remote CI on this commit
has **NOT RUN** — no push was authorized.
