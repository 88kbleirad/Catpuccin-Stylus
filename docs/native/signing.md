# Signing and signed-artifact validation

Runbook for taking a reviewed candidate through Mozilla's supported signing process and
then validating the signed artifact. Nothing here has been executed: no AMO submission was
made, no credentials exist in this repository, and no signed XPI exists. Signed
installation and signed upgrade are **BLOCKED** until an operator authorizes the
submission and supplies account access.

Read [the Phase 23 compliance audit](evidence/phase-23/compliance.md),
[the compliance review](evidence/phase-21/compliance.md) and
[the Phase 22 report](evidence/phase-22/report.md) first. The manifest declares
`"data_collection_permissions": {"required": ["none"]}`, which AMO requires for extensions
newly submitted from 2025-11-03, and the audit shows that the extension→host frames carry
no data a taxonomy category covers — the port reaches exactly three fixed categories and
the native-messaging clause of the Add-on Policies is therefore satisfied by
non-transmission. What is still missing is the operator's authorization, account access and
the signed result itself.

## 1. Prerequisites

| Requirement | Detail |
| --- | --- |
| Mozilla account | An account that can sign in to `addons.mozilla.org` |
| AMO developer account | Registered at `addons.mozilla.org/developers`, with the Firefox Add-on Distribution Agreement accepted for that account |
| API credentials | Generated in the developer hub under **Manage API Keys**: a JWT **issuer** and **secret**. These are account-level secrets |
| Add-on identity | The frozen ID `catpuccin-stylus@local` from `native/release/config.json`. An unlisted submission for a new ID creates the add-on in the account; it does not create a public listing |
| Reviewed candidate | The exact `release/native/catpuccin-stylus-native-0.2.0-unsigned.xpi` whose SHA-256 is recorded in the Phase 22 report, with `verify-production-extension` passing |
| Decision | Option C of the compliance review, implemented and re-verified ([decision 0008](decisions/0008-protocol-minimization.md)) |

Account access and credentials are the operator's. Do not paste an issuer, secret or
`.env` file into the repository, a commit, a workflow, a shell history that is captured in
evidence, or a build log.

## 2. Authorizing and submitting

1. Confirm the candidate is the reviewed one:

   ```sh
   sha256sum release/native/catpuccin-stylus-native-0.2.0-unsigned.xpi
   node tools/native/verify-production-extension.mjs --xpi release/native/catpuccin-stylus-native-0.2.0-unsigned.xpi
   ```

2. Confirm the identity and allowlist that the submission will bind:

   ```sh
   unzip -p release/native/catpuccin-stylus-native-0.2.0-unsigned.xpi manifest.json \
     | jq -c '{id: .browser_specific_settings.gecko.id, version, permissions}'
   grep -n 'allowed_extensions' -A 3 native/go/internal/install/install.go
   grep -n 'ExtensionID' native/go/internal/install/layout.go
   ```

3. Stage the signing input from the reviewed candidate itself, so the signed payload cannot
   drift from the artifact that was verified. Extracting is exact: the XPI holds only the six
   allowlisted files.

   ```sh
   rm -rf /var/tmp/catp-sign && mkdir -p /var/tmp/catp-sign/src /var/tmp/catp-sign/out
   unzip -q release/native/catpuccin-stylus-native-0.2.0-unsigned.xpi -d /var/tmp/catp-sign/src
   ls /var/tmp/catp-sign/src
   ```

4. Sign unlisted, passing the credentials as process environment variables so they do not
   appear in the command line or in the repository. `--channel=unlisted` is what keeps this
   from becoming a public AMO listing; a public listing needs separate authorization.

   ```sh
   WEB_EXT_API_KEY="<issuer>" WEB_EXT_API_SECRET="<secret>" \
   node node_modules/web-ext/bin/web-ext.js sign \
     --channel=unlisted \
     --source-dir /var/tmp/catp-sign/src \
     --artifacts-dir /var/tmp/catp-sign/out
   ```

   web-ext reports the signed file, which AMO names after the add-on ID and version, and
   prints the AMO URL for the submission. Record both, plus the response's `id` fields, as
   the submission evidence.

5. Stop here for an unsigned candidate. Firefox refuses to install an unsigned XPI
   permanently, and this repository's gates never set
   `xpinstall.signatures.required=false`; there is no supported way to reach the signed
   gates without this step. That refusal is itself measured:

   ```sh
   FIREFOX=<firefox> NATIVE_EVIDENCE_DIR=docs/native/evidence/phase-23 npm run native:signature
   ```

   The probe drives the browser's own installer (`AddonManager.getInstallForFile` →
   `install()`), asserts `xpinstall.signatures.required` is true, and requires the
   permanent install of the reproducible unsigned candidate to be refused with nothing left
   installed. PASS on this host for Firefox 162.0 and 128.0esr
   (`signature-enforcement-162.json`, `signature-enforcement-128.json`).

## 3. Verifying the signed XPI

```sh
signed=/var/tmp/catp-sign/out/<signed-file>.xpi
sha256sum "$signed"
unzip -l "$signed" | tail -5                       # META-INF/{manifest.mf,mozilla.sf,mozilla.rsa}
unzip -p "$signed" manifest.json | jq -c '{id: .browser_specific_settings.gecko.id, version, min: .browser_specific_settings.gecko.strict_min_version, dcp: .browser_specific_settings.gecko.data_collection_permissions}'
```

Assert, and record the results in the release evidence:

- The manifest inside the signed XPI matches the reviewed candidate: same `id`, `version`,
  `strict_min_version`, `data_collection_permissions`, permissions and host permissions.
