# Phase 25 — AMO unlisted signing, signed installation and final packaging

Baseline: `92de16824b2dab5fb0bdc00c6fd9f8a75e1b9f6a` (merge of PR #2, Native 0.2.0), working tree
clean, post-merge CI green ([50058582318](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50058582318),
[50058582229](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/50058582229)). The
gate fixes below are proposed in pull request #3; publication happens from tag `native-v0.2.0`
after that PR's checks pass.

## 1. What was submitted

| Item | Value |
| --- | --- |
| Upload | the reproducible unsigned candidate, `sha256 04964b5040e1e69e32e7b3de80e6c1a8beaa567caccf06c27062a58aa5653b1a`, staged from the candidate itself (its six entries hashed equal to the XPI's entries before upload) |
| Channel | `unlisted` (`web-ext sign --channel=unlisted`, web-ext 10.10.0, on the operator's AMO credentials) |
| AMO add-on | id `3171836`, guid `catpuccin-stylus@local`, name "Catppuccin Stylus Theme Bridge" |
| Version | 0.2.0, reviewed and signed by AMO at `2026-12-17T15:37:41Z` |
| Signed file | id `5422049`, 21,561 bytes, `status: public`, `sha256 e914e10a8586b78c86023dad2654fbc415cfa78aca12e77365badaa256718111` |

The `web-ext` client process was killed by the session's process reaper while it was polling
("Waiting for approval…"); AMO had already accepted the upload, so validation and signing
completed server-side. A re-run was rejected with `This upload has already been submitted`,
and the signed file was then read back through the AMO API with a JWT signed from the same
credentials (`GET /api/v5/addons/addon/catpuccin-stylus@local/versions/0.2.0/`; the download
URL answers `404` anonymously and `200` with the JWT, which is AMO's owner-only unlisted
behaviour). No credential appears in this record: the issuer and secret were read from
`0600` files into the signing process's environment, and both files were deleted afterwards.

## 2. The signed artifact

Signature chain (`openssl pkcs7 -inform DER -in META-INF/mozilla.rsa -print_certs`, plus AMO's
COSE signature in `META-INF/cose.sig`):

```
subject=C=US, ST=CA, L=Addons, OU=Production, CN=catpuccin-stylus@local
issuer=C=US, O=Mozilla Corporation, OU=Mozilla AMO Production Signing Service, CN=signingca1.addons.mozilla.org
subject=... CN=signingca1.addons.mozilla.org
issuer=... CN=root-ca-production-amo
```

Payload: the five script/style entries are byte-identical to the candidate; `manifest.json` is
**re-serialized by AMO** (1528 → 1600 bytes, same canonical JSON — candidate `6efcb121…`,
signed `c918ee2f…`). That is the one fact the phase-23 gates did not anticipate, and §4 lists
the resulting fixes. Identity inside the signed XPI is unchanged: id `catpuccin-stylus@local`,
version `0.2.0`, `strict_min_version 128.0`, `data_collection_permissions.required: ["none"]`.

## 3. Gates on the signed artifact

Both browsers are standard Mozilla builds verified against Mozilla's published sums:
Firefox **162.0.1** (`download.mozilla.org`: SHA-512 equal to the published `SHA512SUMS`,
whose detached signature verifies `GOODSIG` by "Mozilla Software Releases", primary
fingerprint `14F26682D0916CDD81E37B6D61B7B526D98F0353`) and Firefox **128.0esr**
(`ftp.mozilla.org`: SHA-512 equal to the published `SHA512SUMS`; its `EXPKEYSIG` is read
below).

### The 128.0esr `EXPKEYSIG`, read correctly

`SHA512SUMS.asc` of 128.0esr reports `EXPKEYSIG E36D3B13F3D93274` and, in the same run,
`VALIDSIG ADD7079479700DCADFDD5337E36D3B13F3D93274 2024-07-04 … 14F26682D0916CDD81E37B6D61B7B526D98F0353`,
with no `BADSIG` and no `REVKEYSIG`. That is a **valid signature made by a key that has
since expired**, not an invalid signature: the packet was created on 2024-07-04 by subkey
`ADD7079…F3D93274` (created 2023-05-05, expires 2025-05-04), and gpg only reports the key's
expiry after confirming the signature. `KEY`, the key material Mozilla publishes in that
release directory, carries primary key `14F26682…D98F0353` — the primary key itself has no
expiry date — and the release tarball's SHA-512 equals the published `SHA512SUMS` line
exactly.

The same primary key signs current releases: 162.0.1's `SHA512SUMS.asc` verifies
`GOODSIG 678E455D76767AA3` with `VALIDSIG … 14F26682…D98F0353` (that subkey was created
2026-08-05). The 128.0esr signature is therefore authentic and its `EXPKEYSIG` is historical
key expiry. Limitation: verification is anchored on the fingerprint and the `KEY` file
published under `ftp.mozilla.org/pub/firefox/releases/`; the local keyring has no web of
trust, so gpg reports `unknown trust` for every such key regardless of authenticity.

| Gate | 162.0.1 | 128.0esr | Evidence |
| --- | --- | --- | --- |
| Signature enforcement (permanent install path refuses the unsigned candidate, `-5`) | PASS | PASS | `signature-enforcement-{162,128}.json` |
| Installed signed chain: `signedState: 2`, payload equal, restart persistence, four flavors, live switching, optional permissions, daemon restart, uninstall + rollback, cleanup | PASS, 484 assertions | PASS, 484 assertions | `installed-{162,128}.json` |
| Release archive gate (installs the signed XPI and the unsigned control out of the packaged tar) | PASS, 484 assertions | PASS, 484 assertions | `release-installed-{162,128}.json` |
| Release inventory, checksums, archive contents, binary identity, `--reproduce` | `reproducible: true` | — | `release-check.json` |

Each installed run also proves the checkout is unreachable inside the gate
(`repositoryUnavailable`), the private systemd manager is gate-owned, and the transient unit
and private tree are gone afterwards (`INSTALLED_SYSTEMD_CLEANUP … "privateTreeRemoved": true`).

## 4. Defects this phase found in the release gates (all fixed)

| File | Defect | Fix |
| --- | --- | --- |
| `tools/native/verify-installed.mjs`, `tools/native/package-release.mjs` | payload equality was `diff -r`, so AMO's re-serialized `manifest.json` read as a payload change and no signed artifact could ever pass | `tools/native/lib/payload.mjs` compares every file byte-for-byte and the manifest canonically, and records both hashes (`manifestSerialization`) |
| `tools/native/verify-installed-systemd.mjs` | the private gate tree copied a fixed file list, so the new helper was missing (`ERR_MODULE_NOT_FOUND`) | `lib/payload.mjs` added to the copy list |
| `tools/native/verify-signature-enforcement.mjs` | `CATP_UNSIGNED_CONTROL` was treated as a directory although the documented interface passes the candidate's path (`ENOTDIR`) | a file is used as-is, a directory still works |
| `tools/native/lib/marionette.mjs` | `expect("the installation is not temporary", installed.isTemporary, false)` could never pass: Firefox 128/162 do not expose `isTemporary` on the add-on or its wrapper (shipped `AddonManager.sys.mjs` only has `isTemporaryInstallID`, a predicate about generated IDs) | the value is recorded, permanence is asserted behaviourally — the extension must still be policy-visible after a browser restart (`restartPersistence`) — and the packager accepts `isTemporary: false` **or** that restart evidence |
| `tools/native/package-release.mjs` | the signed branch required `isTemporary: false`, so the packager refused valid evidence | as above |
| `tools/native/verify-release.mjs` | the inventory assertion allowed only the unsigned XPI, and treated the signed XPI as an archive | the signed artifact is part of the inventory, its signature block, identity, hash, reproducible-candidate link and payload are verified, archives must carry it, and `--reproduce` rebuilds with the same signed input |

## 5. Final published artifacts (`release/native/`, git-ignored build output)

| Artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| `catpuccin-stylus-native-0.2.0-linux-amd64.tar.gz` | 2,235,307 | `14673727fa55fd633389305e4da83608f85256fab66062ea866c3884f30a9916` |
| `catpuccin-stylus-native-0.2.0-linux-arm64.tar.gz` | 2,108,880 | `d2d315b9ecd7b08ee1698975b59ec0bbf45c7ea887b8528c256735889d14ef16` |
| `catpuccin-stylus-native-0.2.0-signed.xpi` | 21,561 | `e914e10a8586b78c86023dad2654fbc415cfa78aca12e77365badaa256718111` |
| `catpuccin-stylus-native-0.2.0-unsigned.xpi` | 13,225 | `04964b5040e1e69e32e7b3de80e6c1a8beaa567caccf06c27062a58aa5653b1a` |
| `catpuccin-stylus-native-0.2.0-release.json` | 42,352 | `ea8275a9736f2961c471528e2dfb10f0cd14b2f0fe34b27cb4d4b8ee8f7943b7` |
| `SHA256SUMS` | 555 | `caafecc8a7f9bfb4e4f7c48a8d5b3bc12f571f81b267372437cea9f2b1b0d6a3` (5/5 entries verify) |

These are the bytes published from tag `native-v0.2.0` (`publication.json`). An earlier
packaging (before the release guide update in `18d6ef1`, which the archive embeds) had the
smaller tarball sizes and hashes that `release-check.json` recorded before publication; the
archives were rebuilt after that documentation change, while the signed XPI (`e914e10a…`)
and unsigned candidate (`04964b50…`) stayed byte-identical. `release-check.json` now records
`npm run native:release-check -- --reproduce` on the published directory: `reproducible:
true`, every inventory entry and checksum verifies, the archived `release.md` equals the
tagged `docs/native/release.md`, and the signed payload equals the unsigned candidate. The
release-archive gates in `release-installed-{162,128}.json` ran on the earlier tarball
(`archiveSHA256 03e8684b…`) and were not re-run on the rebuilt tarball bytes after the
documentation-only repackage; the archive payload is covered by `release-check.json`.

Documentation corrections made after the tag (this report, `README.md`,
`docs/native/release.md`) change the files embedded in the tarballs, so reproducing the
published tarball bytes requires the tagged tree `native-v0.2.0`, not later commits.

Both archives carry `share/catpuccin-stylus/extension/…-signed.xpi` next to the reproducible
unsigned candidate; the inventory records the signed artifact as `signed: true`,
`signedState: 2`, `signatureBlock: META-INF/mozilla.rsa`, its `reproducibleCandidate.sha256`,
ARM64 as `runtimeVerification: "not run by packager"`, and the release report keeps
`binaries.arm64: "cross-compiled; runtime unverified"`.

## 6. Limitations

- **ARM64 is cross-compiled and its runtime was not exercised** by this phase (no ARM host); the
  binary's Go build settings and ELF header are asserted, execution is not.
- The signed upgrade path (signed 0.2.0 over an earlier signed version) remains unverified: 0.2.0
  is the first signed artifact.
- AMO review for unlisted add-ons is automatic signing after validation; the add-on stays
  unlisted (`status: incomplete` on the public add-on record because it has no listed public
  version). There is no public AMO listing. The signed release is published as GitHub
  Release `native-v0.2.0` from tag `native-v0.2.0` (commit `6ca3120c…`,
  `2026-12-17T18:20:25Z`) with the six assets above; the five checksummed artifacts match
  `SHA256SUMS`, whose own digest matches the GitHub asset (`publication.json`).
- The two installed runs used Firefox 162.0.1 and 128.0esr, both verified against Mozilla's
  published checksums; Snap/Flatpak packaging and an authenticated website surface were not
  re-tested in this phase.
- Environment: the sandbox's `systemd-tmpfiles` rule (`q /var/tmp 30d`) removed the earlier
  browser builds the phases reused, so both were fetched again from Mozilla; the box has no swap
  by default and the kernel OOM-killed Firefox three times at ~930 MB before a 2 GiB swap file
  and a 273 MB profile were put in place; `/data` was 100% full and ~2.98 GB of regenerable
  caches were cleared to make room for packaging.