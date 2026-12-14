# Migration coverage

Phase 9: what happened to every style of the original Stylus export
(`stylus-2026-12-11-12-58.json`), which website has a dedicated adapter, and what
remains. The table below is generated from the tree and the baseline; the prose
around it is not.

```sh
npm run migration:report              # check the table, refresh docs/audit/migration-inventory.json
npm run migration:report -- --write   # rewrite the table after a batch
```

Sources: the immutable export, every adapter's `src/sites/<slug>/meta.json`
(`baseline.id`/`baseline.ids`), and
[docs/audit/migration-dispositions.json](migration-dispositions.json) — the curated
disposition (state, reason, evidence) of every style no adapter carries yet.
The tool fails when a style has **no** disposition at all, so the export cannot
quietly lose one.

## States

| state | meaning |
| --- | --- |
| **migrated** | a shipped adapter carries its declarations (possibly as one of several merged styles, with a declared winner) |
| **pending** | no adapter yet; reachable and planned, with the batch named in the disposition |
| **duplicate** | a redundant copy of a theme an adapter already carries |
| **superseded** | replaced by a different implementation that is migrated; its unique declarations are measured, not silently dropped |
| **blocked** | cannot be verified: login wall, HTTP 403, or a client-rendered app whose DOM is not in the fetched page |
| **excluded** | nothing to migrate (an empty style) |

## Coverage

