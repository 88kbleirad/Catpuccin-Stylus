# Native Linux release candidate

Native version **0.2.0**, wire protocol **1**. The existing Stylus collection remains
version **1.4.0** with its existing `dist/` and `experimental/` channels. Native release
files live separately under `release/native/`; they do not replace the Stylus artifacts.

Native 0.2.0 is signed through Mozilla's **unlisted** AMO channel (add-on `3171836`,
signed XPI SHA-256 `e914e10a8586b78c86023dad2654fbc415cfa78aca12e77365badaa256718111`)
and the signed archive passed the permanent-installation gates on Firefox 162.0.1 and
128.0esr (Phase 25, 484 assertions each). The `…-unsigned.xpi` is the reproducible build
kept for verification only: it carries no Mozilla signature and a release Firefox refuses
it on the permanent path. Never disable Firefox signing checks. An unlisted signing is not
a public AMO listing, and a signed upgrade from an earlier signed version is **NOT VERIFIED**
(0.2.0 is the first signed release).

## Prerequisites and compatibility

Use Linux with a normal non-root user, a working systemd user manager/session bus,
a writable user runtime directory and native Firefox. The daemon uses Unix sockets,
not a TCP service. No root install is required. A desktop session normally provides
`XDG_RUNTIME_DIR` and the user bus; check `systemctl --user is-system-running`.

| Target | Evidence scope |
| --- | --- |
| Linux amd64, Firefox 162 | Real installed production units and four-flavor chrome/content lifecycle passed in Phase 20.1; Phase 21 archive results are recorded in its evidence |
| Linux amd64, Firefox 128 ESR | Installed archive lifecycle passed in Phase 21 (391 assertions) and again in Phase 22 with the declaration present; `Result=resources` did not reproduce after storage was reclaimed and its internal cause was never proven. Signed permanent installation passed on 128.0esr in Phase 25 (484 assertions) |
| Linux arm64 | Release cross-compilation target; the binary builds and is aarch64, but runtime compatibility is **NOT VERIFIED** — it has not been executed on ARM hardware |
| Firefox Snap / Flatpak | NOT VERIFIED; sandboxed Native Messaging paths and host execution may differ; do not assume standard-profile registration applies |
| Authenticated websites | **NOT VERIFIED** without their authenticated DOM; public-page evidence does not establish logged-in support |
| Long-duration soak | **NOT VERIFIED** — no multi-hour or multi-day resource/leak measurement exists; the reported convergence and RSS figures are short single runs |

