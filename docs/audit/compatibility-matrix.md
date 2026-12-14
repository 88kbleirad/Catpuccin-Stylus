# Compatibility and migration matrix

Companion to `docs/audit/baseline.md` (accounting, palette, conflicts) and
`docs/audit/risk-register.md` (R-01…R-12). Measurements come from
`docs/audit/style-inventory.json`; the classification criteria are stated here so
any row can be re-derived.

## Reachability probe (evidence)

`curl -sS -m 8 -o /dev/null -w '%{http_code}' -A '<desktop Chrome UA>' https://<host>/`
on 2026-12-11, from the environment this audit ran in:

| host | HTTP | reading |
| --- | --- | --- |
| www.tiktok.com | 200 | DOM reachable |
| x.com | 200 | DOM reachable |
| gemini.google.com | 200 | markup reachable; app needs a session |
| chatgpt.com | 200 | markup reachable; app needs a session |
| web.telegram.org | 200 | markup reachable; app needs a session |
| github.com | 200 | DOM reachable |
| www.youtube.com | 200 | DOM reachable |
| dictionary.cambridge.org | 200 | DOM reachable |
| senglish.net | 200 | DOM reachable |
| vietnamlinuxfamily.net | 200 | DOM reachable |
| www.messenger.com | 200 | login wall |
| www.reddit.com, old.reddit.com | 403 | bot protection ("whoa there, pardner") |
| claude.ai | 403 | bot protection |
| www.facebook.com | 400 | bot protection |
| mail.google.com | 301 | login |
| docs.google.com, contacts.google.com, meet.google.com, drive.google.com | 302 | login |
| twitter.com | 301 | redirects to x.com |

A 200 is *not* coverage: it means the DOM can be fetched here, which is the
precondition for verifying a port in a browser. Every "verified" claim below must
name the artifact and the observation, not the status code.

## Classification criteria

* Complexity — from the inventory's parsed metrics:
  * **A** ≤ 80 rules and ≤ 200 declarations and no fragility signal;
  * **B** ≤ 150 rules or ≤ 500 declarations, or 1–2 fragility signals;
  * **C** > 150 rules or > 500 declarations, or ≥ 3 fragility signals.
  * fragility signals = `classSubstringSelectors ≥ 20`, `hasSelectors ≥ 10`,
    `hashLikeClassCount > 0`, `importantPerRule ≥ 5`.
* Readiness:
  * **ready** — first-party, single theme, DOM reached (200), no duplicate set left;
  * **merge first** — the domain has a duplicate set that has not been consolidated;
  * **needs session** — the style was written against a logged-in DOM (probe 301/302)
    or the app requires a session (200 but login wall);
  * **needs DOM re-measurement** — page is bot-protected here (400/403) while the
    style's selectors were measured elsewhere;
  * **out of scope** — third-party UserCSS with its own license (R-07).
* Priority — **P1** merge first and verifiable without a session; **P2** single
  first-party style, verifiable; **P3** needs a session or re-measurement;
  **P4** out of scope.
* Verification status — what had actually been observed when this phase ran
  (kept as the phase-0 record; the current states are in
  `docs/maintenance/compatibility.md` and the evidence under `docs/evidence/`):
  * *verified (browser)* — `dist/x.com.user.less`, evidence in `docs/evidence/`;
  * *verified (static + synthetic page)* — `dist/reddit.com.user.less`,
    `docs/design/decisions/0002-reddit.md`;
  * *not ported* — everything else.

  Phase 9 added rendered live gates for every port that needs one. As of batch 3:
  `x.com` (landing page and login flow, decision 0012), `youtube.com` (home,
  results, watch and music, decision 0011), `tiktok.com` (feed and explore,
  decision 0003), `senglish.net` (decision 0010), `dictionary.cambridge.org`,
  `github.com`, `vietnamlinuxfamily.net`, `news.ycombinator.com` — each with its
  report under `docs/evidence/<slug>/`. `reddit.com` is the one adapter whose
  evidence is still a static page plus its own fixture (`verify:live` cannot reach
  it: 403, R-11).

## Measurements per style