<!-- migration-table:start -->
| baseline id | style | enabled | KiB | declarations | scope | disposition | evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 30 | facebook.com | yes | 119.8 | 596 | facebook.com, messenger.com | **migrated** → `facebook.com` | carried by the facebook.com adapter |
| 32 | TikTok Catppuccin Mocha — UI Fix v4 (Unified | no | 66.8 | 238 | tiktok.com | **migrated** → `tiktok.com` | carried by the tiktok.com adapter |
| 33 | reddit.com | no | 14.5 | 108 | reddit.com | **migrated** → `reddit.com` | carried by the reddit.com adapter |
| 34 | x.com/home | no | 5.1 | 46 | x.com/home | **migrated** → `x.com` | carried by the x.com adapter |
| 36 | Dark Docs | yes | 0.0 | 0 | global (no scope) | **excluded** | empty style: 0 bytes of code in its only section, so it declares nothing to migrate |
| 37 | Google GTA | yes | 0.0 | 0 | global (no scope) | **excluded** | empty style: 0 bytes of code |
| 39 | Google AI Mode - UltraWide | yes | 0.0 | 0 | global (no scope) | **excluded** | empty style: 0 bytes of code |
| 40 | Google Classroom Rose Pine | yes | 0.0 | 0 | global (no scope) | **excluded** | empty style: 0 bytes of code (its name also refers to Rose Pine, a different palette) |
| 45 | Gmail dark loading screen | yes | 0.0 | 0 | global (no scope) | **excluded** | empty style: 0 bytes of code |
| 56 | dictionary.cambridge.org | yes | 11.5 | 63 | dictionary.cambridge.org | **migrated** → `dictionary.cambridge.org` | carried by the dictionary.cambridge.org adapter |
| 57 | chatgpt.com | yes | 24.0 | 251 | chatgpt.com | **migrated** → `chatgpt.com` | carried by the chatgpt.com adapter |
| 61 | Claude — Catppuccin Mocha | yes | 43.9 | 794 | claude.ai, claude.com | **migrated** → `claude.ai` | carried by the claude.ai adapter |
| 62 | X.com — Catppuccin Mocha | no | 15.3 | 139 | twitter.com, x.com | **migrated** → `x.com` | carried by the x.com adapter |
| 63 | Gmail — Catppuccin Mocha | no | 15.3 | 163 | chat.google.com, mail.google.com | **migrated** → `chat.google.com`, `mail.google.com` | carried by the chat.google.com, mail.google.com adapters |
| 65 | Telegram Web — Catppuccin Mocha | yes | 10.9 | 172 | web.telegram.org | **migrated** → `web.telegram.org` | carried by the web.telegram.org adapter |
| 67 | Vietnam Linux Family - Catppuccin Mocha | yes | 4.8 | 40 | vietnamlinuxfamily.net | **migrated** → `vietnamlinuxfamily.net` | carried by the vietnamlinuxfamily.net adapter |
| 68 | GitHub – Catppuccin Mocha | yes | 9.7 | 135 | github.com | **migrated** → `github.com` | carried by the github.com adapter |
| 69 | Facebook – Catppuccin Mocha | no | 5.1 | 55 | facebook.com | **migrated** → `facebook.com` | carried by the facebook.com adapter |
| 70 | YouTube – Catppuccin Mocha | no | 26.0 | 144 | youtube.com | **superseded** (youtube.com) | an older lineage of the same theme, disabled in the export, whose selectors are the classic YouTube vocabulary id 80 measured as dead (ytd-searchbox/#search-icon-legacy, ytd-compact-video-renderer, ytd-commentbox/#contenteditable-root, .yt-spec-button-shape-next*); its unique declarations are measured against 80 in the inventory and have not been merged |
| 72 | TikTok – Catppuccin Mocha | no | 69.1 | 262 | tiktok.com | **migrated** → `tiktok.com` | carried by the tiktok.com adapter |
| 74 | x.com | yes | 15.7 | 139 | twitter.com, x.com | **migrated** → `x.com` | carried by the x.com adapter |
| 75 | Reddit – Catppuccin Mocha | no | 6.6 | 98 | reddit.com | **migrated** → `reddit.com` | carried by the reddit.com adapter |
| 76 | Gmail – Catppuccin Mocha | yes | 48.3 | 181 | mail.google.com | **migrated** → `mail.google.com` | carried by the mail.google.com adapter |
| 77 | Gemini — Catppuccin Mocha | yes | 114.2 | 920 | gemini.google.com | **migrated** → `gemini.google.com` | carried by the gemini.google.com adapter |
| 79 | YouTube – Catppuccin Mocha | yes | 55.6 | 438 | ^https?://(www\.)?youtube\.com/(?!embed) | **migrated** → `youtube.com` | carried by the youtube.com adapter |
| 80 | YouTube – Catppuccin Mocha | yes | 64.4 | 449 | global (no scope) | **migrated** → `youtube.com` | carried by the youtube.com adapter |
| 81 | X 2 | yes | 38.3 | 391 | global (no scope) | **migrated** → `x.com` | carried by the x.com adapter |
| 82 | Reddit – Catppuccin Mocha 3 | yes | 31.0 | 417 | old.reddit.com, reddit.com | **migrated** → `reddit.com` | carried by the reddit.com adapter |
| 83 | senglish.net | no | 13.3 | 94 | senglish.net | **migrated** → `senglish.net` | carried by the senglish.net adapter |
| 84 | TikTok – Catppuccin Mocha (TUX)  | yes | 81.8 | 264 | tiktok.com, www.tiktok.com | **migrated** → `tiktok.com` | carried by the tiktok.com adapter |
| 85 | Senglish – edit 2 | yes | 21.5 | 102 | senglish.net | **migrated** → `senglish.net` | carried by the senglish.net adapter |
| 87 | Gmail – Catppuccin Mocha (Unified Square) | no | 79.5 | 283 | chat.google.com, mail.google.com | **migrated** → `chat.google.com`, `mail.google.com`, `meet.google.com` | carried by the chat.google.com, mail.google.com, meet.google.com adapters |
<!-- migration-table:end -->

## Consolidation groups

`docs/audit/migration-inventory.json` records, for every non-migrated member of a
group, how its `(selector, property)` keys compare with the group's winner:
`identicalToWinner`, `sameKeyDifferentValue`, `absentFromWinner` (with examples).
That is the same comma-aware analysis decision 0003 introduced for TikTok, and it
is what a batch folds: the winner's values, plus whatever is genuinely absent from
it, plus a `baseline.dropped` entry for each conflict resolved against a loser.

`npm run audit:consolidation` goes one level deeper and is the machine-readable
record the batches are reviewed against: one row per declaration of every member
of every group, with its relation to the winner (`reference`, `duplicate`,
`conflict`, `absent`), its class (palette copy, square policy, scheme policy, font
policy, native design token, component override) and its outcome (carried by a
shipped adapter, resolved by the merge — naming the id whose value the port took —
dropped with a reason, replaced by the shared palette, or not required because no
adapter carries the member yet or its disposition is `superseded`). A declaration
of a migrated member with no outcome fails the gate, so a batch cannot discard a
loser's declaration because the winner lacked it:
`docs/audit/<group>-consolidation.json`, wired into `npm run audit:gate`.

Current groups, with the measured delta each non-migrated member would add to its
winner:

| group | winner | members (measured against the winner) |
| --- | --- | --- |
| `x.com` | 74 (migrated) | all four members are carried by the adapter now, so the group has no pending member left; the deltas phase 8 measured are what batch 3 reviewed: 81: **1,202 keys absent** + 190 conflicts (every one dispositioned in `docs/audit/x-consolidation.json`), 62: +5 absent (two are a known-bad variant, three the square policy), 34: +2 absent (a `::selection` shorthand; its scope was invalid and applied to nothing) |
| `youtube.com` | 80 (migrated) | 79: +2 absent, 7 conflicts — the port carries 80 and drops those two live-chat backgrounds with a reason (decision 0011); 70 superseded: 722 keys absent, its selectors are the classic vocabulary 80 measures as dead, so it is measured and not merged |
| `gmail.google.com` | 76 (migrated) | 63: +132 absent, 51 conflicts; 87: +1267 absent, 1 conflict — the group is migrated by three adapters (mail carries 76 plus its own slices of 63/87, chat and meet the rest), and all 3,629 declarations of the three ids are dispositioned in `docs/audit/gmail.google.com-consolidation.json` (3,451 carried, 123 resolved by the merge, 55 dropped with a reason naming the sibling) |
| `facebook.com` | 30 (migrated) | 69: +35 absent, 95 conflicts — 30 is the winner and all 1,909 declarations of the two ids are dispositioned in `docs/audit/facebook.com-consolidation.json` (1,699 carried, 108 resolved by the merge, 102 dropped with a reason each) |

## Batches

| batch | websites | state |
| --- | --- | --- |
| 0 (phases 1–8, done) | x.com (74), reddit.com (82 + 33/75), senglish.net (85 + 83), tiktok.com (84 + 32/72) | migrated |
| 1 (phase 9, done) | `dictionary.cambridge.org` (56), `vietnamlinuxfamily.net` (67), `github.com` (68) | **migrated**: each ported with `npm run port:baseline`, given its own fixture and expectations, verified live and released (`docs/evidence/<slug>/live-report.json`; 51/246/152 rounded elements → 0) |
| 2 (phase 9, done) | `youtube.com` (80 + 79, 70 superseded) | **migrated**: `npm run port:baseline` + review, own fixture and expectations, live-verified on the home, results and watch pages (`docs/evidence/youtube.com/live-rendered.json`; 188/640/648 rounded elements → 0, 190/190 declared tokens taking over), shipped `supported` with the live-chat and Shorts surfaces named as unmeasured ([decision 0011](../design/decisions/0011-youtube.md)) |
| 3 (phase 9, done) | `x.com` (74 + 81 + 62 + 34) | **consolidated**: the port carries 74's page rules and 81's native token layers, the winner is 81, and all 1,485 declarations of 81 have a machine-readable disposition (`docs/audit/x-consolidation.json`, gated by `npm run audit:gate`). Id 34's `domains: ["x.com/home"]` was not a domain and is replaced by the adapter's `domain("x.com")`; id 62's five extra keys are dropped with reasons. Live-verified on the landing page and the login flow (`docs/evidence/x.com/live-rendered.json`; 92/92 tokens the page defines take over, 13/12 rounded elements → 0, 12 stay 12 with the switches off) ([decision 0012](../design/decisions/0012-x-consolidation.md)) |
| 4 (phase 9.4, done) | `chatgpt.com` (57), `claude.ai` (61) | **experimental**: both ported with `npm run port:baseline` + review, own fixture and expectations (`npm run check` accounts for every declaration of both ids, 0 unexplained). Neither could be measured then: chatgpt.com's public build no longer speaks the baseline vocabulary (0 of 213 token names, 122 of 136 selector parts match nothing today) and claude.ai answers HTTP 403 with a Cloudflare challenge ([decision 0014](../design/decisions/0014-chatgpt.md), [0015](../design/decisions/0015-claude.md)). Both ship outside the release set — `experimental/<slug>.user.less` ([decision 0013](../design/decisions/0013-experimental-distribution.md)). `chatgpt.com` was recovered onto the live build's hooks in phase 10.1 and its logged-out shell measured — the signed-in app is still unmeasured, so the state and the path are unchanged ([0020](../design/decisions/0020-chatgpt-recovery.md)) |
| 5 (phase 9.4, done) | `web.telegram.org` (65), `gemini.google.com` (77) | **partial**: token-layer ports, each measured live on the pages this environment can reach — Telegram `/a` 69/69 custom properties the page itself defines take the port's value (and `/k` 0/0, an independent token family the baseline never named), Gemini's logged-out shell 459/459 with 67/97 rounded elements → 0 ([decision 0017](../design/decisions/0017-telegram.md), [0016](../design/decisions/0016-gemini.md)). The account-only surfaces and the `--color-peer-*` family are named as unmeasured |
| 6 (phase 9.5, done) | `facebook.com`/`messenger.com` (30 + 69) | **migrated** (experimental port): 30 is the winner (122 KiB, 72 selector groups), 69's one conflicting value per key is dispositioned declaration by declaration in `docs/audit/facebook.com-consolidation.json` — 1909 declarations, 1699 carried, 108 resolved by the merge, 102 dropped with a reason. No authenticated surface is reachable: the log-in pages declare 3 and 0 custom properties and none of the baseline's 548/538 names ([decision 0018](../design/decisions/0018-facebook.md)) |
| 7 (phase 9.5, done) | `mail.google.com` (76 + 63 + 87), `chat.google.com` (63 + 87), `meet.google.com` (87) | **migrated** (three experimental ports, one per product: the styles' own scopes are mail+chat+meet and their vocabularies differ). The mail adapter carries 76 (winner) plus the mail-scoped declarations of 63/87, chat and meet carry their own, and every declaration of the three ids is accounted for in `docs/audit/gmail.google.com-consolidation.json` (3629 declarations) or dropped with a reason naming the sibling ([decision 0019](../design/decisions/0019-gmail.md)) |

## Honest status

Every style of the export is now accounted for: **26 migrated** (the four
phase-1–8 adapters, batch 1's three, YouTube's 80 + 79, x.com's 34/62/74/81,
phase 9.4's 57/61/65/77 and phase 9.5's 30/69/63/76/87), **1 superseded** (70, the
pre-2026 YouTube lineage) and **5 excluded** (the empty styles) — 0 blocked,
0 pending. That is a statement about *dispositions*, not about measured coverage:
**six** of the 26 migrated styles are `experimental` ports of products this
environment cannot reach (chatgpt.com, claude.ai, facebook.com/messenger.com and
the three Google Workspace products), two more (`web.telegram.org`,
`gemini.google.com`) are `partial` and measured only where the site let this
environment in, and the adapters say so themselves
(`docs/maintenance/compatibility.md`). No selector is invented for an
authenticated page and no experimental port is presented as verified.

The compatibility state says what was *verified*, per adapter
(`docs/maintenance/compatibility.md`): `partial` where the token layer was measured
but a page family is unreachable — `reddit.com` (no live access at all, R-11),
`web.telegram.org` (the account surfaces), `gemini.google.com` (the conversation
surfaces) — and `experimental` where nothing could be measured at all —
`chatgpt.com` (the public build replaced the token vocabulary), `claude.ai`
(HTTP 403 with a Cloudflare challenge), `facebook.com`/`messenger.com` (HTTP 400
and a log-in page declaring 3 and 0 custom properties) and the three Google
Workspace products (`mail.google.com`, `chat.google.com`, `meet.google.com`, all
behind a redirect whose pages declare none of their baselines' names). The six
`experimental` adapters ship under `experimental/`, never in the release artifact
([decision 0013](../design/decisions/0013-experimental-distribution.md)).

## Reproducing the numbers

```sh
npm run audit:inventory       # per-style metrics from the export (bytes, rules, declarations, …)
npm run migration:report      # dispositions + group diffs  -> migration-inventory.json
npm run verify:compatibility  # adapter states -> the documented table
npm run check && npm run test:adapters && npm run release:check
```
