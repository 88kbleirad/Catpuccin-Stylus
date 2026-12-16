# Phase 20 installed lifecycle evidence

Historical result at baseline `0668a3be91`. See [Phase 20.1](../phase-20.1/installed.md)
for actual installed-systemd PASS and current strict entrypoints. The fallback and
exit behavior described below apply to the earlier gate only.

Measured on 2026-12-16. **Actual installed full chain: BLOCKED. Reachable lifecycle: PASS (33 assertions each on Firefox 162.0 and Firefox 128.0 ESR).** The gate does not promote a manually launched daemon or `systemd-socket-activate` into a systemd installation pass.

## Reproduction and result contract

From the repository root, with production native CSS already generated:

```sh
FIREFOX=/var/tmp/catp16/firefox/firefox NATIVE_EVIDENCE_DIR=/tmp/catp20-installed-evidence node tools/native/verify-installed.mjs
FIREFOX=/var/tmp/catp20/ff128/firefox/firefox NATIVE_EVIDENCE_DIR=/tmp/catp20-installed-128-evidence node tools/native/verify-installed.mjs
```

Both commands completed in approximately ten seconds and returned **2**:

```text
REACHABLE_LIFECYCLE PASS — 33 assertions
INSTALLED_FULL_CHAIN BLOCKED: actual installed systemd chain: private systemd exited 1: no accessible console diagnostics; delegated writable cgroup required
```

`NATIVE_EVIDENCE_DIR` receives `installed.json`, containing `gate`, `fullChain`, `reachableLifecycle`, `checks`, `firefox`, and the manager blocker. It contains no page contents, preferences, profile paths, extension identifiers for a real user, or browsing history. Raw stdout uses only a gate-created profile and synthetic configuration. Successful checks do print that synthetic state and its random runtime paths.

Exit **0** requires a newly spawned real private `systemd --user`, activation by the Phase 19 installer, the real temporary extension running in Firefox, installed native host, installed daemon, rendered chrome palette and dedicated website CSS, restart recovery, and successful uninstall restoration. Exit **2** means unavailable infrastructure and explicitly blocked full chain; reachable checks still execute. Exit **1** means a reachable assertion or execution failed and must fail CI. The parent gate may record exit 2 and continue independent browser checks, but must preserve the BLOCKED conclusion. It must never treat exit 1 as an infrastructure skip.

Without `FIREFOX`, the filesystem/daemon lifecycle still runs; the shutdown-persisted preference is then simulated and labelled `PREF_PERSISTENCE SIMULATED`. That path cannot produce full-chain PASS. No simulation was used in either recorded browser run above.

## What the reachable browser runs proved

Each run created one private temporary home, profile, XDG configuration/state/data/runtime tree and dynamic Marionette port. Firefox ran headless, so no operator display was borrowed. The gate invoked the actual Go Phase 19 `install --home ... --source ... --profile ... --force`, then used its installed binary, registered native messaging manifest and installed host symlink. It did not replace the installer with the earlier Node installer or rewrite a fake native manifest.

The gate checked clean installation; a second installation preserving the committed state, original chrome undo record and policy bytes; an actual Firefox temporary extension installed through Firefox's AddonManager; the exact installer profile being opened; the managed effective stylesheet preference; a real installed host connection; daemon revision/generation convergence; the rendered toolbar base colour; and GitHub's rendered body background and `--bgColor-default` with a matching installed dedicated CSS record. Both latte and frappe were measured.

It stopped and restarted the installed daemon while Firefox stayed running, waited for convergence, changed flavour, and checked rendering again. It gracefully quit Firefox and asserted that Firefox really wrote the managed `true` into `prefs.js`. It relaunched the same real profile with the temporary extension and proved state convergence again, then quit before uninstalling.

Uninstall restored the pre-existing `userChrome.css` and `user.js` byte for byte, restored the original explicit false in `prefs.js`, preserved an unrelated Firefox preference, chrome file, systemd unit and application policy, and retained application state. It removed the installed executable and native host registration. A third real Firefox startup read the effective stylesheet preference as false. Finally, a new install after uninstall loaded the retained flavour and policy, and a second uninstall still restored the original chrome and `user.js` bytes.

