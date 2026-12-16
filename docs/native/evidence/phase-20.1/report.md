# Phase 20.1 — final installed runtime validation

Baseline `0668a3be91`; Phase 19 checkpoint `b64d287`. Final result: installed production systemd lifecycle **PASS** on Firefox 162; real optional permission UI lifecycle **PASS**. No unresolved implementation blocker was found in the scoped final review after the fixes below. This is integration readiness evidence, not signed-distribution approval or a claim of authenticated website coverage.

## Environment and the earlier EACCES

The current non-root user is UID 1000. PID 1 is systemd; the existing user manager reports `running`, systemd 257.13, and its session bus answers D-Bus requests. Firefox 162.0 and 128.0esr are installed; Fontconfig resolves Maple Mono NF CN Regular.

`/proc/self/cgroup` places the shell in `/user.slice/user-1000.slice/session-9009.scope`, whose directory and `cgroup.procs` belong to root and are not writable by UID 1000. This explains the earlier private manager's `mkdir(init.scope)` EACCES. In contrast, `/user.slice/user-1000.slice/user@1000.service` belongs to the user and `systemctl show user@1000.service` reports `Delegate=yes`. A disposable `systemd-run --user --wait --collect --pipe --property=Delegate=yes` unit placed the probe in that delegated subtree. Inside it, a new manager with private HOME/runtime and `dbus-run-session` reported `running`, answered bus GetId and exited successfully; the unit auto-collected to `not-found`. No cgroup permissions or persistent system configuration were changed.

The strict installed gate now uses that launch mechanism. Its installed HOME must be outside `/tmp` and `/var/tmp` because the unchanged production unit uses `PrivateTmp=yes`. Build scratch may use `TMPDIR=/tmp`. Invoke it from the normal user environment, not from a shell that sourced a previous browser runner's private HOME/runtime. It requires an existing functioning user manager, delegated writable subtree, session bus tools, systemd user namespace/sandbox support, Go/Node, generated native CSS, Firefox and network access to public GitHub. Insufficient disk space or unavailable unit sandbox resources remains an execution failure, not a substituted daemon pass.

## Installed production chain

[Detailed installed evidence](installed.md) describes the production unit properties and every lifecycle assertion. After the final host policy fix and launcher font-environment forwarding, the parent ran:

```sh
HOME=/data/home XDG_RUNTIME_DIR=/run/user/1000 \
DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus SYSTEMD_BUS_ADDRESS= \
FONTCONFIG_FILE=/tmp/catp201-fonts.conf TMPDIR=/tmp \
FIREFOX=/var/tmp/catp16/firefox/firefox \
NATIVE_EVIDENCE_DIR=/tmp/catp201-installed-final \
node tools/native/verify-installed.mjs
```

Result: **89 assertions, exit 0, 18.39 seconds**, `INSTALLED_FULL_CHAIN PASS`, `INSTALLED_SYSTEMD_CLEANUP PASS`. The production service remained inactive with zero daemons before the first client, then activated through the installed socket, reported inherited socket activation and reached `Type=notify`, `NotifyAccess=main` readiness. Actual socket mode was 0600 and parent directory 0700. Firefox spawned the registered installed host, reached the installed daemon, and rendered all four flavor base colors in chrome and public GitHub without reload for switching. Daemon restart and real Firefox restart retained state. Uninstall restored original chrome/user.js bytes and effective prefs.js false, preserved unrelated files/config/state, removed sockets and processes, and left both units unloaded/inactive. Reinstall and second uninstall passed too. The outer transient unit ended `not-found` and its private tree was removed.

No foreground daemon, mock manager or systemd-socket-activate participated in this gate. The earlier foreground results remain historical only. A separate Firefox 128 attempt failed during service activation, before Firefox ran (`Result=resources`); root storage was exhausted and the exact resource cause was not established. Therefore **Phase 20.1 installed Firefox 128 is NOT VERIFIED**. Phase 20's separate chrome compatibility and reachable-lifecycle results for 128 remain valid with their original scope. The user's 128 and/or 162 environment requirement is satisfied by 162.

## Actual permission confirmation UI

`native/poc/verify-permissions.mjs` drives the status page button through WebDriver, observes Firefox's real `notification-popup` and its all-websites disclosure, then presses the measured native Allow/Deny button rectangle through X11. Firefox's moz-button could not be scrolled by Marionette on this build, so the gate uses a real pointer press; it never sets permission storage or injects a fake UI. Revocation uses the real permission toggle in about:addons, reached through Extensions → extension details → Permissions and data. Permission state is read back through the extension's actual `permissions.getAll` result.

Final command:

```sh
HOME=/data/home XDG_RUNTIME_DIR=/run/user/1000 \
DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus \
FONTCONFIG_FILE=/tmp/catp201-fonts.conf TMPDIR=/tmp \
npm_config_cache=/data/home/.npm \
FIREFOX=/var/tmp/catp16/firefox/firefox \
POC_DISPLAY=:125 POC_MARIONETTE_PORT=2925 \
NATIVE_EVIDENCE_DIR=/tmp/catp201-permission-final-font \
node tools/native/verify-browser.mjs native/poc/verify-permissions.mjs
```