- Signing changes nothing but the signature: the five other payload files are byte-identical
  to the candidate, and `manifest.json` is equal on content. AMO **re-serializes**
  `manifest.json` while signing (observed on 0.2.0: 1528 → 1600 bytes, same canonical JSON),
  so comparing it byte-for-byte reports a payload change that is not one; it is compared as
  canonical JSON (`jq -S`: candidate `6efcb121…`, signed `c918ee2f…`, equal). Every other
  entry: `unzip -p "$signed" <name> | sha256sum` must equal
  `unzip -p release/native/…-unsigned.xpi <name> | sha256sum`. `tools/native/lib/payload.mjs`
  implements exactly this comparison and the gates record both manifest hashes under
  `manifestSerialization`.
- The signature files exist and identify Mozilla's signer:

  ```sh
  unzip -p "$signed" META-INF/mozilla.rsa > /var/tmp/catp-sign/signer.p7s
  openssl pkcs7 -inform DER -in /var/tmp/catp-sign/signer.p7s -print_certs -noout
  ```

  The certificate issuer must be Mozilla's AMO signing chain, not a local or self-signed
  certificate. A `META-INF` that is absent, empty or locally produced means the artifact is
  not signed and must not be distributed.
- AMO's own download of the signed file should hash to the same value as the local copy;
  a mismatch means the wrong artifact is being shipped.

Reproducibility does not apply to the signed XPI: AMO rebuilds the archive and its
signature, so the signed bytes cannot be derived from the repository. The unsigned
candidate stays the reproducible artifact and the archive gate stays the reproducible
check; the signed XPI is verified by identity, payload equality and checksum instead.

## 4. Final distribution gate on the signed artifact

Both changes are implemented; what is missing is the artifact. The installed gate takes the
signed file (`CATP_SIGNED_XPI`), installs it through the browser's own installer
(`AddonManager.getInstallForFile` → `install()`), and asserts a non-temporary installation
with `signedState: 2` (`AddonManager.SIGNEDSTATE_SIGNED`). It first repeats the control:
the same path must refuse the reproducible unsigned candidate. The packager takes
`--signed-xpi <file> --signed-evidence <installed.json>` and refuses unless that evidence is
a passing installed-gate run (`signedState: 2`, permanence proved either by `isTemporary:
false` on browsers that still expose it or — Firefox 128/162 no longer do — by the extension
surviving a browser restart (`restartPersistence`),
`payloadMatchesCandidate: true`, matching SHA-256) **and** the artifact itself carries a
`META-INF` signature block with a payload equal to the freshly built candidate (every file
byte-identical, the re-serialized manifest canonically equal). It
then records the artifact as `signed: true` with its signature block, and keeps the
unsigned candidate's hash as `reproducibleCandidate.sha256`. The whole signed path is
listed in [the Phase 23 plan](evidence/phase-23/plan.md) §2.

```sh
CATP_SIGNED_XPI=/var/tmp/catp-sign/out/<signed-file>.xpi \
CATP_UNSIGNED_CONTROL=release/native/catpuccin-stylus-native-0.2.0-unsigned.xpi \
NATIVE_EVIDENCE_DIR=/var/tmp/catp-sign/evidence \
FIREFOX=<firefox> node tools/native/verify-installed.mjs \
  --archive release/native/catpuccin-stylus-native-0.2.0-linux-amd64.tar.gz
node tools/native/package-release.mjs \
  --signed-xpi /var/tmp/catp-sign/out/<signed-file>.xpi \
  --signed-evidence /var/tmp/catp-sign/evidence/installed.json
```

What that run establishes beyond the unsigned gate: the add-on installs permanently on
stock Firefox with no temporary-add-on loading and no signing bypass; the browser reports a
verified Mozilla signature; the payload equals the reproducible candidate except for
`META-INF/`; then the native host connects; all four flavours switch live; permissions
behave (Deny, Allow, revoke) as in the unsigned gate; state survives a Firefox restart; and
uninstall restores the effective preference.

Not yet exercised: the success path of the permanent install (`promptHandler` auto-accept
and `onInstallEnded`), which needs an artifact that passes signature verification. The
mechanism exists on both supported browsers — a chrome-context probe returned
`hasPromptHandler: true` for the install object on Firefox 162.0 and 128.0esr. Watch the
first authorized run; a hang there is a harness defect to fix, not a product defect.

**Signed upgrade:** the gate cannot run for the first release. Upgrade semantics need a
previously signed version of the same ID, and none exists — `0.2.0` is the first
submission, so there is no signed predecessor to upgrade from. Once `0.2.0` is signed and
installed, the procedure for the next version is: sign `0.2.1`, install it over the
installed `0.2.0`, and assert the add-on updates in place (no second entry in
`about:addons`), the ID is unchanged, state and exclusions survive, and uninstall still
restores preferences. Until then, signed upgrade is **NOT VERIFIED, first release has no
predecessor**.

## 5. Status

| Step | Status |
| --- | --- |
| Credentials and account authorization | Not available; no secret was sought or used |
| Compliance declaration prerequisite | **Resolved** — [Phase 23 audit](evidence/phase-23/compliance.md): `required: ["none"]` justified, both linter warnings explained, no unmet consent obligation on Firefox 128 |
| Signature enforcement on the permanent install path | **PASS** — Firefox 162.0 and 128.0esr refuse the unsigned candidate (`npm run native:signature`) |
| Signed-artifact packaging with browser evidence | Implemented; refusal branches verified; acceptance needs a real signed XPI |
| AMO unlisted submission | Not attempted, not authorized |
| Signed XPI obtained and verified | **BLOCKED** |
| Permanent signed installation on stock Firefox | **BLOCKED** — the gate and its evidence contract are ready |
| Signed upgrade | **BLOCKED** — no signed predecessor exists for the first release |
| Public AMO listing | Not authorized and not requested |