| id | name | on | origin | KiB | rules | decls | `!important` | per rule | `[class*=]` | `:has()` | hash-like |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 30 | facebook.com | yes | local | 119.8 | 72 | 621 | 593 | 8.2 | 0 | 0 | 36 |
| 32 | TikTok Catppuccin Mocha — UI Fix v4 (Unified Comment Names) | no | local | 66.8 | 128 | 415 | 393 | 3.1 | 114 | 22 | 0 |
| 33 | reddit.com | no | local | 14.5 | 50 | 160 | 124 | 2.5 | 2 | 6 | 0 |
| 34 | x.com/home | no | local | 5.1 | 33 | 74 | 48 | 1.5 | 0 | 0 | 0 |
| 36 | Dark Docs | yes | remote | 223.7 | — | — | — | — | — | — | — |
| 37 | Google GTA | yes | remote | 1.9 | 19 | 43 | 15 | 0.8 | 0 | 0 | 8 |
| 39 | Google AI Mode - UltraWide | yes | remote | 4.5 | — | — | — | — | — | — | — |
| 40 | Google Classroom Rose Pine | yes | remote | 25.6 | — | — | — | — | — | — | — |
| 45 | Gmail dark loading screen | yes | remote | 0.8 | — | — | — | — | — | — | — |
| 56 | dictionary.cambridge.org | yes | local | 11.5 | 68 | 129 | 98 | 1.4 | 1 | 0 | 0 |
| 57 | chatgpt.com | yes | local | 24 | 61 | 355 | 322 | 5.3 | 29 | 1 | 0 |
| 61 | Claude — Catppuccin Mocha | yes | local | 43.9 | 46 | 819 | 778 | 16.9 | 1 | 2 | 0 |
| 62 | X.com — Catppuccin Mocha | no | local | 15.3 | 64 | 187 | 164 | 2.6 | 0 | 5 | 4 |
| 63 | Gmail — Catppuccin Mocha | no | local | 15.3 | 43 | 199 | 168 | 3.9 | 0 | 4 | 0 |
| 65 | Telegram Web — Catppuccin Mocha | yes | local | 10.9 | 8 | 175 | 175 | 21.9 | 0 | 0 | 0 |
| 67 | Vietnam Linux Family - Catppuccin Mocha | yes | local | 4.8 | 14 | 43 | 43 | 3.1 | 0 | 0 | 0 |
| 68 | GitHub – Catppuccin Mocha | yes | local | 9.7 | 17 | 137 | 137 | 8.1 | 0 | 0 | 0 |
| 69 | Facebook – Catppuccin Mocha | no | local | 5.1 | 7 | 57 | 57 | 8.1 | 0 | 0 | 0 |
| 70 | YouTube – Catppuccin Mocha | no | local | 26 | 72 | 220 | 186 | 2.6 | 3 | 0 | 0 |
| 72 | TikTok – Catppuccin Mocha | no | local | 69.1 | 131 | 442 | 420 | 3.2 | 115 | 22 | 0 |
| 74 | x.com | yes | local | 15.7 | 65 | 188 | 165 | 2.5 | 0 | 5 | 4 |
| 75 | Reddit – Catppuccin Mocha | no | local | 6.6 | 14 | 104 | 103 | 7.4 | 0 | 0 | 0 |
| 76 | Gmail – Catppuccin Mocha | yes | local | 48.3 | 231 | 386 | 168 | 0.7 | 0 | 4 | 2 |
| 77 | Gemini — Catppuccin Mocha | yes | local | 114.2 | 150 | 1047 | 936 | 6.2 | 3 | 9 | 0 |
| 79 | YouTube – Catppuccin Mocha | yes | local | 55.6 | 80 | 518 | 487 | 6.1 | 11 | 0 | 0 |
| 80 | YouTube – Catppuccin Mocha | yes | local | 64.4 | 92 | 547 | 516 | 5.6 | 11 | 0 | 0 |
| 81 | X 2 | yes | local | 38.3 | 22 | 403 | 376 | 17.1 | 1 | 0 | 0 |
| 82 | Reddit – Catppuccin Mocha 3 | yes | local | 31 | 23 | 429 | 402 | 17.5 | 0 | 0 | 0 |
| 83 | senglish.net | no | local | 13.3 | 40 | 118 | 89 | 2.2 | 3 | 0 | 0 |
| 84 | TikTok – Catppuccin Mocha (TUX)  | yes | local | 81.8 | 153 | 487 | 464 | 3 | 126 | 25 | 0 |
| 85 | Senglish – edit 2 | yes | local | 21.5 | 63 | 160 | 131 | 2.1 | 19 | 3 | 0 |
| 87 | Gmail – Catppuccin Mocha (Unified Square) | no | local | 79.5 | 331 | 670 | 449 | 1.4 | 3 | 38 | 2 |

## Domain matrix

"styles" lists every style that can apply to the domain, enabled ones first.
Complexity and readiness follow the criteria above.

