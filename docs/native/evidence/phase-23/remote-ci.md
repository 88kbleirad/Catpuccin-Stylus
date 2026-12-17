# Phase 23 — remote CI record

Authorization: push the release candidate branch and open a pull request against `main`.
Nothing was merged, submitted, signed, tagged or published.

## 1. Preconditions, verified before the push

| Item | Value |
| --- | --- |
| Working tree | clean (`git status --short` empty) |
| HEAD | `e84c47aa8f1ebe4b9cf5890b1cb00cb4d7f7f7db` — the approved checkpoint |
| Remote identity | `origin` = `https://github.com/88kbleirad/Catpuccin-Stylus.git`; `git ls-remote origin refs/heads/main` = `76ff20f08e17784ed79ef2bdaeddf6a4e5537db1` |
| Range | 20 commits ahead of `main`, 305 files, +100,029 / −515 |
| Credentials | `gh` authenticated as `88kbleirad`, scopes `repo`, `workflow`; no secret was read, printed or stored |

The pull-request body the Phase 21 preparation referenced
(`docs/native/evidence/phase-21/pull-request-body.md`) did not exist; it was written for
this push and kept outside the repository so the pushed SHA stayed exactly the approved
checkpoint. Its content is reproducible from
[the pull-request preparation](../phase-21/pull-request.md) §"Proposed pull request body"
plus the Phase 22 and 23 sections.

## 2. Branch and pull request

```sh
git switch -c release/native-0.2.0
git push -u origin release/native-0.2.0
gh pr create --base main --head release/native-0.2.0 \
  --title "feat(native): ship the Catppuccin Stylus native Linux channel 0.2.0" \
  --body-file <prepared body>
```

| Item | Value |
| --- | --- |
| Pushed branch | `release/native-0.2.0` at `e84c47aa8f1ebe4b9cf5890b1cb00cb4d7f7f7db` (`git ls-remote` confirms the remote ref) |
| Pull request | https://github.com/88kbleirad/Catpuccin-Stylus/pull/2 |
| Base | `main` at `76ff20f` |

## 3. First run — `e84c47aa8f`

| Workflow | Run | Jobs |
| --- | --- | --- |
| CI | https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/49989030844 | `static gates` PASS; `native runtime and Firefox` **FAIL**; `browser gates` **FAIL** |
| Native candidate | https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/49989031004 | `reproducible native candidates` **FAIL**; `archive installed systemd lifecycle` skipped |

### 3.1 The native channel needed a git-ignored file that only another build produced

Both native failures are one root cause:

```
Error: ENOENT: no such file or directory, open '…/experimental/generic.meta.json'
    at … native/build/build-css.mjs:85
```

`experimental/` is git-ignored (`/experimental/` in `.gitignore`), and `build-css.mjs`
required its generic sidecar: `--fresh-generic` read the *repo's* sidecar for the domain
list, and the non-fresh path read the generated artifact and sidecar directly. A developer's
tree always has them; a fresh checkout — remote CI, or the documented
`npm ci && npm run native:package` — never does. The CI `native` job failed at
`npm run native:build`, the `package` job at `npm run native:package`; every later step in
those jobs (`native:coverage`, `native:install`) has the same input.

**Fix (product, not a gate):** the generic fallback's domain list and accent are release
data and now live in `native/release/config.json` (`generic.domains`,
`generic.accent`). `native/build/build-css.mjs` generates
`experimental/generic.{user.css,meta.json}` from them when the tree does not have them; a
tree that already has the sidecar keeps using it, so a developer's chosen domain list is
not overridden.

Verified on a tree with `experimental/` removed (the CI condition):

| Step | Result |
| --- | --- |
| `npm run native:build` | PASS — regenerates `experimental/generic.*`; `native/generated/*` and `native/shared/routing.json` byte-identical to the committed artifacts (`git status` clean) |
| `npm run native:coverage` | PASS — 138 assertions |
| `npm run native:routing` | PASS — 985 assertions |
| `npm run native:unit` / `native:protocol` / `native:host` | PASS — 146 / 70 |
| `npm run native:install` | PASS — 152 assertions |
| `npm run native:package` | PASS — amd64, arm64 and the unsigned XPI |
| `npm run native:release-check -- --reproduce` | PASS — `"reproducible": true` |

That the regenerated tree matches the committed artifacts byte for byte is the evidence
that the contract data is the data the committed `native/generated/*/generic.css` were built
from, not a new invention.

### 3.2 The Stylus install gate turned a recorded failure into a crash

`browser gates` reached `npm run verify:install` and died with:

```
file:///…/tools/verify-install.mjs:369
  installEntry.installedName = installed[0].name;
TypeError: Cannot read properties of undefined (reading 'name')
```

The gate had already recorded the real failure (`fail(MODE, "the manager lists no style
after the install")`), but `fail` only collects failures, and the next lines dereferenced
the empty list — so the message never reached the log, and the run also produced no report
(the report is written at the end).

