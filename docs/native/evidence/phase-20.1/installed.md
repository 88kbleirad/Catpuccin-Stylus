# Phase 20.1 installed systemd validation

Measured on 2026-12-16 against the Phase 20 baseline `0668a3be91` plus this scoped gate update. **Firefox 162.0: actual installed full chain PASS, 89 assertions, exit 0, 18.41 seconds.** The installed production socket and service ran under a real private user manager. No foreground daemon, mock, `systemd-socket-activate`, production unit override, privilege escalation or persistent manager configuration change was used.

## Reproduction and entrypoints

Run from the repository root with the production native CSS already generated:

```sh
TMPDIR=/tmp FIREFOX=/var/tmp/catp16/firefox/firefox \
  NATIVE_EVIDENCE_DIR=/tmp/catp201-installed-162-evidence \
  node tools/native/verify-installed.mjs
```

The explicit launcher is equivalent:

```sh
TMPDIR=/tmp FIREFOX=/var/tmp/catp16/firefox/firefox \
  NATIVE_EVIDENCE_DIR=/tmp/catp201-installed-162-evidence \
  node tools/native/verify-installed-systemd.mjs
```

Both entrypoints require systemd. The original entrypoint now delegates automatically; it cannot fall back to a foreground daemon or simulate Firefox preference persistence. Missing Firefox or a failed reachable lifecycle fails the gate. Failure to invoke the launcher itself returns 2; an executed gate failure returns 1. Exit 0 requires the complete installed browser lifecycle and successful wrapper cleanup.

The launcher invokes this command structure, passing isolated HOME/XDG variables and the selected Firefox path with `/usr/bin/env`:

```sh
systemd-run --user --wait --collect --pipe \
  --unit=catpuccin-installed-<unique>.service \
  --property=Delegate=yes --working-directory=<repository> \
  /usr/bin/env -u SYSTEMD_BUS_ADDRESS -u DBUS_SESSION_BUS_ADDRESS \
  HOME=<temporary-home> XDG_RUNTIME_DIR=<private-runtime> ... \
  dbus-run-session -- <node> tools/native/verify-installed.mjs
```

Only this temporary launcher unit is submitted to the existing user manager. Inside its delegated cgroup, `dbus-run-session` provides a working private session bus and the gate starts `/usr/lib/systemd/systemd --user --log-target=console`. `SYSTEMD_BUS_ADDRESS` points `systemctl --user` at `<private-runtime>/systemd/private`; installation uses the real production Go `install --systemd` and uninstall commands. The manager must report `running`, and the private session bus must answer `org.freedesktop.DBus.GetId` before installation.

The temporary installation tree is created beneath the current user's home and removed at completion. Its HOME, profile, XDG directories, installed files and systemd unit directory are isolated. This location is necessary because the unchanged production service has `PrivateTmp=yes`: putting its executable and state beneath `/tmp` made activation fail in a scoped experiment. `TMPDIR=/tmp` still controls build scratch. No actual Firefox profile is opened and no existing user unit is installed, enabled, stopped or rewritten.

## Observed production properties

The successful Firefox 162 run used UID **1000**, delegated launcher unit `catpuccin-installed-403808-1797425665189.service`, and cgroup:

```text
0::/user.slice/user-1000.slice/user@1000.service/app.slice/catpuccin-installed-403808-1797425665189.service
```

The session bus answered `GetId`, and the private manager was healthy. Both installed unit `FragmentPath` values pointed beneath the gate-owned `.config/systemd/user` directory; the service `ExecStart` pointed to the gate-installed binary and included `daemon --systemd` plus the installer-rendered absolute socket/state/config/flavor paths. The service main PID was **405068** at initial readiness.

| Measurement | Observed value |
| --- | --- |
| Socket `ActiveState` | `active` |
| Socket `SocketMode` | `0600` |
| Socket `DirectoryMode` | `0700` |
| Socket `RemoveOnStop` | `yes` |
| Actual socket node mode | `0600` |
| Actual socket parent mode | `0700` |
| Service before the first client | `inactive`, zero installed daemon processes |
| Daemon status after the first client | `socketActivated: true` |
| Service `Type` | `notify` |
| Service `NotifyAccess` | `main` |
| Service after activation | `active`, live `MainPID` |
| Registered native host | exact installed `catpuccin-stylus-host` path |
| Manifest `allowed_extensions` | `catpuccin-stylus@local` |
| Firefox native host | real installed host process observed |