| domain(s) | styles | complexity | readiness | priority | notes |
| --- | --- | --- | --- | --- | --- |
| x.com, twitter.com | 74 (on), 62, 34; 81 (on, url-prefix) | C | **done** (0012): all four merged, winner 81 | — | 62↔74 at 0.99; the port now declares all four ids, `npm run check` accounts for every declaration and `docs/audit/x-consolidation.json` dispositions each one (R-10 closed). `x.com` probed 200 by `curl`; the browser needed a desktop user agent (403 for the headless one) before it could be measured, `docs/evidence/x.com/live-rendered.json` |
| tiktok.com (+ www) | 84 (on), 72, 32 | C | merge first, verifiable | P1 | 82 conflicting declarations between the three; 355 `[class*=]` selectors; scoped in `docs/design/decisions/0003-tiktok-scoping.md`; probed 200 |
| reddit.com, old.reddit.com | 82 (on), 33, 75 | B | done (0002) | — | `dist/reddit.com.user.less`; classic `old.reddit.com` still has no verified selectors; probed 403 |
| mail.google.com, chat.google.com, meet.google.com | 76 (on), 87, 63 | C | needs session | P3 | 42 conflicting declarations; Gmail's DOM differs per app and per account; probed 301 |
| youtube.com | 80 (on), 79 (on), 70 | C | merge first, verifiable | P1 | 79↔80 at 0.97 with different scope syntaxes; 8 `*` selectors each; probed 200 |
| facebook.com, messenger.com | 30 (on), 69 | C | merge first, needs DOM re-measurement | P3 | id 30 is the largest style (119.8 KiB, 593 `!important`, 36 hashed classes); probed 400 |
| gemini.google.com | 77 (on) | C | single style, needs session; fix R-02 first | P2 | 936 `!important`, 6.2 per rule, a 190-byte global section, one font `@import`; probed 200 |
| claude.ai, claude.com | 61 (on) | C | single style, needs DOM re-measurement | P3 | 317 distinct hex values, 137 off-palette, 16.9 `!important` per rule; probed 403 |
| chatgpt.com | 57 (on) | B | single style, needs session | P3 | 29 `[class*=]` selectors; probed 200 |
| web.telegram.org | 65 (on) | B | single style, needs session | P3 | 21.9 `!important` per rule on 8 rules; probed 200 |
| github.com | 68 (on) | A | ready | P2 | 17 rules, 137 declarations, all `!important`; probed 200 |
| dictionary.cambridge.org | 56 (on) | A | ready | P2 | 68 rules, 98 declarations; probed 200 |
| vietnamlinuxfamily.net | 67 (on) | A | ready | P2 | 14 rules (a small theme); probed 200 |
| senglish.net | 85 (on), 83 | A | **done** (`0010`) | — | token-level shadcn/ui adapter, live-verified in mocha and latte, screenshots in `docs/evidence/senglish.net/`; probed 200 |
| docs.google.com, contacts.google.com, meet.google.com, drive.google.com | 36 (on) | — | out of scope | P4 | third-party UserCSS, GPL-3.0-or-later, 223 KiB, preprocessor source (R-12) |
| (id 37's own scope) | 37 (on) | A | out of scope | P4 | third-party, "No License" — must not be derived from |
| (id 39, 40, 45 scopes) | 39, 40, 45 (on) | — | out of scope | P4 | third-party UserCSS for Google surfaces and Gmail |

## Migration order proposed by this audit

1. **P1 — duplicates on reachable, login-free domains**, in ascending merge cost:
   senglish.net (83+85, 2 styles, 0 conflicts reported because the pair declares
   the same keys), youtube.com (70+79+80, watch the different scope syntaxes),
   tiktok.com (32+72+84, already scoped), then finish x.com (34+62+74) and fix
   R-10 — all four are done in phase 9 (decisions 0002, 0003, 0011, 0012).
2. **P2 — single styles on reachable domains**: github.com, dictionary.cambridge.org,
   vietnamlinuxfamily.net, then gemini.google.com (after R-02) and chatgpt.com
   (needs a session for the app itself).
3. **P3 — session/re-measurement dependent**: Gmail trio, Facebook/Messenger,
   Claude, Telegram Web. These must not claim coverage until a logged-in DOM has
   been inspected (R-11).
4. **P4 — third-party**: ids 36, 37, 39, 40, 45 stay installed in Stylus, outside
   `dist/` (R-07, R-12).

## Acceptance gate for this phase

```sh
node tools/audit/inventory.mjs   # regenerates docs/audit/style-inventory.json
node tools/audit/check.mjs       # gate: every style accounted for, docs wired to the inventory
```

`check.mjs` asserts: the inventory covers every style of the export (32/32) with
the same ids, every id appears in this matrix, the four audit documents exist with
their required sections, each risk id is referenced, and the accounting table in
`baseline.md` has one row per style.
