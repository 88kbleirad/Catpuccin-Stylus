# Phase 21 — release archive installed integration

Preliminary production-artifact integration **PASS** on Mozilla Firefox 128.0esr and Mozilla Firefox 162.0, Linux amd64. Each run completed **391 assertions**, returned **0**, and removed its transient unit and private filesystem tree. **Signed final integration is BLOCKED:** no signed XPI was supplied. The real production unsigned XPI was installed temporarily through Firefox's AddonManager; these results do not establish signed installation or distribution readiness.

The installed application reports `catpuccin-stylus 0.2.0 (protocol 1)`. The production XPI and Native Messaging allowlist both use the existing stable ID `catpuccin-stylus@local`.

## Artifact and invocation

The measured archive was `release/native/catpuccin-stylus-native-0.2.0-linux-amd64.tar.gz`, SHA-256 `b5b56b67e2b5c03dd10b22f02f6ab6a5bff054c4c77170a07462349733195bd7`. Its embedded production XPI matches `release/native/catpuccin-stylus-native-0.2.0-unsigned.xpi`, SHA-256 `af1ced2f5d6f7ef98fecac2b26df909b0af4f810ced6b14bbc590f2a549c3cb1`.

```sh
HOME=/data/home \
XDG_RUNTIME_DIR=/run/user/1000 \
DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus \
TMPDIR=/tmp \
FIREFOX=/var/tmp/catp20/ff128/firefox/firefox \
NATIVE_EVIDENCE_DIR=/var/tmp/catp21-release-128 \
node tools/native/verify-release-installed.mjs \
  --archive /data/home/Catpuccin-Stylus/release/native/catpuccin-stylus-native-0.2.0-linux-amd64.tar.gz
```

The Firefox 162 invocation substitutes `FIREFOX=/var/tmp/catp16/firefox/firefox` and `NATIVE_EVIDENCE_DIR=/var/tmp/catp21-release-162`. Raw outputs are `/var/tmp/catp21-release-128.log`, `/var/tmp/catp21-release-162.log` and `installed.json` in each evidence directory. These `/var/tmp` files are local execution evidence, not shipped artifacts.

| Browser | Assertions | Runtime reported by systemd | Exit | Final chain |
| --- | ---: | ---: | ---: | --- |
| Firefox 128.0esr | 391 | 46.307 seconds | 0 | PASS |
| Firefox 162.0 | 391 | 41.339 seconds | 0 | PASS |

The release entrypoint requires `--archive` or `CATP_RELEASE_ARCHIVE`; it never compiles Go or assembles an extension. The existing `verify-installed.mjs` entrypoint also accepts an archive. With no archive it first packages a disposable release candidate for the development baseline, then invokes the same isolated archive gate. That preparation occurs before the installed runtime begins.

## Runtime isolation and actual browser observations

The launcher extracts the archive outside `/tmp` and `/var/tmp`, because the production daemon uses `PrivateTmp=yes`. Its binary is `<extract>/bin/catpuccin-stylus`; its explicit installer source is `<extract>/share/catpuccin-stylus`, including `systemd/`, tables, generated CSS, and the production XPI. All installer and browser subprocesses use the private sandbox as their working directory.

The launcher copies only its verification scripts into the sandbox, then starts a delegated transient user unit with `InaccessiblePaths` covering the entire source checkout. Both browser runs asserted that `native/go/go.mod` was inaccessible. The installed program therefore could not obtain installer resources or runtime data from the checkout. No Go build ran inside either release gate.

Each run used an actual private `systemd --user` manager, a separate session bus, isolated HOME/XDG directories, and a new Firefox profile. Socket activation started the installed daemon, which inherited the socket and completed `Type=notify`, `NotifyAccess=main`, and READY=1. The actual socket node was mode 0600 and its directory 0700. The service's ExecStart referenced the installed executable and `daemon --systemd`.

Marionette installed the archived production XPI, checked the exact Firefox profile, and read the rendered production `status.html`. The gate did not use extension debug messages, a host debug socket, or test-extension assembly. The production status page reported `catpuccin_stylus — connected`; its generation and revision matched the installed CLI. Its dedicated-sheet table reported the GitHub sheet, flavor, positive CSS byte count and insert count. The gate waits for the page's own periodic refresh to display those observations.

A separate real GitHub tab stayed open while the status page was inspected. Both browser versions measured the toolbar background, GitHub body's computed background, and GitHub's `--bgColor-default` token against the archived palette:

| Flavor | Toolbar and GitHub background | GitHub token | Status page sheet bytes |
| --- | --- | --- | ---: |
| Latte | `rgb(239, 241, 245)` | `#eff1f5` | 10620 |
| Frappé | `rgb(48, 52, 70)` | `#303446` | 10634 |
| Macchiato | `rgb(36, 39, 58)` | `#24273a` | 10637 |
| Mocha | `rgb(30, 30, 46)` | `#1e1e2e` | 10633 |