**Fix (gate hardening, no assertion weakened):** every assertion in that branch is guarded
by the presence of the entry; the report is written on every way out; and the empty-manager
path records the manager's own markup and a screenshot before exiting non-zero. The
recorded failure is now what CI prints.

Re-verified locally with the patched gate: `npm run verify:install` (Chromium 154) PASS —
`url install of 1.4.0 (stable channel, dist/catpuccin.user.css), 2 website(s), update from
its own path, flavor change + restart verified`.

The cause of the empty manager on the runner is not yet identified: it needs the next run,
which now reports the reason (installer page reached or not, installer metadata, manager
markup).

### 3.3 Not a failure, but recorded: repository identity

`gh repo view` reports the canonical `88kbleirad/Catpuccin-Stylus`, and the CI job's own
identity line agrees (`repository identity: 88kbleirad/Catpuccin-Stylus (from
GITHUB_REPOSITORY)`). The committed `docs/evidence/install/url-report.json` from
2026-12-13 carries the older spelling `Catppuccin-Stylus` in its `artifact.repo` field,
which is why a local regeneration of that evidence differs in that field. Live-network
screenshots differ too. Neither was committed: the repository's committed evidence stays as
it was verified, and the CI artifact is the CI record.

## 4. Runs after the fixes

Both workflows ran again on each of the four commits that followed `e84c47aa`. Every
failure is either a defect a later commit fixed, or — in the last run — the platform
problem [Phase 24](../phase-24/plan.md) exists for. `Native candidate`'s `package` job is
`reproducible native candidates`, its installed-gate job is `archive installed systemd
lifecycle`; the `CI` rows name the job that failed.

| commit | runs | jobs | what stopped it |
| --- | --- | --- | --- |
| `5b0080c9` | [CI 49992368246](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/49992368246), [candidate 49992368212](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/49992368212) | `native` ✗, `browser` ✗, `package` ✓, `installed` ✗ | native: `INSTALLED_LIFECYCLE FAILED: source checkout is unavailable inside installed gate: got false, expected true`. browser: `verify-install FAILED (2)` — `install: opening …/catppuccin.user.css did not reach the Stylus installer page` and `url: the manager lists no style after the install` |
| `75632af9` | [CI 50000294050](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50000294050), [candidate 50000294065](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50000294065) | `native` ✗, `browser` ✓, `package` ✓, `installed` ✗ | native, both workflows: `INSTALLED_LIFECYCLE FAILED: df -h … /run/user/1000: No such file or directory` |
| `d658a95d` | [CI 50002736819](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50002736819), [candidate 50002736964](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50002736964) | `native` ✗, `browser` ✓, `package` ✓, `installed` ✗ | native, both workflows: `installed service activation failed; status: the connection ended: read unix @->…/control.sock: connection reset by peer` — the `218`/`EXIT_CAPABILITIES` unit Phase 24 bisected |
| `b37471b7` | [CI 50019250114](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50019250114), [candidate 50019250107](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50019250107) | `native` ✗, `browser` ✓, `package` ✓, `installed` ✓ | native: the installed lifecycle passes for the first time, and `live Firefox gates` dies on `ModuleNotFoundError: No module named 'PIL'` from `native/poc/sample-pixels.py` |

The four defects, in the order they were found:

1. **The installed gate asked the unit for the checkout it had just hidden from it.**
   `verify-installed-systemd.mjs` asserted that the whole source checkout is reachable
   *inside* the gate's transient user unit, while the same gate's design denies the unit
   the checkout. Fixed in `75632af9`: the gate asserts Stylus by identity (installed addon
   id and version) instead of by path, and the checkout is denied and its absence asserted.
2. **The gate's own report named a runtime directory that need not exist.** `df -h` over
   `/run/user/1000` is only meaningful when the platform has a user manager socket there;
   on the runner it does not, and the empty report killed the run. Fixed in `d658a95d`: the
   host runtime directory is recorded only where it exists, and its absence is recorded as
   such rather than as a `df` error.
3. **The installed unit could not start on the runner at all** — the product defect
   Phase 24 fixes; see [that plan](../phase-24/plan.md) and the retained probes.
4. **The live Firefox gate needed a Python module the workflow never installed.**
   `native/poc/sample-pixels.py` reads each screenshot's dominant colour through Pillow;
   the native job's dependency step installed `xvfb scrot xdotool` but not `python3-pil`.
   The gate had never been reached before, because the installed lifecycle failed first
   and the job stops there. Fixed in Phase 24 by installing `python3-pil` in the same step
   (`native/poc/sample-pixels.py` now names the requirement in its own header), and
   confirmed by the run recorded in [the Phase 24 report](../phase-24/report.md).

The browser gates and `reproducible native candidates` are green from `75632af9`/`d658a95d`
onward on this branch; nothing was merged, tagged or published.

## 5. Phase 24 runs

Phase 24's own commit (`fix(native): install the Pillow …`, `100fd41c`, pushed together with
the record commit `989520b9`) ran both workflows on `989520b9`:

