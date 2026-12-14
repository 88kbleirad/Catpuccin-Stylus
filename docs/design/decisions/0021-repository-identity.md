# 0021 — Repository identity: one place, checked from outside

Status: accepted (pre-push remediation of phase 10.1).

<!-- repo-identity: allow-defect-quotation — this record quotes the wrong URL as
     evidence of the defect, so `npm run verify:repo-identity` exempts it (the
     exemption is printed as a note on every run). -->

## Claim

The URLs the collection publishes are derived from **one** set of constants in
`build/repo.mjs`, and `npm run verify:repo-identity` checks those constants
against an authority **outside** the repository — `GITHUB_REPOSITORY` in CI, the
git remote otherwise — then scans the sources, the documentation and the
generated artifacts for any *other* repository name spelled next to this owner.
Before this record, one name was wrong: the artifacts, the documentation and the
issue templates said `Catppuccin-Stylus` (the palette's spelling) where the
repository is `Catpuccin-Stylus`, so every install and update URL the build
produced was a 404.

## Evidence

* **The defect**: `build/build.mjs` exported `REPO_URL = "https://github.com/88kbleirad/Catppuccin-Stylus"`;
  the string occurred **313 times across 49 files** — the 12 `dist/` artifacts,
  `dist/stylus-backup.json`, `README.md`, `CHANGELOG.md`, `docs/distribution.md`,
  `docs/release-checklist.md`, `docs/maintenance/dom-evidence.md`, 17
  `src/sites/*/meta.json`, the four `docs/design/poc/*/meta.json`, the
  `docs/testing/fixtures/validation.test` fixture and
  `.github/ISSUE_TEMPLATE/config.yml`.
* **The identity that exists**: `gh api repos/88kbleirad/Catpuccin-Stylus` →
  `visibility: public`, `default_branch: main`; the same name answers the web
  URL, and `git remote.origin.url` is
  `https://github.com/88kbleirad/Catpuccin-Stylus.git`.
* **Three independent ways the wrong name fails**: `https://github.com/88kbleirad/Catppuccin-Stylus`
  → HTTP 404 (no rename redirect); `https://raw.githubusercontent.com/88kbleirad/Catppuccin-Stylus/main/LICENSE`
  → HTTP 404 while the same path under `Catpuccin-Stylus` → HTTP 200;
  `git ls-remote https://github.com/88kbleirad/Catppuccin-Stylus.git` →
  `remote: Repository not found.`
* **Why the existing gates were blind**: `tools/release-check.mjs` compares each
  artifact's `@updateURL` against a prefix computed from the *same* `REPO_URL`
  constant, and `build/check.mjs` does the same for the channel path. Two values
  derived from one typo agree with each other.

## Mechanism

* **`build/repo.mjs`** holds `REPO_OWNER`, `REPO_NAME`, `REPO_SLUG`, `REPO_URL`,
  `RAW_HOST`, `RAW_ROOT`, `RAW_URL` (the release channel) and
  `RAW_EXPERIMENTAL_URL` (the experimental one). `build/build.mjs` re-exports
  them, `build/distribution.mjs`, `build/check.mjs`, `build/generic.mjs`,
  `tools/new-site.mjs`, `tools/release-check.mjs`, `tools/upstream-snapshot.mjs`
  and `tools/verify-install.mjs` import them; the unified artifact's namespace and
  the deterministic style ids derive from them too.
* **`tools/verify-repo-identity.mjs`** (offline, deterministic):
  1. identity of record — `GITHUB_REPOSITORY` or `git remote.origin.url`;
  2. the constants must agree with it, case-insensitively;
  3. every tracked file plus `experimental/` is scanned for
     `github.com|raw.githubusercontent.com/88kbleirad/<name>` with
     `name ≠ REPO_NAME` (a trailing `.git` and trailing prose punctuation are
     stripped); third-party repositories (`catppuccin/catppuccin`, the palette)
     are other people's identities and are not ours to police, and a file that
     documents the defect itself carries the `repo-identity: allow-defect-quotation`
     marker — this record does — which is reported as a note on every run instead
     of being silently trusted;
  4. every `dist/` and `experimental/` artifact must carry the canonical
     `@namespace`, `@homepageURL`, `@supportURL` and its own channel's
     `@updateURL`/`@downloadURL`;
  5. `--online` probes the endpoints and prints which ones are reachable today
     and which only resolve once a checkpoint is pushed.
* **Not rewritten**: `docs/evidence/**` records what a page or a tool answered at
  the time it ran, and `stylus-2026-12-11-12-58.json` is the immutable baseline
  (AGENTS.md). The gate skips both; `docs/evidence/install/stylus-export.json`
  therefore still shows the old URL until the install gate runs again.

## Alternatives considered

* **Keep the URL literal in every file.** Rejected: that is how 49 files came to
  disagree with the repository; nothing would notice the next time.
* **Compare the constants with a second copy of the constants.** Rejected: the
  original defect passes that check, which is the point of this record.
* **Rename the GitHub repository to `Catppuccin-Stylus`.** Rejected: the
  maintainer's decision, and a rename does not fix the 404s that already exist
  for anyone holding the old links; the instruction for this remediation was to
  keep the repository name.
* **Leave the historical `CHANGELOG.md` links alone.** Rejected: they are dead
  links in a published document; correcting the coordinates changes no fact about
  what a release did.

## Verification

* **Detection before the fix** (the acceptance criterion "detects the original
  naming error"): the gate failed with **408 scan findings and 100 metadata
  findings** — the scan half derives no value from the constants, so it is the
  independent proof.
* **After the fix**: `npm run verify:repo-identity` passes over 81 scanned files
  and 20 artifacts; the only notes are `experimental/generic.user.css` (generated
  on demand, declares no update path) and `dist/stylus-backup.json` (regenerated
  by the build).
* **Endpoints** (`--online`): `https://github.com/88kbleirad/Catpuccin-Stylus` 200,
  `…/main/LICENSE` 200, `…/main/stylus-2026-12-11-12-58.json` 200;
  `…/main/dist/catppuccin.user.css` **404 today, resolves when the checkpoint is
  pushed**; `…/main/experimental/catppuccin-experimental.user.css` **404, and
  always will be** — the experimental set is not committed (decision 0013).
* **Rebuild**: `npm run build` regenerated every artifact, and
  `npm run check`/`npm run release:check` still pass with the corrected
  coordinates, including the channel pairing.

## Limitations

* The gate polices **this owner's** repository names in text files under 4 MiB; a
  wrong name inside an image or a binary blob is not visible to it (the privacy
  gate covers machine-readable content in screenshots, decision 0022).
* `docs/evidence/**` is reported as skipped rather than checked: an evidence file
  that embeds the URL keeps it on disk, deliberately, as a capture. The install
  gate regenerates `docs/evidence/install/stylus-export.json` on its next run.
* CI is the authority when `GITHUB_REPOSITORY` is set; a local run trusts the
  working copy's `remote.origin.url`, so a repository cloned from a mirror with a
  different name would report a mismatch rather than the typo it was written for.