## Private systemd investigation

The gate spawns `/usr/lib/systemd/systemd --user --log-target=console` with a gate-owned HOME, XDG runtime/config/data/state, `SYSTEMD_UNIT_PATH`, `DBUS_SESSION_BUS_ADDRESS`, and `SYSTEMD_BUS_ADDRESS`. It only invokes `systemctl --user` after the private runtime's `systemd/private` socket exists. No operator manager or persistent user unit is contacted or changed. Every child process group is stopped before temporary trees are removed; systemd's mode-000 inaccessible nodes are made removable only inside the gate-owned tree.

The installed systemd reports version **257 (257.13-1~deb13u1)**. Starting its private user manager returned **1**. A scoped `strace -f` of that private manager identified the cause: `mkdir` of its current session cgroup's `init.scope` returned **EACCES**. A separate user/mount/PID namespace attempt with `unshare --user --map-root-user --mount --pid --fork --mount-proc` and a private tmpfs `/run` also returned **1**. Namespaces are available, but this did not provide the writable delegated cgroup needed by the user manager. The probes left no live manager or temporary tree.

Consequently, the recorded browser runs used the installed binary's foreground daemon for independent reachability evidence. The actual installer-created units, manager-owned socket activation, unit restart and manager-driven uninstall were not verified in this environment. On an environment where the private manager starts, the gate explicitly adds `--systemd` to the actual installer and uses that manager's socket/service restart path. That branch remains unverified here.

## Defects fixed and focused checks

Firefox applies `user.js` at startup and persists those values into `prefs.js` at shutdown. The old rollback removed only the managed block, leaving the effective preference true after the next startup. The chrome record now captures the original saved boolean or absence and the original `user.js`. Rollback restores the saved preference if it still has the managed true value, keeps unrelated assignments and a later explicit false, restores unchanged original `user.js` bytes including whitespace-only files, and preserves unrelated later user edits. Existing schema-1 records remain readable; a legacy record can remove the managed saved value but cannot recover the distinction between an originally absent preference and explicit false. Both remain effectively disabled. Firefox must be stopped while rollback edits its saved preferences.

Malformed messages had a reader/output-lock deadlock: a refusal written synchronously by the host's frame reader could block behind a push while the extension was writing the acknowledgement that only that reader could accept. Refusals now use the ordered worker, leaving the reader free to settle replies. A deterministic pipe regression starts a push holding the output lock, sends malformed JSON before reading the push, and requires the acknowledgement to be accepted within one second. It does not retry the failed interaction. The process verifier also waits for `close` so stdout and stderr are drained before assertions, with an explicit five-second process deadline. Its permission coverage assertion follows routing domains and wildcard subdomain matching rather than the old six-permission count.

Commands run after the final edits affecting these checks:

```sh
gofmt -w native/go/internal/chrome/install.go native/go/internal/chrome/install_test.go native/go/internal/host/host.go native/go/internal/host/host_test.go
go -C native/go test ./internal/chrome ./internal/host -run 'Test(Rollback|InstallRespectsAPreferenceAlreadyEnabled|PrefValue|UnknownAndMalformed|MalformedMessageDoesNotBlock)' -count=1 -timeout=25s
node tools/native/verify-host.mjs
go -C native/go test ./internal/install -run 'Test(UninstallRemovesOnlyOwnedArtifacts|FailedReinstallKeepsThePreviousInstallation|ReinstallAfterSourceChangeReplacesOurFile)' -count=1 -timeout=20s
```

Results: chrome **PASS** (0.007s), host **PASS** (0.020s), host process verifier **PASS 71 assertions**, directly affected install callers **PASS** (0.091s). No complete Go suite or full native gate suite was executed for this slice.

This gate visits public GitHub over HTTPS and fails if that reachable measurement fails; it does not replace an unavailable site with a fixture or silently narrow that assertion. It verifies two flavour transitions on one installed profile, not the separate coverage, multi-profile, resource or all-four-flavour gates owned by the parent.
