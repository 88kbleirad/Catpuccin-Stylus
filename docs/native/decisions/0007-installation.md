# 0007 — the native side is installed into the XDG layout, and recorded as it goes

Status: accepted (Phase 19). Implements [implementation-plan.md](../implementation-plan.md)
§4.2 (host registration), §4.4 (profile discovery) and §4.5 (rollback and uninstall), and
the brief's "Linux Installer, Uninstaller & Doctor".

## Context

Until this phase the native side ran out of a checkout: the PoC's
`native/install.mjs` wrote the host manifest into a `HOME` the caller named,
`native/poc/run-firefox-go.sh` put the generated data and the units wherever the gates
needed them, and the systemd units were copied by hand. That is enough for a gate and
nothing else: there was no record of what had been written, no way to remove it, and no
way to tell an installation from a coincidence of files.

Three properties are what separate an installer from a shell script, and each of them is
a decision below rather than an implementation detail:

* **idempotence** — running it twice is not two installations;
* **a record** — every artifact is known by the installation that wrote it, so removing
  the installation is a list rather than a guess;
* **refusal** — a destination that exists and is not ours stops the run instead of being
  overwritten, because silently replacing a file the user authored is the one failure a
  user cannot undo.

Four facts from the earlier phases constrain the design, all of them already documented:

| fact | where it comes from |
| --- | --- |
| `systemd` resolves `%h`, `%S`, `%t` from the **manager's** environment, not from whoever wrote the unit file | `systemd.socket(5)`, [architecture.md](../architecture.md) §3 |
| Firefox requires an **absolute** `path` in a native messaging manifest, allows exactly the extension ids listed, and **spawns the host by that path** (so `argv[0]` is how one binary serves both the CLI and the host) | [MDN native manifests](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_manifests), [decision 0004](0004-native-host.md) |
| the daemon validates flavours against a generated `flavors.json`, and routes from `routing.json` + `generated/<flavor>/<slug>.css` | [decision 0003](0003-native-runtime.md), [state-management.md](../state-management.md) |
| `state.json` and `config.json` are files the **user** owns: the daemon creates them, the user may edit them | [state-management.md](../state-management.md) §7, [implementation-plan.md](../implementation-plan.md) §4.5 |

## Decisions

1. **The layout is resolved, never restated.** `install.ResolveLayout()` calls the same
   `state.ResolvePaths` the daemon and the terminal client use — `$XDG_CONFIG_HOME`,
   `$XDG_STATE_HOME`, `$XDG_DATA_HOME`, `$XDG_RUNTIME_DIR`, each with its environment
   override — and adds `$XDG_BIN_HOME` (or `~/.local/bin`) for the executable. A second
   copy of "where does this application live" is how an installer and its own daemon end
   up disagreeing, and the disagreement shows up as a socket nobody listens on.

2. **The record is journal-ahead, and it is the only authority on what is ours.** Every
   directory, file, symlink and unit is entered in `<data>/install.json` and the record is
   fsynced *before* the step runs, so a run that dies mid-installation leaves a list of
   things to undo rather than a half-installation with no description. The next `install`
   finds `status: installing`, undoes exactly those entries, and starts again: recovery is
   part of `install`, because the process that finds the wreck is the one that can fix it.
   An entry carries the path, the kind, the mode, the SHA256 of the bytes (or the target
   of the symlink), whether the directory was created by this installation, and the
   backups a `--force` run moved aside.

3. **A destination that exists and is not ours is a refusal, not a merge.** The preflight
   lists every conflict and names the flag that authorizes it; with `--force` the file is
   moved to `<path>.catppuccin-backup-<stamp>Z` and the record keeps the name, so an
   uninstall restores the file the user actually had. Two exceptions, both deliberate:
   identical bytes are not a conflict (nothing is lost), and a path the *record* already
   owns is ours to replace.

