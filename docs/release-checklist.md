# Release checklist

**Releases are never published without explicit authorization.** `AGENTS.md`
("Execution rules") and the mission statement both require an explicit go-ahead
before merging or releasing; the release workflow is a draft and waits on the
approval environment for the same reason. Nothing in this checklist is to be run
past step 1 without that authorization.

Run the steps in order, from a clean checkout of `main`. Every command is
copy-pasteable. Versioning rules and artifact details are in
[distribution.md](distribution.md).

## 1. Authorize and scope

* Explicit authorization for this version, from the maintainer.
* Decide the bump with [distribution.md](distribution.md) §5 (major: a website
  dropped or an artifact identity/switch renamed; minor: a website or a switch
  added; patch: fixes, docs, gates).

## 2. Bump the version and the changelog

* `package.json`: set `"version"`. That is the single source of truth; every
  artifact's `@version` and the backup follow from it (distribution.md §2).
* `CHANGELOG.md`: add one `## [<version>] - <YYYY-MM-DD>` section under
  `## [Unreleased]`, with `### Added` / `### Changed` / `### Fixed` / `### Removed`
  headings and entries phrased like the existing ones, and update the compare
  links at the bottom.

```sh
git diff package.json CHANGELOG.md     # the only hand-edited version reference
```

## 3. Install and lint

```sh
npm ci
npm run lint
```

`npm run lint` is dependency-free: every `build/` and `tools/` source passes
`node --check`, every JSON parses, every `src/sites/*/meta.json` satisfies the
adapter contract, and every relative link in `docs/` resolves.

## 4. Build

```sh
npm run build                          # dist/ + experimental/ (their SHA256SUMS), carrying the new version
npm run check                          # metadata, 4x2x2 compile matrix, baseline fidelity, set membership, determinism
```

`experimental/` is not published (`decision 0013`): it holds the `experimental`
adapters' artifacts and their own unified style and backup, and `dist/` never
carries one. Promoting an adapter is a `status` change plus the next build — the
artifact moves from `experimental/` to `dist/`, and `npm run release:check` fails
while a style sits in the wrong set.

## 5. Dependency-free gates

```sh
npm run test:adapters                  # every adapter's own fixture and expectations
npm run verify:architecture
npm run verify:palette
npm run verify:square
npm run verify:typography
npm run verify:compatibility           # docs/maintenance/compatibility.md matches meta.json
npm run verify:repo-identity           # every published URL names this repository (add --online to probe the endpoints)
npm run verify:evidence-privacy        # no committed screenshot carries a credential-shaped machine-readable payload (needs zbarimg)
npm run upstream:audit                 # obsolete tokens (hard) and markers (soft) — refresh the snapshot first when it is stale
npm run audit:gate                     # the migration baseline is fully accounted for
```

## 6. Browser gates

Needs Chromium on `PATH` (`CHROME`) and network access to the two websites.

```sh
# tiktok.com, eight variants: two flavors x two accents x both switch states
npm run verify:live:rendered -- tiktok.com https://www.tiktok.com/ \
  --wait '[data-e2e="recommend-list-item-container"]' --dismiss Skip \
  --flavor mocha,latte --accent blue,mauve --switches 1,0

# senglish.net, mocha and latte
npm run verify:live -- senglish.net https://senglish.net/ --flavor mocha,latte

# install acceptance: pinned Stylus in a clean profile, by URL, then by backup
npm run verify:install
npm run verify:install -- --backup
```

Both install runs write `docs/evidence/install/<mode>-report.json` and
screenshots. **A release does not ship with an open failure**: check the reports,
not the console scrollback.

```sh
jq -r '.failures[]' docs/evidence/install/url-report.json docs/evidence/install/backup-report.json
```

Optional, when the release touches the fixture matrix or performance:

```sh
npm run test:validate
npm run test:bench
```

## 7. Refresh the committed evidence

A gate rewrites its JSON report and screenshots on every run, so a release commit
carries the evidence of the artifact it publishes.

```sh
git status --short                    # dist/, docs/evidence/, docs/testing/
```

Copy nothing by hand: commit what the gates wrote, or re-run the gate when a
difference looks wrong. Never edit an evidence file to make a result look better.

## 8. Release check

```sh
npm run release:check                 # the whole pre-release contract, see distribution.md §6
sha256sum -c dist/SHA256SUMS          # the same verification a user can run
```

`npm run release:check` is the gate that has to be green before a tag exists: the
artifact set, the metadata contract, the backup schema, `dist/SHA256SUMS`, a
byte-for-byte reproducible rebuild, the version in `CHANGELOG.md`, the licence and
attribution in `README.md`, the screenshots the docs link, and the install
evidence's `failures` arrays.

## 9. Commit

```sh
git status --short                    # review what the release touches
git add -A
git commit -m "<version>: <one-line summary>"
git push origin main
```

The tag is created by the release workflow in the next step (from the current
default branch), so nothing is tagged before the gates have run on the commit
being released.

## 10. Publish

* `.github/workflows/release.yml` is manual: `gh workflow run release.yml -f
  version=<version>`. It builds, runs the gates, extracts the `CHANGELOG.md`
  section of that version, uploads `dist/` and runs `gh release create
  v<version> --draft` — draft, on the approval environment, which a maintainer has
  to approve for the run to proceed at all.
* In the draft: confirm the tag, the release notes (from `CHANGELOG.md`), and that
  the workflow's gate steps are green; then publish.
* Never re-publish the tag by hand and never force-push a published tag.

## 11. Post-release verification

```sh
curl -fsSL https://raw.githubusercontent.com/88kbleirad/Catpuccin-Stylus/main/dist/catppuccin.user.css | grep '^@version'
curl -fsSL https://raw.githubusercontent.com/88kbleirad/Catpuccin-Stylus/main/dist/SHA256SUMS
```

* The `@version` on the served file is the released version, and the checksums
  match the published `dist/`.
* Stylus offers the update: the manager polls `@updateURL` on its own interval
  (24 h in `updateInterval` of
  [evidence/install/stylus-export.json](evidence/install/stylus-export.json)) and
  has a manual check. The install gate records the same path in its
  `update-check`, `update-apply` and `update-verified` steps.
* Finally, install the served URL in a profile that has the previous version
  installed and confirm the Configure dialog still carries the flavor, accent and
  per-site switch values (the backup's `usercssData.vars`, distribution.md §4).
