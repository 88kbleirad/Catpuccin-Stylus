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

## 4. Second run — after the fixes

Filled in below once the workflows on the new commit finish; the exact SHA pushed is
`git rev-parse HEAD` at that time.