| Workflow | Run | Jobs | Evidence lines |
| --- | --- | --- | --- |
| CI | [50026257473](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50026257473) | `static gates` ✓, `native runtime and Firefox` ✓, `browser gates` ✓ | `verify-install OK — 152 assertion(s)`, `PRIVATE_MANAGER PASS: new systemd --user with a gate-owned runtime and bus`, `REACHABLE_LIFECYCLE PASS — 406 assertions`, `INSTALLED_FULL_CHAIN PASS`, `INSTALLED_SYSTEMD_CLEANUP PASS`, `theme gate OK — 15 painted surface(s) match src/lib/palette.less`, `chrome gate OK — 125 assertions` |
| Native candidate | [50026257414](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50026257414) | `reproducible native candidates` ✓, `archive installed systemd lifecycle` ✓ | `INSTALLED_HOST_SANDBOX {"set":"privileges","observed":"","reason":"                   Memory peak: 2.2M (swap: 0B)"}`, `INSTALLED_FULL_CHAIN PASS` |

That is the first commit on which every job of both workflows is green. Two facts worth
keeping from it:

* the unit starts on the platform that answers `privileges` — the installed lifecycle
  reported 406 assertions and a full chain PASS with an archive built from that commit;
* the host sandbox line names the *right* answer on the runner — the platform's own user
  manager cannot apply the file-system block there, while this container's can
  ([`../phase-24/local-probe.txt`](../phase-24/local-probe.txt)) — but its `reason` field
  was systemd-run's own resource report (`Memory peak: …`) instead of what happened: the
  probe unit's observation came back empty because the manager never started its process.
  A reproduction of that path (`systemd-run --user --wait --collect --pipe
  --property=PrivateTmp=yes --property=ReadWritePaths=/nope /bin/sh -c …` → exit 226, empty
  stdout, the resource report last on stderr) shows the informative line is the one
  systemd-run prints before the report: `Main processes terminated with: code=exited,
  status=226/NAMESPACE`. The commit that carries this row reads the `status=…` line out of
  systemd-run's output and records the probe's exit status beside it, so the reason names
  the manager's own answer instead of the report's tail.

| commit | runs | jobs | evidence lines |
| --- | --- | --- | --- |
| `2bd545ef` | CI [50030765536](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50030765536) — attempt 1 ✗, attempt 2 ✓ | attempt 1: `static gates` ✓, `browser gates` ✓, `native runtime and Firefox` ✗; attempt 2: all three ✓ | `INSTALLED_HOST_SANDBOX {"set":"privileges","observed":"","exit":218,"reason":"Main processes terminated with: code=exited, status=218/CAPABILITIES"}`, `REACHABLE_LIFECYCLE PASS — 406 assertions`, `INSTALLED_FULL_CHAIN PASS`, `theme gate OK — 15 painted surface(s)`, `live production coverage OK — 31 assertions`, `chrome gate OK — 125 assertions` |
| `ba53f4c1` | CI [50043733781](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50043733781) ✓, candidate [50043733339](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50043733339) ✓ | all six jobs ✓ | `INSTALLED_HOST_SANDBOX {"set":"privileges","observed":"","exit":218,"reason":"Main processes terminated with: code=exited, status=218/CAPABILITIES"}`, `REACHABLE_LIFECYCLE PASS — 406 assertions`, `INSTALLED_FULL_CHAIN PASS`, `INSTALLED_SYSTEMD_CLEANUP PASS: {"transientUnit":"catpuccin-installed-6239-1797507470148.service","transientLoadState":"not-found","privateTreeRemoved":true}`, `css gate OK — 105 assertion(s)`, `theme gate OK — 15 painted surface(s)`, `rapid-switch gate OK — 32 assertion(s)`, `live production coverage OK — 31 assertions`, `permission UI gate OK — 22 assertions`, `chrome gate OK — 125 assertions`, `verify-profiles OK — 28 assertion(s)`, `"reproducible": true` |

Attempt 1 failed in `native/poc/verify-coverage.mjs`, not in a sandbox gate: the bridge the
gates talk to — the native host's socket — went away under it (`connect ENOENT
…/run/bridge.sock`). The runner keeps neither Firefox's nor the host's stderr, so the cause
is not established; the job was re-run on the same commit and is green — attempt 2 reaches
the end of that gate (`live production coverage OK — 31 assertions`) — which is the
evidence that the commit is not the cause.

Two defects that run exposed are fixed in `ba53f4c1`, and both are about what a failure
reports rather than about the loss itself: the gate's `finally` threw its own
`connect ENOENT` over the step that had lost the bridge, and the artifact's `runner.txt`
carried web-ext's start-up lines with nothing from the browser. What the failing attempt's
artifact does and does not show — including the correction of an earlier revision of this
paragraph, which read the synthetic example.com fixture's values as a GitHub page that had
not rendered its own content — is in the Phase 24 report
[§6.1](../phase-24/report.md), and the fix, with its local reproductions, is
[§6.2](../phase-24/report.md).
