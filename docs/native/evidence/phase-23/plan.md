# Phase 23 — remote CI, AMO signing and the signed installation gate

**Status: everything below is blocked on authorization or on an artifact that does not
exist yet. Nothing was pushed, submitted, signed or published.** The repository is on
`phase13/firefox-native-poc`, based on `main` at `76ff20f` (18 commits ahead at the time of
writing); no remote branch, pull request, submission, tag or release exists. The SHA a push
carries is `git rev-parse HEAD` at that moment — not frozen in this document, because a
later commit invalidates the CI evidence and has to be tested again. Record it together
with the pull-request URL and both run URLs.

This document is the procedure that runs the moment each authorization arrives, with the
commands as written in the repository's own gates, so the operator does not have to
reconstruct them.

## 1. Remote CI (needs push authorization)

What will run on a pull request, from `.github/workflows/`:

| Workflow | Trigger | What it proves |
| --- | --- | --- |
| `CI` (`ci.yml`) | push to `main`, every pull request | Stylus build, `npm run check`, lint, unit tests, evidence privacy |
| `Native candidate` (`native-candidate.yml`) | every pull request, push to `main`, manual | `native:check` (unit, protocol, systemd, host, install), `native:package`, `native:release-check -- --reproduce`, installed gate on a CI runner |

`Regression` and `Upstream` are scheduled workflows and do not run for a pull request;
`Release` is manual dispatch only and must **not** be run — it publishes.

Commands, in order, after the operator authorizes a push (the branch name is only a
recommendation; [the pull-request preparation](../phase-21/pull-request.md) records the
range, the title and the body to use, and `git rev-parse HEAD` is the SHA to report):

```sh
branch=release/native-0.2.0-declaration
git rev-parse HEAD            # the SHA to record and to report CI against
git push -u origin HEAD:refs/heads/$branch
gh pr create --base main --head $branch \
  --title "feat(native): send the native host no data and declare it" \
  --body-file docs/native/evidence/phase-21/pull-request.md
```

Record, in this directory: the pushed commit SHA (`git rev-parse HEAD`), the PR URL, both
workflow run URLs and their conclusion. A failing job is investigated from its log and its
reproduction command; no gate is weakened and no failure is hidden. Nothing is merged.

## 2. AMO signing (needs submission authorization and operator credentials)

The unlisted channel, via the pinned toolchain's signer (credentials come from the
operator's environment; they are never written to a file in this repository):

```sh
WEB_EXT_API_KEY=... WEB_EXT_API_SECRET=... \
  npx web-ext sign --channel=unlisted \
    --source-dir native/extension \
    --artifacts-dir release/native
```

AMO returns a signed XPI; the artifact's name from AMO is kept when it is moved into
`release/native/` (or recorded verbatim). The signed file is the only artifact allowed to
carry `signed: true` in the release inventory.

Then, in this order, with no step skipped:

1. `npm run native:signature` — the control: the browser's own installer must refuse the
   reproducible unsigned candidate. On this host: PASS on Firefox 162.0 and 128.0esr
   (evidence `signature-enforcement-162.json`, `signature-enforcement-128.json`).
2. Build an archive that carries the signed artifact:
   ```sh
   node tools/native/package-release.mjs \
     --signed-xpi release/native/<signed>.xpi \
     --signed-evidence <evidence>/installed.json
   ```
   The packager refuses unless the evidence is a passing installed-gate run with
   `signedState: 2`, `isTemporary: false`, `payloadMatchesCandidate: true` and a hash that
   matches the supplied file, *and* unless the file itself carries a `META-INF` signature
   block and its payload is byte-identical to the freshly built candidate.
3. Run the installed gate against that archive with the signed artifact:
   ```sh
   CATP_SIGNED_XPI=release/native/<signed>.xpi \
   CATP_UNSIGNED_CONTROL=release/native/catpuccin-stylus-native-0.2.0-unsigned.xpi \
   NATIVE_EVIDENCE_DIR=docs/native/evidence/phase-23 \
   FIREFOX=<firefox> node tools/native/verify-installed.mjs --archive release/native/<archive>.tar.gz
   ```
   On Firefox 162 and, where available, 128.0esr. The gate installs permanently through the
   browser's installer, asserts `AddonManager.SIGNEDSTATE_SIGNED` (2), a non-temporary
   installation, and then runs the whole chain: socket activation, native messaging, the
   four flavours, chrome and website live switching, optional permissions, browser and
   daemon restart, uninstall/rollback, resource cleanup.
4. Only then update `SHA256SUMS`, the release inventory and the documentation with the
   signed artifact's hash, and the AMO submission status.

The signed XPI is a **Mozilla artifact**: it cannot be rebuilt, and the reproducible build
proves the payload, not the signature. The two are recorded separately in the inventory
(`signed: true` with `signatureBlock`, `reproducibleCandidate.sha256` for the unsigned one).

## 3. What the signed gate already asserts, and what it cannot yet

Implemented and runnable today (`tools/native/verify-installed.mjs` with
`CATP_SIGNED_XPI`, and `tools/native/verify-signature-enforcement.mjs`):

- `xpinstall.signatures.required` is true in the browser under test;
- the permanent-install path refuses the unsigned candidate (`ERROR_SIGNEDSTATE_REQUIRED`,
  `-5`, reported by both Firefox 162.0 and 128.0esr);
- the refusal leaves no add-on and no extension policy behind;
- the signed artifact is installed with `isTemporary: false` and `signedState: 2`;
- the signed payload equals the reproducible candidate except for `META-INF/`.

Not yet exercised: the success path of `INSTALL_PERMANENT` (`promptHandler` auto-accept and
`onInstallEnded`). It needs an artifact that passes signature verification, which only AMO
can produce. The mechanism itself exists on both builds: a chrome-context probe against
this host's Firefox 162 and 128 returned `hasPromptHandler: true` for the install object.
Because the behaviour is untested, the first authorized run must be watched, and a hang
there is a harness defect to fix, not a product defect.

## 4. Blockers

| Blocker | Owner | Needed for |
| --- | --- | --- |
| Push authorization | operator | §1 |
| AMO account access, `WEB_EXT_API_KEY`/`WEB_EXT_API_SECRET` | operator | §2 |
| Signed XPI from AMO | Mozilla, after §2 | §2 step 3, §3 success path |
| Signing/publishing approval | operator | submission, publication |
| ARM64 hardware | operator | the arm64 runtime claim |
| Remote CI on this commit | operator (push) | §1 evidence |