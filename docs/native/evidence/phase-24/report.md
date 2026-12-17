# Phase 24 — the installed unit's sandbox, measured on the platform that runs it

Baseline `b37471b7`, on the branch `release/native-0.2.0` (pull request
[#2](https://github.com/88kbleirad/Catpuccin-Stylus/pull/2)). The phase exists because
remote CI found the installed service unit dying on the runner with
`ExecMainStatus=218` — systemd's `EXIT_CAPABILITIES` — and nothing in the product or the
gate could say which directive caused it. Nothing was merged, tagged, signed or published.

| Claim | Status |
| --- | --- |
| The shipped unit carries no directive the measured platform cannot enforce | PASS — the file-system block sits between `# sandbox:filesystem` and `# sandbox:end` and is removed when the probe measured that the manager applies neither mount |
| The daemon starts under the manager that will run it | PASS — the platform that answered `privileges` starts the unit (Ubuntu 26.04, run [50019250107](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50019250107)); this container's user manager answers `full` and starts it with the block ([`local-probe.txt`](local-probe.txt)) |
| `install` reports the measured set, the record keeps it, `doctor` prints it | PASS — `install.json.sandbox` (`set`, `probed`, `observed`, `reason`), the install report's `sandbox` line, `doctor`'s `sandbox` check |
| The gate fails if the installed unit and the platform's manager disagree | PASS — `verify-installed.mjs` asserts the unit against the recorded set and against `INSTALLED_HOST_SANDBOX` |
| Both chain gates green in remote CI on one commit | PASS — on `989520b9`: CI run [50026257473](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50026257473) (`static gates`, `native runtime and Firefox`, `browser gates`) and Native candidate run [50026257414](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50026257414) (packaging and the installed lifecycle), every job green — see §6 |
| arm64, Snap/Flatpak Firefox, authenticated website surfaces | NOT VERIFIED, unchanged from earlier phases |

## 1. What the platform does — the evidence this phase starts from

[`userns-probe.txt`](userns-probe.txt) is the unedited output of a throwaway diagnostic
workflow (branch `diag/userns-probe`, four runs, branch and workflow deleted afterwards)
on the CI platform: Ubuntu 26.04.1, systemd 259, uid 1001,
`kernel.apparmor_restrict_unprivileged_userns=1`, and an AppArmor profile that is
`audit deny capability, audit deny change_profile, allow userns`. One directive at a time,
in the runner's own user manager:

| Probed | `systemd-run` exit | what it means |
| --- | --- | --- |
| `AmbientCapabilities=` empty, `CapabilityBoundingSet=` empty | 218 | the capability drop itself is fatal there |
| the file-system block as the unit ships it | 218 | fatal as a set |
| `PrivateTmp=yes` alone | 0, `/tmp` still **shared** | accepted and not applied: the dangerous case |
| NoNewPrivileges, RestrictNamespaces, MemoryDenyWriteExecute, SystemCallFilter, RestrictAddressFamilies | 0 | portable |
| the product set minus the capability directives | 0 | portable |

The development container answers the opposite question the same way
([`local-probe.txt`](local-probe.txt)): Debian 13, systemd 257, no AppArmor userns
restriction, `CapPrm`/`CapEff` already `0000000000000000` on a user service, the
file-system block applied (`tmp=private root=ro,relatime`) — and a capability directive
still failing with `218`, which is why that pair is gone from the unit and not merely
conditional. The same file records the trap that produced the first false diagnosis: with
`PrivateTmp=yes`, a `ReadWritePaths=` target under `/tmp` no longer exists inside the
unit's namespace and the unit dies with `226` (`EXIT_NAMESPACE`) — a fact about the path,
not about hardening.

Conclusion the phase acts on: a static unit cannot be correct on both platforms, and the
manager's exit status cannot be trusted to describe the confinement it applied, so the
installer measures the confinement itself.

## 2. What changed

| File | Change |
| --- | --- |
| `native/go/internal/systemd/sandbox.go` (new) | `Prober.Sandbox(writable)` starts one transient user unit (`systemd-run --user --wait --collect --pipe`) carrying exactly the shipped file-system directives and reads the unit's own `/proc/self/mountinfo`; `Set` is `full` only when a private `/tmp` mount and a read-only `/` are both observed. `ApplySandbox(unit, set)` removes the marked block and refuses a template that lost its markers |
| `native/go/internal/systemd/sandbox_test.go` (new) | the three answers (error, applied, accepted-and-skipped), the writer/naming rules, and the marker contract |
| `native/systemd/catpuccin-stylus.service` | `CapabilityBoundingSet=`/`AmbientCapabilities=` deleted with the measurement in a comment; the file-system directives wrapped in the two markers |
| `native/go/internal/install/install.go`, `layout.go` | the sandbox is measured before the unit is rendered; `install.json` gains `sandbox`; the note and reason reach the report and `doctor`; the manifest's recorded set is refused if it disagrees with what was measured |
| `native/go/internal/install/install_test.go` | the probe is a seam: a platform answering `privileges` produces a unit without the block, one answering `full` produces the shipped unit, and both record what was asked and observed |
| `native/go/cmd/catpuccin-stylus/doctor.go` | check 5 `sandbox`: the installed unit's own directives are classified (`full`, privileges-only, or nothing this build knows) and reported with the file the reader can open |
| `tools/native/verify-systemd.mjs` | the contract gate asserts the markers exist and that nothing the installer strips is outside them; the capability pair is asserted absent |
| `tools/native/verify-installed-systemd.mjs` | probes the **platform's own** user manager next to the delegated one the gate runs in, prints `INSTALLED_HOST_SANDBOX`, passes it to the installed gate, and records it as `hostSandbox` in `installed.json` — with the probe's exit status, and with the manager's own `status=…` line as the reason instead of the tail of systemd-run's resource report (§6) |
| `tools/native/verify-installed.mjs` | asserts the record's set is one of `full`/`privileges`, that it names the directives probed, that the installed unit carries or drops the file-system mounts accordingly, that nothing it stripped is still marked, and — when the two managers disagree — records the disagreement as a fidelity limit instead of a failure |
| `.github/workflows/ci.yml`, `native/poc/sample-pixels.py` | the native job installs `python3-pil`, the module the live Firefox gates' pixel sampler needs; its header now names the requirement (defect found in the pre-fix run, §6) |

## 3. How the decision is made, and what it is worth

`install` measures before it renders: the probe's `ReadWritePaths=` names a directory the
installation already has (its home), so the measurement cannot fail for a reason that has
nothing to do with confinement. `SetFull` requires both observations — `tmp=private` and
`root=ro` — because either alone can be an artifact of the unit's own namespace, and a
manager that starts the unit and applies nothing reports success. `SetPrivileges` records
the reason: the manager's own error text when it refused, or *"the manager started the unit
but applied no file-system mount"* when it skipped the mounts. `install --dry-run` writes
`full` with *"dry run: the platform was not measured"*, which is a statement about the
plan, not about a platform.

Two consequences worth naming:

* the unit the installer writes never claims isolation it has not measured, and a
  reinstall on a platform that changed its answer rewrites the unit accordingly
  (`install` refuses to keep a manifest whose recorded set disagrees with the fresh
  measurement);
* the shipped template is still the single source of the directives — the probe asks for
  the same list the block carries, so a directive added to the template without the probe
  is caught by the contract gate, not discovered on a user's machine.

## 4. What the gates now assert

* `npm run native:systemd` (contract gate) — the markers exist, the file-system directives
  are inside them and nowhere else, the capability pair is absent, and the unit's remaining
  directives are exactly the portable set.
* `npm run native:installed` — the installed unit's own text against the record's set, the
  daemon's start under the platform's manager, and the two managers' answers side by side:
  `INSTALLED_HOST_SANDBOX {"set":"full","observed":"tmp=private root=ro,relatime"}` on this
  container, where the gate's own private manager answered `privileges`
  ([`local-probe.txt`](local-probe.txt)). That difference is the fidelity limit the gate
  can now state instead of hiding.
* `npm run native:install` — the installation contract, including the new `sandbox` field
  in `install.json` and the refusal when the recorded set and the measurement disagree.

## 5. Verification actually run

| Command | Result |
| --- | --- |
| `go -C native/go test ./internal/systemd/ ./internal/install/` | PASS (probe answers, marker contract, render/drop, record refusal) |
| `npm run native:systemd` | PASS — the template's directive set and its markers |
| `npm run native:install` | PASS — 152 assertions, now including the recorded set |
| `npm run native:installed` (this container, archive rebuilt from this tree) | PASS — `REACHABLE_LIFECYCLE PASS — 406 assertions`, `INSTALLED_FULL_CHAIN PASS`, `INSTALLED_SYSTEMD_CLEANUP PASS: {"transientUnit":"catpuccin-installed-1435113-1797498841180.service","transientLoadState":"not-found","privateTreeRemoved":true}`; retained in [`local-probe.txt`](local-probe.txt) |
| `node tools/lint.mjs` | PASS — markdown links, JSON, script syntax |
| `python3 native/poc/sample-pixels.py <png> 10 5 30 15 0 0 8 20` (synthetic PNG: base colour with a red 8×20 block) | `#1e1e2e` and `#ff0000` — the sampler the live Firefox gate needs reads pixels with Pillow present |
| `.github/workflows/ci.yml` parsed with `yaml.safe_load` and the native job's `dependencies` step printed back | the step now installs `python3-pil` before `live Firefox gates` |
| `systemd-run --user --wait --collect --pipe --property=PrivateTmp=yes --property=ReadWritePaths=/nonexistent-xyz-1 /bin/sh -c 'echo hi'` (the host probe's own shape, against a path that cannot exist) | exit `226`, empty stdout, stderr ending in `Memory peak: 2M (swap: 0B)` — the input the corrected reason is read from; the parse over that output, and over the same output indented as the CI job wraps it, returns `Main processes terminated with: code=exited, status=226/NAMESPACE` |
| `FIREFOX=<firefox> CATP_RELEASE_ARCHIVE=release/native/catpuccin-stylus-native-0.2.0-linux-amd64.tar.gz node tools/native/verify-installed-systemd.mjs` (the launcher the release gate wraps) | PASS — `INSTALLED_HOST_SANDBOX {"set":"full","observed":"tmp=private root=ro,relatime","exit":0,"reason":""}`, `PRIVATE_MANAGER PASS`, `REAL_EXTENSION PASS`, `REACHABLE_LIFECYCLE PASS — 406 assertions`, `INSTALLED_FULL_CHAIN PASS`, `INSTALLED_SYSTEMD_CLEANUP PASS` |

The platform half of the claim does not run in this container: its user manager answers
`full`, so the `privileges` path is exercised by the Go seam and by the runner that
answered `218` in CI, not here.

## 6. Remote CI

The run that forced this phase is [`50019250114`](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50019250114)
(`b37471b7`): `static gates` and `browser gates` green, `Native candidate` green, and the
`native runtime and Firefox` job green as far as `installed runtime lifecycle` — which
passes there for the first time — then failing in `live Firefox gates` on a missing
`Pillow` module, a dependency the job's own step never installed because that step had
never been reached before.

On `989520b9`, which is that fix plus these records, every job of both workflows is green
for the first time:

| Workflow | Run | Jobs | what it printed |
| --- | --- | --- | --- |
| CI | [`50026257473`](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50026257473) | `static gates` ✓, `native runtime and Firefox` ✓, `browser gates` ✓ | `verify-install OK — 152 assertion(s)`, `PRIVATE_MANAGER PASS: new systemd --user with a gate-owned runtime and bus`, `REACHABLE_LIFECYCLE PASS — 406 assertions`, `INSTALLED_FULL_CHAIN PASS`, `INSTALLED_SYSTEMD_CLEANUP PASS`, `theme gate OK — 15 painted surface(s) match src/lib/palette.less`, `chrome gate OK — 125 assertions` |
| Native candidate | [`50026257414`](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50026257414) | `reproducible native candidates` ✓, `archive installed systemd lifecycle` ✓ | `INSTALLED_HOST_SANDBOX {"set":"privileges","observed":"","reason":"                   Memory peak: 2.2M (swap: 0B)"}`, `INSTALLED_FULL_CHAIN PASS` |

Two readings of that run:

* the unit **starts** on the platform whose user manager answers `privileges`: the
  installed lifecycle reported 406 assertions and `INSTALLED_FULL_CHAIN PASS` on an archive
  built from that commit — the `218` (`EXIT_CAPABILITIES`) and `226` (`EXIT_NAMESPACE`)
  family of startup failures is gone, not worked around;
* the host sandbox line answers `privileges` there while this container's manager answers
  `full` ([`local-probe.txt`](local-probe.txt)) — the difference the gate now states
  instead of hiding. Its `reason` field was systemd-run's resource report
  (`Memory peak: …`), which names nothing; the reproduction in §5 shows the informative
  line is systemd-run's own `Main processes terminated with: code=exited,
  status=226/NAMESPACE`, and the launcher now records that line plus the probe's exit
  status. The full run table, per commit, is
  [`../phase-23/remote-ci.md`](../phase-23/remote-ci.md) §4–5.

### 6.1 The commit that records this ran the sandbox gates, and a browser gate flaked

`2bd545ef` carries the host probe's exit status and this record. Its native job printed the
corrected line — `INSTALLED_HOST_SANDBOX {"set":"privileges","observed":"","exit":218,
"reason":"Main processes terminated with: code=exited, status=218/CAPABILITIES"}` — and
then failed in `live Firefox gates`, in `native/poc/verify-coverage.mjs`, which lost the
browser's debug bridge during its cleanup: `connect ENOENT
…/run/bridge.sock`, as recorded in the run's `native-evidence` artifact
([50030765536](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50030765536)).
No sandbox gate failed; the installed lifecycle, `static gates` and `browser gates` were
green on that commit, and the native job was re-run on the same commit: attempt 2 is green
and reaches the end of the gate that flaked (`live production coverage OK — 31
assertions`), which is the evidence that the commit is not the cause. The run table is in
[`../phase-23/remote-ci.md`](../phase-23/remote-ci.md) §5.

What the artifact shows, and what it does not — re-read against the artifact itself
(`native-evidence` of attempt 1, artifact `17103822813`):

* the bridge socket belongs to the native host — not to Firefox — and the host removes it on
  the way out. `connect ENOENT …/run/bridge.sock` therefore means the host ran its own
  shutdown, which is what distinguishes it from a host killed outright: that leaves the
  socket file behind and the connection pending (§6.2, measured both ways). Why it exited is
  **not established** — the rerun is the evidence that it is not the commit.
* the artifact does keep the runner's own output (`runner.txt`, 5541 bytes on the failing
  attempt), but that file carries web-ext's start-up lines and **nothing from the browser**:
  web-ext prints Firefox's stdout and stderr only at debug level
  (`node_modules/web-ext/lib/firefox/index.js`), and a native messaging host's stderr is the
  browser's stderr. The failing attempt's `verify-coverage.mjs.txt` therefore ends with the
  socket error and a stack pointing at the gate's own `finally` (line 176) — 60.07 s after
  its last `ok` line, which is two 30 s `wait` windows: the body's `settled()` timed out on
  the dead bridge, and the `finally`'s `settled()` then replaced that error with the same
  message. Both defects are fixed in `ba53f4c1` (§6.2), whose CI run
  [50043733781](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50043733781) and
  candidate run
  [50043733339](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50043733339) are
  green, all six jobs.
* a correction to an earlier revision of this record: the values it quoted as *"a GitHub page
  that had not rendered its own content"* — `svg 12×12`, `system-ui, sans-serif` — are the
  **synthetic** `#coverage-media` fixture the gate builds on example.com, printed by the line
  directly above them (`ok SVG canvas emoji media and focus preserved`). The failing attempt
  never reached the GitHub assertion; the green attempt reached it with GitHub's own
  rendering (an `IMG` `234×14` and `Mona Sans VF, -apple-system …`), which is what that
  assertion compares against itself. The gate's shape does mean that a page rendering no
  `svg,img,video,canvas` at all would satisfy it, and that limitation is named here instead
  of being hidden — but the artifact does not show it happening.

### 6.2 The two gate defects the flake exposed, and what the artifact now carries

Neither defect is the cause of the bridge loss; both are the reason it could not be read.
Three files changed, no assertion weakened:

| File | Change |
| --- | --- |
| `native/poc/verify-coverage.mjs` | every bridge call settles (`send` resolves, rejects or hits a 15 s deadline on all paths); the cleanup in `finally` reports a bridge it could not reach instead of throwing over the failure the gate already had; the theme switch is labelled (`set-theme <flavor>: …`) |
| `tools/native/verify-browser.mjs` | a failing gate writes `verify-coverage.mjs.environment.json` (`bridgeSocket`, `browserExited`, every process of the environment with `role`/`state`/`parent`) and copies the runner's `daemon.log` beside the gate log, before the work tree is removed |
| `native/poc/run-firefox-go.sh` | `web-ext run --verbose`, which is what makes the browser's own stdout and stderr reach the artifact (`Firefox stdout:`/`Firefox stderr:`); a native messaging host's stderr is the browser's stderr |

Measured on this container (Firefox 162, the host killed under the gate on purpose):

| Reproduction | Before | After |
| --- | --- | --- |
| host `SIGTERM` — the CI shape: the host's own shutdown removes its socket | the gate's `finally` reported `no pending paints: connect ENOENT …`, replacing the step that lost the bridge | `Error: restored generated sheet: connect ENOENT …` — the step, and its cause — followed by `cleanup did not finish: connect ENOENT …` |
| host `SIGKILL` — the socket file stays behind | `Detected unsettled top-level await`, exit 13: no error, no step, nothing about the bridge | the deadline settles it: `Error: timeout: set-theme` |
| a failing gate's files | the runner's output, which carried web-ext's start-up lines and nothing from the browser | that plus the environment snapshot (`bridgeSocket: "gone"`, `browserExited: false`, the daemon and the host with their state), the daemon's own log, and the browser's `stderr` |
| the seven browser gates in one session, with CI's font config | — | `css` 105, `theme` 15, `rapid-switch` 32, `coverage` 31, `permissions` 22, `chrome` 125, `profiles` 28 — 358 assertions, PASS |

The `--verbose` half costs little: the whole seven-gate session's `runner.txt` is 13.7 KB, with
5 `Firefox stderr` and 3 `Firefox stdout` lines. The CI cause of the loss is still **not
established**; what changed is that the next one arrives with the browser's own output and the
environment's state instead of a stack pointing at the gate's cleanup.

## 7. Limits

* The probe measures the manager that answers `systemd-run --user` in the installer's
  session. A platform whose manager changes its answer between measurement and start (a
  kernel or AppArmor policy change, a different `XDG_RUNTIME_DIR`) would keep the set it
  measured; `doctor` re-classifies the installed unit's own text afterwards, so a
  disagreement is visible, and a reinstall re-measures.
* The gate's own manager and the host's manager can differ, and the gate records that
  rather than resolving it. On the CI platform the gate's delegated manager applies the
  file-system block while the platform's own manager refuses it; the installation under
  test is the one the gate's manager runs, which is why the *host* answer is recorded
  beside it.
* Snap and Flatpak Firefox, arm64 hardware, authenticated website surfaces and an
  authorized AMO submission remain NOT VERIFIED or BLOCKED exactly as
  [the Phase 23 record](../phase-23/plan.md) states.

## 8. Recommended next step

None of this phase's work is left open. The next authorization-gated step is still the
operator's: merge or reject the pull request, then the unlisted AMO submission and the
signed installation gate ([`signing.md`](../../signing.md)); before that, nothing in the
repository blocks, and the run table in
[`../phase-23/remote-ci.md`](../phase-23/remote-ci.md) is the only record that has to be
kept current with each push.