4. **No path is followed through a symlink inside the installation's own bases.** A
   symlinked destination is refused unless it is the host link this installation creates;
   a symlinked parent inside `$XDG_*`/`$HOME` is refused outright. The guard stops at the
   base the destination belongs to, because reaching `$HOME` through a symlink is the
   machine's business — refusing that would refuse installations that are perfectly
   ordinary today.

5. **The units are rendered with absolute paths and enabled through the manager; a
   machine without a manager still gets an installation.** `install` substitutes every
   path into the shipped templates, refuses a template that still names `%h`/`%S`/`%t`
   outside a comment, asks the manager for `daemon-reload` and
   `enable --now catpuccin-stylus.socket`, and asserts the socket is `active` before it
   records `systemd.enabled`. Where no user manager is reachable (a container, a chroot,
   a session without systemd) the unit files are written, the record says they are not
   active, and `doctor` reports that as **not verified** — the installation is not a lie
   about a manager it could not see.

6. **`--home DIR` is a sandbox, and a sandbox never touches the machine's manager.**
   The flag re-points `HOME` and all four XDG bases into `DIR` (plus
   `XDG_RUNTIME_DIR=DIR/run`), so nothing outside `DIR` is read or written. Because the
   unit files it writes name `DIR`'s paths while the manager would read them from *its*
   search path, activation is off in a sandbox unless the caller passes `--systemd`
   explicitly: enabling a unit whose `ExecStart` points into a temporary directory in the
   user's real manager is exactly the accident the brief forbids.

7. **Firefox integration reuses the pieces that already exist.** The host manifest's
   `path` is `~/.local/bin/catpuccin-stylus-host` — the symlink, not the binary, because
   that name is what makes the one binary answer as the host — with exactly one allowed
   extension id. Profile selection goes through the `chrome` package's `Resolve`/
   `Discover`, and the sheet and the preference are written by `chrome.Install` and undone
   by `chrome.Rollback`: the install package records *which profile* it handed over and
   never reimplements a single line of that lifecycle. A machine whose `profiles.ini`
   lists no default profile is a warning plus a note on how to finish by hand, not a
   failed installation.

8. **An uninstall reverses the record and verifies as it goes.** Files and symlinks go
   newest-first, directories deepest-first (a directory can only go once what was inside
   it is gone), and a file whose bytes changed since the installation is **kept** with a
   line saying so: the user's edit is not ours to delete. `state.json` and `config.json`
   are kept — they are the user's — and `--purge` is the explicit authorization that
   removes them. The record itself is removed last.

9. **A failed run rolls back what that run wrote, and only that.** A reinstall that fails
   halfway gives back the installation it found instead of deleting a working one; a
   first install that fails halfway leaves the directory as it was.

10. **`doctor` speaks four statuses, and "cannot see" is one of them.** `PASS`, `WARN`,
    `FAIL` and `NOT VERIFIED`; the extension's connection is always `NOT VERIFIED`
    (the daemon counts subscribers but cannot see which process a subscriber is, so a
    manifest on disk is not evidence — and the brief says so in as many words), as is the
    font check where `fc-match` does not exist and the manager check where there is no
    manager.

## Consequences

* `install`, `uninstall` and `doctor` are the three commands a user needs; `chrome` stays
  the browser-side pair it was, and `paths` keeps printing the resolved layout.
* Every generated artifact the daemon and the host read is now installed rather than
  assumed: `flavors.json`, `routing.json`, `generic.json` and `generated/<flavor>/*.css`
  under `$XDG_DATA_HOME`, which is what makes the runtime work with no checkout.
* `doctor`'s old checks stay, with their wording; the new ones are the record, the unit
  state, the manifest's `path`/`allowed_extensions`, the recorded hashes of the generated
  stylesheets, the typography and the "cannot see" rows.
* The gate in `native:check` grows by one command; no earlier gate changes its meaning.

## Limits, stated rather than hidden

* **Unsigned extensions stay unsigned.** `install` registers the host; it does not install
  the extension, and it cannot: a release Firefox only loads a signed XPI, and the
  signatures come from AMO (Phase 20). The gate proves the *registration* is exactly what
  Firefox reads, and the live gates load the extension into a test profile the harness
  controls.
