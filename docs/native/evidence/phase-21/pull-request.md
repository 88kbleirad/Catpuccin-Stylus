# Pull request preparation

Prepared, not opened. Nothing was pushed, no branch was created, and no pull request
exists. The compliance decision this document waited for was implemented in Phase 22
(option C, [decision 0008](../../decisions/0008-protocol-minimization.md)) and audited
against the current published rules in Phase 23
([audit](../phase-23/compliance.md)); the branch below is ready to publish as soon as remote
CI is allowed to run, and it now carries the Phase 22 and Phase 23 commits as well as the
range named here. Nothing about pushing, opening or merging this pull request has changed:
it still needs the operator's explicit authorization.

## Branch

| Item | Value |
| --- | --- |
| Current branch | `phase13/firefox-native-poc` |
| Base | `main` at `76ff20f` (`origin/main`) |
| Range | `git rev-list --count 76ff20f..HEAD` and `git diff --shortstat 76ff20f HEAD`; at the time of writing: 18 commits, 305 files, +100,015 / −515 |
| SHA to push | whatever `git rev-parse HEAD` prints at the moment of the push — deliberately not frozen here, because every commit after this document (including documentation commits) invalidates the CI evidence |
| Recommended release branch | `release/native-0.2.0` created at the current HEAD and pushed to `origin`; the existing `phase13/…` name predates the release candidate and would read as scratch work in review |

Record the pushed SHA, the pull-request URL and both workflow run URLs against that SHA;
a later commit means the CI evidence does not describe the tree any more and has to be
re-run. The gates in [the Phase 23 plan](../phase-23/plan.md) §1 name exactly what to
record.

The branch name is a recommendation only: the commit range is what matters. Creating and
pushing a branch, opening the pull request and enabling the release workflows are all
unauthorized actions that this phase stops short of.

## Commands, ready and deliberately not run

```sh
git switch -c release/native-0.2.0 "$(git rev-parse HEAD)"
git push -u origin release/native-0.2.0
gh pr create --base main --head release/native-0.2.0 \
  --title "feat(native): ship the Catppuccin Stylus native Linux channel 0.2.0" \
  --body-file docs/native/evidence/phase-21/pull-request-body.md
```

The body below can be used as `pull-request-body.md` verbatim; it names the verified
evidence, the review risks and the release gates that remain closed.

## Proposed pull request body

### Summary

Adds the native Linux channel beside the existing Stylus collection: a socket-activated
Go daemon, a per-user installer, and a Manifest V3 Firefox extension that themes the
browser chrome and applies the collection's compiled stylesheets per site. Stylus keeps
its own 1.4.0 artifacts; the native line is version 0.2.0 and installs from a release
archive with no checkout.

### What ships

- `release/native/catpuccin-stylus-native-0.2.0-linux-{amd64,arm64}.tar.gz`, an inventory
  and `SHA256SUMS`, built reproducibly by `npm run native:package` and re-checked byte for
  byte by `native:release-check -- --reproduce`.
- A production XPI with six allowlisted files and no debug interface: harness hooks live in
  `native/extension/test/` and the Go host compiles out its debug bridge under the
  `production` tag.
- Per-user installation, upgrade, `doctor`, theme selection, exclusions and uninstall, with
  the one-time `userChrome.css` step and a real rollback path.
- Documentation: [release guide](../../release.md), [signing runbook](../../signing.md),
  [Phase 21 report](report.md), [compliance review](compliance.md).

### Verification

| Gate | Result |
| --- | --- |
| Archive installed under real systemd, Firefox 162 / 128 | PASS — 391 assertions each |
| Production XPI allowlist, canonical ZIP, debug refusals | PASS |
| Browser gates, one session, the default CI list (`npm run native:browser`): css 105, theme 15, rapid-switch 32, coverage 31, permissions 22, chrome 125, profiles 28 | PASS |
| Static: routing, coverage, protocol, host, install, systemd | PASS |
| `lint`, `check`, `release:check`, evidence privacy, actionlint | PASS |
| Reproducible rebuild | PASS — archives, XPI, inventory and checksums identical |

### Review notes

- The chrome gate measures the selected tab; the coverage gate injects probes into the
  staged test assembly. Both previously failed on state left behind by another gate, not on
  a product defect.
- `release/native/` is a build output and is git-ignored; its hashes are recorded in
  [the Phase 21 report](report.md).
- `dist/` and `experimental/` remain the Stylus artifact channels; `release:check` treats
  `dist/` as a flat validated listing, so native candidates deliberately live elsewhere.

### Blocked, and deliberately not part of this pull request

- **Mozilla compliance:** the manifest has no `data_collection_permissions` declaration,
  which AMO requires for extensions newly submitted from 2025-11-03, and the truthful
  declaration plus the Firefox ≤139 consent requirement are open product decisions. See
  [the compliance review](compliance.md).
- **Signing:** no AMO submission was made and no signed XPI exists, so permanent
  installation and signed upgrade are unverified. See [the signing runbook](../../signing.md).
- **Remote CI:** not yet run for this commit; the release approval requires it green.
- **arm64 runtime**, Firefox Snap/Flatpak, authenticated site surfaces and long-duration
  resource soak remain unverified and are documented as such.

## Workflow configuration to verify on the pull request

| Workflow | Jobs | Notes |
| --- | --- | --- |
| `.github/workflows/ci.yml` | `static`, `native` (build, unit, protocol, host, install, systemd, installed), `browser` | Existing Stylus jobs unchanged; the workflow gains `zip` |
| `.github/workflows/native-candidate.yml` | `package`, `installed` | `contents: read`, no token, no signing step; uploads candidates and evidence for review |

Both files pass actionlint v1.7.7. The installed job depends on the runner's user systemd
and a downloaded Firefox; a failure there is a runner-environment failure and must be
reported as such rather than worked around by substituting a foreground daemon.