Result: **22 assertions, exit 0, 7.17 seconds**. The default optional broad grant was absent; Deny kept it absent; Allow granted `https://*/*`; about:addons revocation removed it. Dedicated GitHub routing remained active through each permission change. The configured example.com fallback stayed available under its existing specific permission after broad revocation. Reloading policy to `genericFallback: off` removed the generic sheet while retaining the dedicated adapter; switching back to `opt-in` restored it. The extension error badge stayed empty. Granting broad access does not expand `generic.json` domains, and the status page now explains that boundary accurately.

The final readable confirmation screenshots and log are in `/tmp/catp201-permission-final-font/`. They show only the isolated extension status page and public GitHub/example.com tab titles. The screenshots were inspected visually; no account, credential, actual profile or authenticated content was used. The runner removed its private browser/profile tree and stopped its own children. The permission UI gate is now part of the default native browser gate list and available as `native:permissions` in an existing isolated runner.

## Defects, mechanisms and alternatives

- **Policy reload lost at the host:** the daemon correctly broadcasts policy changes without advancing the persisted selection revision. The host previously deduplicated solely on generation/revision, silently dropping fallback off/on. It now includes policy equality in that decision. A consumer regression covers opt-in → off → opt-in at the same revision and preserves deduplication for identical input. The actual permission/policy browser scenario passes without a flavor mutation or artificial retry. Advancing theme state for policy changes would change the existing state contract unnecessarily.
- **Protocol test race:** the stale-socket test sent SIGKILL to its binder but immediately started the daemon while the binder could still hold the listener. The final run exposed the timeout. The test now awaits the binder's actual exit before startup; the protocol gate passes 146 assertions. No timeout expansion or unconditional retry was added.
- **CI font visibility:** native CI installed fonts under the original user data directory, then changed browser HOME/XDG. CI now writes an absolute Fontconfig file including normal system config and the installed Maple directory, exports it for subsequent gates, and the delegated installed launcher forwards it. An isolated HOME/XDG Fontconfig check resolved `Maple Mono NF CN|Regular`; the final real permission UI was readable with that setup. Phase 20's InspectorUtils actual-rendered-font evidence remains the font rendering baseline. Remote CI was not run.
- **Strict installed evidence:** the old gate could continue with a foreground daemon. The current entrypoint delegates into a real manager and fails rather than substituting. Assertions cover unit properties, readiness, four flavors and cleanup. Production unit hardening was not relaxed.

The added regression gate/assertions are scoped to the user-requested edge cases; no product features, adapter scope or architecture were expanded.

## Review, verification and readiness limits

Reviewed existing evidence, classification and permissions, installation/rollback ADR, known platform limits, CI native/Styles regression jobs, privacy boundaries and known flaky tests. Historical Phase 20 reports are marked as snapshots and link here; decision 0007 now explains delegation rather than the inaccurate earlier one-manager-per-user inference. Existing Stylus jobs are retained. Native CI runs the actual permission gate and strict installed entrypoint; environment inability remains explicit, and an executed gate defect fails.

Checks after the relevant final edits:

- `go -C native/go test ./internal/host -run 'Test(PolicyReload|HelloPushes|DaemonChange|InjectPayload)' -count=1 -timeout=15s`: PASS, 0.021s.
- `node tools/native/verify-host.mjs`: PASS, 71 assertions.
- `node tools/native/verify-protocol.mjs`: PASS, 146 assertions after the binder-exit fix.
- Strict installed Firefox 162 and real permission UI commands above: PASS.
- actionlint v1.7.7: PASS for the modified workflow.
- Final permission-to-chrome handoff with the same command plus `native/poc/verify-chrome.mjs`:
  PASS permission 22 and chrome 125 assertions, 15.63 seconds. The permission gate explicitly
  deletes its WebDriver session; the next gate establishes a fresh one. InspectorUtils again
  observed Maple Mono NF CN Regular on the live tab for every flavor.
- `npm run lint`: PASS (52 scripts, 133 JSON documents, 17 metadata records, 196 links);
  `npm run check`: PASS for all 17 Stylus adapters; `verify:coverage`: PASS 138 assertions;
  `npm run verify:evidence-privacy`: PASS 117 existing screenshots and three QR symbols,
  none carrying credentials. New temporary permission screenshots were visually inspected.

The remaining documented limits are authenticated site surfaces **NOT VERIFIED**, Snap/Flatpak relocation, browser-wide resource soak, exhaustive navigation/network-error orderings and the separate Phase 21 security-hardening work. These were not silently promoted by the final installed result. Signed installation/distribution, permanent extension-id freeze and publication remain outside this phase and were not performed. A fresh environment needs enough storage, a working normal user manager, writable delegation and sandbox support; no privileged-container or host permission workaround is required by the gate. Within this phase's acceptance scope, the installed and permission gaps are closed on Firefox 162; the disclosed 128 installed attempt remains unverified rather than a claimed pass.