* **Persistent user-manager configuration is not changed by a gate.** Phase 20.1
  runs the real installer-created production units under a private user manager and
  session bus, launched inside a disposable `Delegate=yes` transient unit of the
  existing user manager. Earlier direct private-manager startup failed because the
  shell's session cgroup was root-owned; that was a delegation failure, not a
  one-manager-per-user prohibition. The strict `native:installed` gate verifies socket
  activation, readiness, four-flavor Firefox rendering, restarts and uninstall cleanup.
  No foreground daemon or `systemd-socket-activate` substitutes for this result. See
  [Phase 20.1 evidence](../evidence/phase-20.1/installed.md).
* **Snap and Flatpak profile roots** are read by the same discovery code and not exercised
  here, exactly as in [decision 0006](0006-userchrome.md).
* **A sandbox leaves the standard XDG parents behind.** `~/.local`, `~/.local/share` and
  `~/.config` are created as parents of the directories this installation owns and are not
  removed, because they are not ours; the application's own directories are removed when
  they are empty.

## Alternatives considered

| alternative | why not |
| --- | --- |
| keep the binary in the checkout and register that path | an installation that stops working when the checkout moves is not an installation; `--source` covers the "install from a checkout" case without tying the runtime to it |
| symlink the binary into `~/.local/bin` instead of copying it | one `rm -rf` of the checkout breaks the installed application silently, and the systemd unit would exec through a link whose target the record does not describe |
| `systemctl --user link` instead of writing the units | it writes into the manager's own search path, i.e. exactly what `--home` must not do; and the rendered units carry absolute paths the manager would otherwise resolve itself |
| one manager call per unit (`enable` socket *and* service) | the service is `Requires=`/`After=` the socket and is started by activation; enabling both would start a daemon with no listener |
| writing `state.json` and `config.json` at install time | they are the user's files, their defaults live in the daemon, and an installer that writes them turns a first run into an edit of somebody's configuration |
| installing the sheet into **every** discovered profile | the sheet squares chrome and changes fonts, which is a per-profile decision the user should make; the default profile is installed and the rest are reported |
| deleting a file that changed since the installation | it is the user's edit by definition; an uninstall that removes it is worse than one that leaves a line explaining why it did not |
| a `--dev`/`--from-checkout` mode instead of a record | the record *is* what makes the dev case and the packaged case the same code path; a second mode would be a second set of bugs |
| retrying the flaky connection-cap test | the test wrote to the connection before reading the refusal the daemon sends before it closes; reading first asserts the documented behaviour *and* the close, and 40 consecutive runs of the single test pass |

## Verification

* `node tools/native/verify-install.mjs` — **152 assertions** across twelve sections: a
  clean sandbox and its record, the installed units accepted by `systemd-analyze`,
  `--dry-run` leaving the tree unchanged, the installed binary and host link, socket
  activation through `systemd-socket-activate` driven by the installed unit's own
  `ExecStart` with all four flavours switched over the socket, state persistence across a
  daemon restart, idempotence, a refusal that changes nothing, `--force` + backup +
  restore, an uninstall that leaves only what was there before, a reinstall that follows
  the source while refusing a hand-edited file, a sandbox run that leaves the operator's own
  user manager untouched (`LoadState=not-found`), the installed host link speaking the
  extension's native messaging frames against the installed daemon, and the harness
  removing the trees it registered on both a successful and a failing run. Evidence:
  `docs/native/evidence/phase-19/`.
* Go tests in `native/go/internal/install` and `native/go/internal/systemd`: the record's
  round trip, journal-ahead recovery, idempotence, dry-run purity, conflict/force/backup
  and restore, the symlink refusal, uninstall's preservation rules, purge, and the unit
  renderer's refusals.
* The daemon's connection-cap test runs 40 times in a row green
  (`go -C native/go test ./internal/daemon/ -run TestConnectionCapRefusesTheNextClient
  -count=40`), which is the answer to the flaky test the brief names.