## Upgrade, persistence, availability and rollback

For each of all four flavors, the gate selected it through the installed CLI, measured the real browser paint, quit Firefox to flush its preferences, and ran the archive installer again. This is a **same-version archive replacement/reinstall**, not evidence of migration from a separately supplied older release. Committed state, policy bytes, and that installation's original chrome rollback record remained unchanged. Installed flavor/routing/generic tables and all four GitHub CSS paths remained available.

Each flavor then underwent uninstall and fresh installation. Uninstall restored the pre-existing `userChrome.css` and `user.js` byte for byte, restored the explicit false stylesheet preference in persisted `prefs.js`, and retained application state and policy. Fresh installation preserved those state bytes, activated through real systemd, and painted the retained flavor after a new Firefox launch with the production XPI. Each loop measured the actual toolbar, GitHub page and status page again.

A daemon restart while Firefox was running changed its main PID, completed readiness again and preserved state. Graceful Firefox shutdown persisted the managed preference as true; a later real startup after uninstall read its restored effective false. Unrelated Firefox preference, chrome file, systemd unit, policy and state survived uninstall. Final removal left no installed daemon/host process, service/socket unit, enablement link, installed binary, Native Messaging manifest or control socket. Both private managers exited; both evidence records reported zero children, transient `LoadState=not-found`, and private tree removal.

## Firefox 128 `Result=resources` investigation

Phase 20.1's recorded Firefox 128 attempt failed during daemon activation **before Firefox launched**, with `Result=resources`, `ExecMainCode=0` and `ExecMainStatus=0`. Its evidence described an exhausted root filesystem and did not establish the precise failing system call. The retained user journal only records the outer gate's nonzero exit; it does not supply a more specific historical cause.

At the beginning of this work, `/` and `/var/tmp` still had only 24 MiB free. The parent removed only known earlier verification caches and reported roughly 794 MiB available there. No host directory permissions or system configuration were changed. A subsequent scoped extracted-artifact activation reached READY=1 and launched Firefox 128; the completed production-XPI run then passed the entire installed chain. The historical resource failure is **not reproduced after storage cleanup**. Storage exhaustion remains the supported environmental explanation, not a proven identification of its exact internal systemd failure.

## Controlled missing-font doctor

Both runs executed the installed binary's `doctor --profile <private-profile> --json` with a private fontconfig file naming only an empty gate-owned font directory and cache. No system fonts were removed, no system fontconfig was changed, and the browser runs retained their normal font environment. The doctor returned **0** and an actionable `typography` **warn**:

```text
the system resolves "Maple Mono NF CN" to ""; install the Maple Mono NF CN font (the release archive, or your package manager) and run `fc-cache -f`
```

This establishes detection of an unavailable Maple family under a controlled font environment. It does not establish behavior of every fallback font. The measured binary's reference to “the release archive” was misleading because these native archives do not include Maple font files; the parent corrected the doctor message to point at the official `MapleMono-NF-CN.zip` and `~/.local/share/fonts`. The candidate was rebuilt after that change and both browsers were re-measured against the new archive (391 assertions each). Installing Maple separately is required to obtain that family.

## Final candidate re-run

After the doctor wording fix, the palette/generic staging work and the relocation of
candidates to `release/native/`, the parent rebuilt the candidates and re-ran the archive
gate against the final artifact on both browsers:

| Browser | Assertions | Installed full chain |
| --- | ---: | --- |
| Firefox 162.0 | 391 | PASS |
| Firefox 128.0esr | 391 | PASS |

The measured archive was `release/native/catpuccin-stylus-native-0.2.0-linux-amd64.tar.gz`,
SHA-256 `b5b56b67e2b5c03dd10b22f02f6ab6a5bff054c4c77170a07462349733195bd7`, carrying the
production XPI with SHA-256
`af1ced2f5d6f7ef98fecac2b26df909b0af4f810ced6b14bbc590f2a549c3cb1`.

After the [protocol minimization](protocol-necessity.md) changed the extension, the
candidates were rebuilt and both browsers were measured again against the new archive,
SHA-256 `5511bda8c48856b6f84563c2b12ceb90feb1ffd9a9104cc278e3e2c7c08348e1`, carrying the XPI
with SHA-256 `066ffb1e5edef5c29ede0718ba67e9db8610b6b9e92b5072b7898d053a412f20` (evidence
`/var/tmp/catp21-minimized-installed-162` and `-128`): `REACHABLE_LIFECYCLE PASS — 391
assertions`, `INSTALLED_FULL_CHAIN PASS` and `INSTALLED_SYSTEMD_CLEANUP PASS` on both, with
`transientLoadState: not-found` and the private tree removed. The earlier revision's
evidence directories were `/var/tmp/catp21-release-128` and `/var/tmp/catp21-release-162`.