The `inactive` service and zero-process check occurs before the first status connection. The connection activates the installed service; reaching `active` with `Type=notify` proves the real daemon satisfied readiness. No direct daemon launch appears in this gate.

## Actual browser rendering and lifecycle

Firefox opened the exact installer-owned profile and installed the real temporary extension through AddonManager. The gate waited for the installed host's debug state and the daemon's generation/revision to converge, then measured the browser's `#nav-bar` computed background and the public GitHub page's body background and `--bgColor-default`. The extension also reported a matching dedicated GitHub CSS injection with nonzero bytes.

| Flavor | Chrome and GitHub body background | GitHub token | Dedicated injected bytes |
| --- | --- | --- | --- |
| Latte | `rgb(239, 241, 245)` | `#eff1f5` | 10620 |
| Frappé | `rgb(48, 52, 70)` | `#303446` | 10634 |
| Macchiato | `rgb(36, 39, 58)` | `#24273a` | 10637 |
| Mocha | `rgb(30, 30, 46)` | `#1e1e2e` | 10633 |

While Firefox remained running, `systemctl --user restart catpuccin-stylus.service` changed the main PID, completed READY=1 again, and preserved committed state bytes and the selected Latte flavor. The extension reconnected and converged. The next three selections rendered all remaining flavors. Graceful Firefox shutdown actually persisted the managed stylesheet preference as true in `prefs.js`. Restarting the same real profile with the extension recovered Mocha, and both browser chrome and GitHub were measured again.

Reinstall preserved state, the original chrome rollback record and policy bytes. Uninstall restored the original `userChrome.css` and `user.js` byte for byte, restored the saved explicit false in `prefs.js`, and retained an unrelated Firefox preference, chrome file, systemd unit, policy and application state. A subsequent real Firefox startup read the effective stylesheet preference as false. A fresh install loaded retained Mocha state and policy; a second uninstall again restored the originals.

After each uninstall the gate observed zero processes with the installed daemon or native-host executable, no control socket, no host debug socket, no installed service/socket files or socket enablement link, and both units `LoadState=not-found`, `ActiveState=inactive`. At final teardown the private manager exited and the tracked child set was empty. The outer transient unit was automatically unloaded (`LoadState=not-found`) and the temporary installation tree was removed.

Successful terminal result:

```text
REACHABLE_LIFECYCLE PASS — 89 assertions
INSTALLED_FULL_CHAIN PASS
Main processes terminated with: code=exited, status=0/SUCCESS
Service runtime: 18.246s
INSTALLED_SYSTEMD_CLEANUP PASS: {"transientUnit":"catpuccin-installed-403808-1797425665189.service","transientLoadState":"not-found","privateTreeRemoved":true}
```

Machine-readable measurements are written to `NATIVE_EVIDENCE_DIR/installed.json`, including mode, non-root UID/cgroup, private bus response, installed unit properties, Firefox version, actual rendered values, assertion count, manager/child shutdown and outer cleanup. The file contains synthetic profile/runtime paths and public GitHub measurement metadata, not an actual user's profile or browsing history.

## Other scoped runs and limits

An initial Firefox 162 run using the delegated wrapper passed **87 assertions in 18.61 seconds**. The final successful run above added explicit non-root and installed native-host process assertions plus captured rendering values. Subsequent gate changes only improve activation failure diagnostics and accept the private manager's transient `initializing`/`starting` states while waiting for `running`.

Firefox 128 was attempted with:

```sh
TMPDIR=/tmp FIREFOX=/var/tmp/catp20/ff128/firefox/firefox \
  NATIVE_EVIDENCE_DIR=/tmp/catp201-installed-128-evidence \
  node tools/native/verify-installed-systemd.mjs
```

The private manager and installed socket started, but activation failed **before Firefox launched**, with service `Result=resources`, `ExecMainCode=0`, `ExecMainStatus=0` and client connection reset. The host root filesystem, which contains `/var/tmp`, was measured at zero available bytes. A further attempt after the parent removed its own temporary files still returned the same service resource result. Each failed run returned **1**, recorded failure rather than PASS, and completed outer unit/tree cleanup. The exact resource failure cause was not established. **Firefox 128 is not claimed as validated in Phase 20.1.** The required Firefox 162 installed chain is verified.

Public GitHub availability is required; the gate does not substitute a fixture. These assertions cover the installed systemd chain and all four flavor base colors on one real website/profile. Optional permission grant/deny/revoke UI, broader website coverage, signing, publication and release operations are outside this evidence slice. No full suite was run.
