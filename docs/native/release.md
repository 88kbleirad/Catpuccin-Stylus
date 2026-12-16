# Native Linux release candidate

Native version **0.2.0**, wire protocol **1**. The existing Stylus collection remains
version **1.4.0** with its existing `dist/` and `experimental/` channels. Native release
files live separately under `release/native/`; they do not replace the Stylus artifacts.

This is a local release candidate. The extension is currently **unsigned**; signed
permanent Firefox installation and successful remote CI are release approval gates,
not completed claims. Do not distribute the unsigned candidate as a permanently
installable Firefox add-on or disable Firefox signing checks.

## Prerequisites and compatibility

Use Linux with a normal non-root user, a working systemd user manager/session bus,
a writable user runtime directory and native Firefox. The daemon uses Unix sockets,
not a TCP service. No root install is required. A desktop session normally provides
`XDG_RUNTIME_DIR` and the user bus; check `systemctl --user is-system-running`.

| Target | Evidence scope |
| --- | --- |
| Linux amd64, Firefox 162 | Real installed production units and four-flavor chrome/content lifecycle passed in Phase 20.1; Phase 21 archive results are recorded in its evidence |
| Linux amd64, Firefox 128 ESR | Chrome/font compatibility passed previously; the Phase 20.1 installed attempt failed before browser launch with `Result=resources`; see Phase 21 evidence for the final investigation |
| Linux arm64 | Release cross-compilation target; runtime compatibility is NOT VERIFIED |
| Firefox Snap / Flatpak | NOT VERIFIED; sandboxed Native Messaging paths and host execution may differ; do not assume standard-profile registration applies |
| Authenticated websites | NOT VERIFIED without their authenticated DOM; public-page evidence does not establish logged-in support |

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
`share/catpuccin-stylus`, extension candidate and license/notices. Use this extracted
root when following the next instructions; no repository checkout, Node or Go compiler
is required to install or run the release executable.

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
The extension requires Firefox 128.0 or newer, independently of which environments
have full installed-lifecycle evidence.

A release Firefox requires a **Mozilla-signed XPI** for permanent installation. Once
authorized signing has produced that file, open `about:addons`, choose the gear menu
→ **Install Add-on From File**, and select the signed XPI. The current
`catpuccin-stylus-native-0.2.0-unsigned.xpi` is for review and temporary developer
validation only. `about:debugging` temporary installation does not establish permanent
signed-install compatibility and disappears at browser restart.

Signing has not been submitted. The operator must explicitly authorize an **unlisted**
AMO signing submission for the frozen ID, possess an AMO developer account that may
manage that ID, accept Mozilla's developer terms and provide JWT issuer/secret securely
outside the repository. Credentials must never be pasted into tracked files, build
logs or release archives. A signed result still requires content/signature inspection
and the final installed archive gate. An unlisted signing submission is not a public
AMO listing; a public listing requires separate authorization. No signing command is
run automatically by the candidate build or CI.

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
unit hardening or changing host cgroup permissions. An unavailable profile, font or
restricted web page should not be described as verified coverage.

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
See the Phase 21 report for exact artifact sizes, SHA-256 values, reproducible rebuild
results and final commands. The packaging workflow produces candidates and uploads
review artifacts only; it cannot create a tag, GitHub Release or AMO submission.

Release approval requires successful remote CI for the exact proposed commit, approved
unlisted signing, signature/content validation and a final signed-XPI installation gate.
Until those exist, signed-extension integration and public distribution are **BLOCKED**.
