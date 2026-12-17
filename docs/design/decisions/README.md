# Decision records

One file per decision, numbered in the order they were made. Each record states
claim, evidence, mechanism, alternatives, verification and limitations.

| record | subject |
| --- | --- |
| [0001](0001-foundation.md) | collection foundation: build pipeline, palette library, verification harness (phase 1) |
| [0002](0002-reddit.md) | reddit.com: one style for the three baseline styles, with per-site switches |
| [0003](0003-tiktok-scoping.md) | tiktok.com: one style for the three baseline styles, verified against the live DOM |
| [0004](0004-distribution-model.md) | distribution model: generated per-site artifacts, not one bundle |
| [0005](0005-adapter-contract.md) | adapter contract, the four library modules, isolation invariants |
| [0006](0006-shared-configuration.md) | how far centralized configuration can go, and where it stops |
| [0007](0007-palette-engine.md) | palette engine: four flavors, 33 semantic roles, RGB triplets, color-scheme, validation |
| [0008](0008-square-ui.md) | square UI engine: three routes, switchable, documented exceptions, measured cascade |
| [0009](0009-typography.md) | typography engine: verified family names, OFL-1.1, local-only install, measured fallback |
| [0010](0010-senglish.md) | senglish.net migrated: token-level adapter, verified against the live DOM, before/after screenshots |
| [0011](0011-youtube.md) | youtube.com migrated: ids 80+79 folded into one adapter, id 70 superseded, verified on the home/results/watch pages |
| [0012](0012-x-consolidation.md) | x.com consolidated: ids 34/62/74/81 merged, id 81's 1,202 extra keys reviewed and dispositioned, id 34's invalid scope corrected, verified live on the landing page and the login flow |
| [0013](0013-experimental-distribution.md) | the experimental distribution: an `experimental` adapter is built to `experimental/`, never into the release artifact |
| [0014](0014-chatgpt.md) | chatgpt.com migrated: implementation coverage only (the public build replaced the token vocabulary), own fixture, ships `experimental` |
| [0015](0015-claude.md) | claude.ai / claude.com migrated: implementation coverage only (HTTP 403 challenge; the marketing site declares none of the vocabulary), the primitive ramp regenerated from the palette |
| [0016](0016-gemini.md) | gemini.google.com migrated: token layer live-verified on the logged-out shell (459/459), the conversation surfaces unmeasured, ships `partial` |
| [0017](0017-telegram.md) | web.telegram.org migrated: token remap live-verified on `/a` (69/69), K/Z clients not themed, ships `partial` |
| [0018](0018-facebook.md) | facebook.com/messenger.com migrated: ids 30 + 69 consolidated declaration by declaration, implementation coverage only, ships `experimental` |
| [0019](0019-gmail.md) | the Gmail family split into `mail.google.com`, `chat.google.com` and `meet.google.com`: ids 76 + 63 + 87 dispositioned, implementation coverage only, all three ship `experimental` |
| [0020](0020-chatgpt-recovery.md) | chatgpt.com recovered: the live build's stable hooks instead of the baseline's dead vocabulary, the logged-out shell live-verified (canvas and ink, 84 → 0 radii), the app unmeasured, still `experimental` |
| [0021](0021-repository-identity.md) | one place for the repository's coordinates, checked against git/CI and scanned across sources, docs and artifacts: the wrong-spelled repository name that made every install and update URL a 404 |
| [0022](0022-evidence-privacy.md) | evidence privacy: the Telegram login QRs in four committed screenshots, redacted at capture time with opaque pixels, recorded by digest, and gated by `verify:evidence-privacy` |
| [0023](0023-typography-reproducibility.md) | Verify rendered font faces in isolated Chromium runs and compare exact metrics on the recorded reference host. |

Adding a record: copy the section headings of the newest one
(`## Claim`, `## Evidence`, `## Mechanism`, `## Alternatives considered`,
`## Verification`, `## Limitations`), number it next, and link it here and from
`docs/design/architecture.md` when it changes the architecture.