Install **Maple Mono NF CN** locally before enabling typography. It is not bundled or
fetched at runtime. Obtain the official font archive and its license/checksum using the
[font installation instructions](../design/typography.md#9-installation-user-side), install
its font files into `~/.local/share/fonts`, and run `fc-cache -f`. Verify:

```sh
fc-match 'Maple Mono NF CN' -f '%{family}\n'
```

A different returned family is a substitution. Install Fontconfig if `fc-match` is
missing. `catpuccin-stylus doctor` reports a typography warning for a missing family,
or NOT VERIFIED when Fontconfig cannot be run. The CSS uses local fallback fonts;
font presence does not require network access by the running application.

## Verify and unpack the candidate

Choose `amd64` for x86-64 or `arm64` for AArch64. Obtain the archive, XPI, inventory
and `SHA256SUMS` from the same reviewed candidate. Checksums establish matching bytes,
not publisher authenticity; a future published channel must supply trusted provenance.

```sh
sha256sum --check SHA256SUMS
mkdir native-candidate
# Substitute linux-arm64 only on an appropriate target.
tar -xzf catpuccin-stylus-native-0.2.0-linux-amd64.tar.gz -C native-candidate
cd native-candidate
./bin/catpuccin-stylus --version
```

The extracted root holds `bin/catpuccin-stylus`, runtime resources beneath
`share/catpuccin-stylus`, extension files and license/notices. `share/catpuccin-stylus/extension/`
contains the Mozilla-signed `catpuccin-stylus-native-0.2.0-signed.xpi` and the reproducible
unsigned candidate `catpuccin-stylus-native-0.2.0-unsigned.xpi` (verification only). Use
this extracted root when following the next instructions; no repository checkout, Node or
Go compiler is required to install or run the release executable.

## Install for one user

Close the Firefox profile being configured. Find the intended profile in Firefox's
`about:profiles`; use its **Root Directory**, not the cache directory. Review the plan
before installation, especially when an existing file is reported as a conflict:

```sh
./bin/catpuccin-stylus install --source "$PWD/share/catpuccin-stylus" \
  --profile /absolute/path/to/firefox/profile --dry-run
./bin/catpuccin-stylus install --source "$PWD/share/catpuccin-stylus" \
  --profile /absolute/path/to/firefox/profile
export PATH="$HOME/.local/bin:$PATH"
catpuccin-stylus doctor --profile /absolute/path/to/firefox/profile
```

Add `~/.local/bin` to your shell's PATH configuration if it is not already present.
The installer does not edit shell startup files. Files are installed per user under
XDG config/data/state/runtime and `~/.local/bin`. The installer registers the
`catpuccin_stylus` stdio Native Messaging host, records owned files and backups, writes
user systemd units, and enables `catpuccin-stylus.socket`. The service starts on the
first socket connection. `--home` is a test sandbox option and normally skips user
manager activation; it is not required for ordinary installation.

The profile step installs the static `userChrome.css` and enables
`toolkit.legacyUserProfileCustomizations.stylesheets`. This is the **one initial Firefox
restart** required to load square chrome and the Maple stack. Subsequent flavor changes
need no reload or browser restart. If installation refuses an existing file, inspect
it first; `--force` explicitly authorizes a backed-up replacement. Never use it as an
unexamined default. The profile must be closed while changing/restoring these files.

## Firefox extension installation and signing boundary

The stable extension ID is **`catpuccin-stylus@local`**. Despite its historical suffix,
this ID is frozen for the native channel and exactly matches the Native Messaging
allowlist. Changing it would create a different add-on; it is not an upgrade mechanism.
The installed candidate declares `strict_min_version` 128.0 and
`"data_collection_permissions": {"required": ["none"]}`, and has installed-lifecycle
evidence on Firefox 128 and 162, including the signed artifact. Since Firefox 140 the
declaration is what shows the "doesn't collect data" install text; 128–139 ignore an
unknown property in `browser_specific_settings.gecko`, which the installed gate exercises.

A release Firefox requires a **Mozilla-signed XPI** for permanent installation. The
signed file is `share/catpuccin-stylus/extension/catpuccin-stylus-native-0.2.0-signed.xpi`;
open `about:addons`, choose the gear menu → **Install Add-on From File**, and select it.
The `…-unsigned.xpi` is for review and temporary developer validation only: it is the
reproducible build, it does not carry a Mozilla signature, and a release Firefox refuses it
on the permanent path — measured on Firefox 162.0 and 128.0esr by
`npm run native:signature`, which requires exactly that refusal.
`about:debugging` temporary installation does not establish permanent signed-install
compatibility and disappears at browser restart.

The two artifacts are recorded separately in the release inventory:
`catpuccin-stylus-native-0.2.0-unsigned.xpi` (`signed: false`, reproducible, hash rebuilt
from source) and `catpuccin-stylus-native-0.2.0-signed.xpi` (`signed: true`,
`signatureBlock`, `signedState: 2`, `evidence`, plus `reproducibleCandidate.sha256`). The
packager accepts a signed file only with the verdict of a real browser run:
`--signed-xpi <file> --signed-evidence <installed.json>`, where the evidence must report
`signedState: 2`, `payloadMatchesCandidate: true` and a matching SHA-256, permanence
proved either by `isTemporary: false` or — Firefox 128/162 no longer expose `isTemporary`
— by the extension surviving a browser restart (`restartPersistence`), and the file itself
must carry a `META-INF` signature block whose payload equals the candidate (five files
byte-identical; `manifest.json` is re-serialized by AMO and compared as canonical JSON).
Everything listed in [the signing runbook](signing.md) §3–4 applies before those flags may
be used.

Signing was submitted through the **unlisted** channel on 2026-12-17 after explicit
operator authorization (Phase 25): AMO validated and signed version 0.2.0 at
`2026-12-17T15:37:41Z` (file id `5422049`), and the signed payload equals the candidate.
The add-on stays unlisted; a public AMO listing requires separate authorization. Credentials
are supplied outside the repository and must never be pasted into tracked files, build logs
or release archives. No signing command is run automatically by the candidate build or CI.
The full procedure and the checks on the signed bytes are in [the signing runbook](signing.md).

## Mozilla compliance boundary

The metadata blockers the Phase 21 review raised are resolved, and
[the Phase 23 compliance audit](evidence/phase-23/compliance.md) states the argument against
the current published rules: the manifest declares `"required": ["none"]`; since Phase 22
the only frames the extension posts to the host are `{type: "hello"}`,
`{type: "ack", request}` and `{type: "error", request, reason: <fixed category>}` — no tab
URL, no applied status, no flavour, no exclusion list, no interpolated diagnostic text —
while the daemon's exclusion list travels the other way inside `inject-css`
([decision 0008](decisions/0008-protocol-minimization.md)). The port reaches exactly three
refusal categories, none of them carries a value from an input, no packaged file opens a
network transport, and the submission stays on the operator side all the same.

The Add-on Policies §6 clause that governs this channel is explicit — "If the add-on uses
native messaging, the Add-on Policies (including those related to user consent and control)
apply to any data sent to the native application as well" — which is why the declaration
rests on *what* the frames carry, not on the host being a local program. Because no taxonomy
category is required, policy 6.2.2's "clear way to control the add-on's data transmission"
has no subject and the older-Firefox custom-consent obligation ("if your extension collects
data…") does not attach on 128–139.

Two facts the operator must still carry into a submission:

- **`data_collection_permissions` is newer than the declared minimum.** `addons-linter`
  reports `KEY_FIREFOX_UNSUPPORTED_BY_MIN_VERSION` and its Android twin for a 128.0 minimum;
  `package-extension.mjs` allows exactly those two codes and no other diagnostic. Firefox
  128 installs and runs the artifact; the installed gate measures it.
- **Signing is unlisted.** Native 0.2.0 is signed through Mozilla's **unlisted** AMO
  channel (add-on `3171836`, signed file `5422049`) and published from the GitHub release
  tag `native-v0.2.0`; the add-on is not publicly listed on AMO. Credentials are never
  stored in this repository, and signed upgrade from an earlier signed version is
  **NOT VERIFIED** (0.2.0 is the first signed release).
[The compliance review](evidence/phase-21/compliance.md) records the original findings,
[the Phase 22 report](evidence/phase-22/report.md) the resolution, and
[the Phase 25 report](evidence/phase-25/report.md) the submission, signed installation
gates and publication.

## Select a theme and diagnose connection

```sh
catpuccin-stylus                 # interactive choice
catpuccin-stylus set latte
catpuccin-stylus set frappe
catpuccin-stylus set macchiato
catpuccin-stylus set mocha
catpuccin-stylus status
catpuccin-stylus doctor
```

Mocha is the fresh default. The state is shared across participating Firefox profiles
and persists across daemon/browser restarts. The toolbar action opens extension status:
check its native-host connection and policy report. `doctor` checks executable/data,
unit/socket permissions, registration, profile configuration and font resolution. It
explicitly cannot identify a daemon subscriber as Firefox: registration or subscriber
count alone is not proof the extension is connected. Inspect the extension status and
actual rendering to settle that question.

```sh
systemctl --user status catpuccin-stylus.socket catpuccin-stylus.service
journalctl --user -u catpuccin-stylus.service
catpuccin-stylus paths
```

A service activation failure with `Result=resources` or namespace failure requires the
user manager's journal and storage/runtime diagnostics; it does not justify relaxing
unit hardening or changing host cgroup permissions. What the *installer* does instead is
measure the platform before it writes the unit: `install` starts one probe unit, records
which half of the sandbox the manager actually applied (`Result.sandbox`, `doctor`'s
`sandbox` line, [security.md](security.md) §4) and writes no directive the manager cannot
enforce — Phase 24, after remote CI found the unit dying with `ExecMainStatus=218` on
Ubuntu 26.04. An unavailable profile, font or restricted web page should not be described
as verified coverage.

## Website scope, policy and permissions

Dedicated adapters cover their declared HTTPS domains/subdomains. The manifest requests
`theme` for Firefox colors, `nativeMessaging` for the local host, `storage` for selection
and recovery bookkeeping, and `scripting` for inserting/removing the compiled sheet and
its page marker. Its 23 required HTTPS patterns cover existing adapters and configured
fallback domains. The optional `https://*/*` grant is requested only from the extension
status button, through Firefox's native confirmation UI. Deny leaves it absent; revoke
it in `about:addons` → extension details → **Permissions and data**. No `tabs` permission,
authentication or account access is requested.

Granting broad access does not theme arbitrary new websites: generic fallback still
uses the shipped `generic.json` domain list. Its default policy is `opt-in`; disable it
in `$XDG_CONFIG_HOME/catpuccin-stylus/config.json` (normally `~/.config/...`):

```json
{"schema":1,"genericFallback":"off","experimentalAdapters":"deny"}
```

Reload policy without changing the selected flavor:

```sh
systemctl --user kill --kill-whom=main --signal=HUP catpuccin-stylus.service
catpuccin-stylus exclude example.com
catpuccin-stylus include example.com
```

Experimental adapters remain **denied by default**. Changing `experimentalAdapters` to
`allow` is an explicit opt-in to the six unverified/experimental adapters, not a support
claim. Restricted protocols and domains without effective host permission receive no
CSS. If a legacy injected sheet cannot be safely removed after extension memory/version
changes, status may request a page reload rather than layering another sheet. Full
extension disable/uninstall clears session storage and lies outside journal recovery.
Do not enable overlapping Stylus and native styles on the same domain while assessing
native behavior.

## Upgrade, reinstall and rollback

Keep the extracted candidate until installation is complete. Verify the next candidate's
checksums, close the configured Firefox profile, and run its extracted binary's `install`
with that candidate's `--source` directory and the same profile. The ownership record
updates application-owned files; state/config remain yours. Restart the daemon and
Firefox after an executable or extension upgrade so each uses the new bytes:

```sh
systemctl --user restart catpuccin-stylus.service
```

Install the newly signed XPI using the same stable ID. An idempotent reinstall uses the
same commands. A local same-version candidate reinstall does not prove migration from
a future version or a signed add-on upgrade. Keep your original archive and backups;
restore the earlier reviewed binary/resources through its installer if rollback is
required and its state schema is compatible.

For removal, close Firefox and run:

```sh
catpuccin-stylus uninstall --dry-run
catpuccin-stylus uninstall
```

Uninstall disables/stops owned units, removes unchanged owned files and registration,
restores backed-up chrome/preferences and leaves user state/config. It preserves files
that the user changed and reports them rather than deleting them silently. Restart
Firefox to observe the restored preference; remove the extension separately from
`about:addons`. `uninstall --purge` additionally removes owned state/config and should
be used only when that data is no longer needed. Keep backup files until rollback has
been checked. No automatic signing or publication occurs during install/uninstall.

## Rebuild, checksums and release approval

Build dependencies are pinned in `package-lock.json`; native Go uses no external runtime
modules. The packaging script pins an exact Go toolchain and its output records that
version. Development uses Node 22+, npm ci, GNU tar and the pinned web-ext toolchain.

The native channel compiles from `src/sites/*/meta.json` alone: the generic fallback's
domain list and accent live in `native/release/config.json`, and `native/build/build-css.mjs`
generates `experimental/generic.{user.css,meta.json}` from them when a tree does not have
them yet. A clean checkout therefore needs no Stylus build before `npm run native:package`,
`npm run native:build` or the installed gate — a tree that already has the generated sidecar
keeps using it. Note that the archive embeds this document
(`share/doc/catpuccin-stylus/release.md`) and `README.md`, so editing either changes the
tarball checksums: build the candidates *after* the last documentation change, then record
the hashes.
See the Phase 21 and Phase 22 reports for exact artifact sizes, SHA-256 values, reproducible
rebuild results and final commands, and
[the Phase 23 CI record](evidence/phase-23/remote-ci.md) for the candidate hashes of the
tested commit. The packaging workflow produces candidates and uploads
review artifacts only; it cannot create a tag, GitHub Release or AMO submission.

Without a signed artifact:

```sh
npm run native:package                       # reproducible candidates into release/native
npm run native:release-check -- --reproduce   # independent rebuild, byte-for-byte comparison
sha256sum release/native/*
```

With one, after the signing runbook has produced and verified it:

```sh
CATP_SIGNED_XPI=<signed>.xpi CATP_UNSIGNED_CONTROL=release/native/…-unsigned.xpi \
  FIREFOX=<firefox> node tools/native/verify-installed.mjs \
    --archive release/native/catpuccin-stylus-native-0.2.0-linux-amd64.tar.gz
node tools/native/package-release.mjs \
  --signed-xpi <signed>.xpi --signed-evidence <evidence>/installed.json
sha256sum release/native/*
```

Release approval requires successful remote CI for the exact released commit, approved
unlisted signing, signature/content validation and the final signed-XPI installation gate —
the commands above, with the [Phase 23 plan](evidence/phase-23/plan.md) as the checklist.
For 0.2.0 all of these exist and are recorded in [Phase 25](evidence/phase-25/report.md);
the signed release artifacts are published from the tag `native-v0.2.0`. The unsigned
candidate stays in `release/native/` (and in the archive) for reproduction only.
