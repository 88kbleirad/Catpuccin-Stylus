# Baseline audit — the Stylus export of 2026-12-11

Status: phase 0 deliverable. Machine-readable source of every number that follows:
`docs/audit/style-inventory.json` (generated — do not edit by hand).

## Scope and method

* Input: `stylus-2026-12-11-12-58.json`, the Stylus export AGENTS.md designates
  as the migration baseline. 33 top-level entries: 1 settings object + 32 styles.
  `sha256` of the file is recorded in the inventory (`source.sha256`).
* Reproduce the inventory and every table in this document:

  ```sh
  node tools/audit/inventory.mjs                      # writes docs/audit/style-inventory.json
  node tools/audit/inventory.mjs --markdown accounting # also: duplicates, conflicts, risks, scopes, palette
  node tools/audit/check.mjs                          # acceptance gate for this phase
  ```

* The script reads the export and `src/lib/palette.less` (for the four
  flavors' palette values). It never writes to the export or to `src/`.
* Metrics come from PostCSS parsing of the code Stylus would inject. A style
  installed from a URL whose source uses a preprocessor is reported with
  `metrics: null` instead of invented numbers (see "Limitations").
* `!important` is counted twice: as parsed declarations (`metrics.important`)
  and as raw text occurrences (`metrics.importantTextOccurrences`). Comments
  explain the difference for style 30 below.

## Corpus accounting

Every style in the export appears exactly once. "scope" is what the style's
sections declare; for a style installed from a URL the scope is read from its
source (`@-moz-document` functions), because the export's sections are empty for
those.

| id | name                                                        | on  | origin | scope                                             | KiB   | rules | decls | !imp | code                 |
| -- | ----------------------------------------------------------- | --- | ------ | ------------------------------------------------- | ----- | ----- | ----- | ---- | -------------------- |
| 30 | facebook.com                                                | yes | local  | facebook.com, messenger.com                       | 119.8 | 72    | 621   | 593  | plain CSS            |
| 32 | TikTok Catppuccin Mocha — UI Fix v4 (Unified Comment Names) | no  | local  | tiktok.com                                        | 66.8  | 128   | 415   | 393  | plain CSS            |
| 33 | reddit.com                                                  | no  | local  | reddit.com                                        | 14.5  | 50    | 160   | 124  | plain CSS            |
| 34 | x.com/home                                                  | no  | local  | x.com/home                                        | 5.1   | 33    | 74    | 48   | plain CSS            |
| 36 | Dark Docs                                                   | yes | remote | 4 url-prefix(es); 9 regexp(s) *(from source)*     | 223.7 | —     | —     | —    | source only (less)   |
| 37 | Google GTA                                                  | yes | remote | **none**                                          | 1.9   | 19    | 43    | 15   | plain CSS            |
| 39 | Google AI Mode - UltraWide                                  | yes | remote | www.google.com *(from source)*                    | 4.5   | —     | —     | —    | source only (uso)    |
| 40 | Google Classroom Rose Pine                                  | yes | remote | 1 url-prefix(es) *(from source)*                  | 25.6  | —     | —     | —    | source only (less)   |
| 45 | Gmail dark loading screen                                   | yes | remote | mail.google.com *(from source)*                   | 0.8   | —     | —     | —    | source only (stylus) |
| 56 | dictionary.cambridge.org                                    | yes | local  | dictionary.cambridge.org                          | 11.5  | 68    | 129   | 98   | plain CSS            |
| 57 | chatgpt.com                                                 | yes | local  | chatgpt.com                                       | 24    | 61    | 355   | 322  | plain CSS            |
| 61 | Claude — Catppuccin Mocha                                   | yes | local  | claude.ai, claude.com                             | 43.9  | 46    | 819   | 778  | plain CSS            |
| 62 | X.com — Catppuccin Mocha                                    | no  | local  | x.com, twitter.com                                | 15.3  | 64    | 187   | 164  | plain CSS            |
| 63 | Gmail — Catppuccin Mocha                                    | no  | local  | mail.google.com, chat.google.com                  | 15.3  | 43    | 199   | 168  | plain CSS            |
| 65 | Telegram Web — Catppuccin Mocha                             | yes | local  | web.telegram.org                                  | 10.9  | 8     | 175   | 175  | plain CSS            |
| 67 | Vietnam Linux Family - Catppuccin Mocha                     | yes | local  | vietnamlinuxfamily.net                            | 4.8   | 14    | 43    | 43   | plain CSS            |
| 68 | GitHub – Catppuccin Mocha                                   | yes | local  | github.com                                        | 9.7   | 17    | 137   | 137  | plain CSS            |
| 69 | Facebook – Catppuccin Mocha                                 | no  | local  | facebook.com                                      | 5.1   | 7     | 57    | 57   | plain CSS            |
| 70 | YouTube – Catppuccin Mocha                                  | no  | local  | youtube.com                                       | 26    | 72    | 220   | 186  | plain CSS            |
| 72 | TikTok – Catppuccin Mocha                                   | no  | local  | tiktok.com                                        | 69.1  | 131   | 442   | 420  | plain CSS            |
| 74 | x.com                                                       | yes | local  | x.com, twitter.com                                | 15.7  | 65    | 188   | 165  | plain CSS            |
| 75 | Reddit – Catppuccin Mocha                                   | no  | local  | reddit.com                                        | 6.6   | 14    | 104   | 103  | plain CSS            |
| 76 | Gmail – Catppuccin Mocha                                    | yes | local  | mail.google.com                                   | 48.3  | 231   | 386   | 168  | plain CSS            |
| 77 | Gemini — Catppuccin Mocha                                   | yes | local  | gemini.google.com                                 | 114.2 | 150   | 1047  | 936  | plain CSS            |
| 79 | YouTube – Catppuccin Mocha                                  | yes | local  | 1 regexp(s)                                       | 55.6  | 80    | 518   | 487  | plain CSS            |
| 80 | YouTube – Catppuccin Mocha                                  | yes | local  | 4 url-prefix(es)                                  | 64.4  | 92    | 547   | 516  | plain CSS            |
| 81 | X 2                                                         | yes | local  | 9 url-prefix(es)                                  | 38.3  | 22    | 403   | 376  | plain CSS            |
| 82 | Reddit – Catppuccin Mocha 3                                 | yes | local  | reddit.com, old.reddit.com                        | 31    | 23    | 429   | 402  | plain CSS            |
| 83 | senglish.net                                                | no  | local  | senglish.net                                      | 13.3  | 40    | 118   | 89   | plain CSS            |
| 84 | TikTok – Catppuccin Mocha (TUX)                             | yes | local  | www.tiktok.com, tiktok.com                        | 81.8  | 153   | 487   | 464  | plain CSS            |
| 85 | Senglish – edit 2                                           | yes | local  | senglish.net                                      | 21.5  | 63    | 160   | 131  | plain CSS            |
| 87 | Gmail – Catppuccin Mocha (Unified Square)                   | no  | local  | mail.google.com, chat.google.com, meet.google.com | 79.5  | 331   | 670   | 449  | plain CSS            |

Totals: 32 styles (21 enabled / 11 disabled), 27 local / 5 remote,
1012.1 KiB of section code plus 256.4 KiB of cached UserCSS source
(1268.5 KiB effective), 8007 `!important` declarations (8051 text occurrences),
0 `@font-face` rules, 8 `@import` rules, 1 section without a scope.

## Origins, licensing and attribution

| id | name | license (metadata) | author | namespace | source of code |
| --- | --- | --- | --- | --- | --- |
| 36 | Dark Docs | GPL-3.0-or-later | Walter winghongchan | userstyles.world/user/winghongchan | installed from URL, `sourceCode` |
| 37 | Google GTA | **No License** | — | `?` | installed from URL, `sourceCode` |
| 39 | Google AI Mode - UltraWide | CC-BY-NC-4.0 | Alen | control.hr | installed from URL, `sourceCode` |
| 40 | Google Classroom Rose Pine | MIT | WalkQuackBack | github.com/WalkQuackBack/… | installed from URL, `sourceCode` |
| 45 | Gmail dark loading screen | MIT | Pabli | userstyles.world/user/pabli | installed from URL, `sourceCode` |

* These five are third-party UserCSS (`source.origin: "remote"`), each with an
  `updateUrl` pointing at userstyles.world; four of the five declare a
  `@preprocessor`, so their code is not plain CSS and is not audited as CSS here.
* Redistribution constraints: id 37 states **No License** (no right to copy,
  distribute or modify), id 39 is **CC-BY-NC-4.0** (attribution and
  non-commercial), id 36 is **GPL-3.0-or-later** (copyleft). None of them may be
  folded into a `dist/` artifact of this repository without complying with its
  terms; they are out of scope for the Catppuccin collection and stay in Stylus.
* The 27 local styles carry **no** license, author or description metadata in the
  export (`totals.withLicense = 5`, all of them remote), and no `==UserStyle==`
  block (`totals.withMetadataBlock = 5`). Attribution for the local set therefore
  rests on this repository's `LICENSE` and on the upstream palette credit only.
* Fourth-party references found in the code: `fonts.googleapis.com`,
  `zenstorage.github.io`, `i.imgur.com`, `www.w3.org` (`inventory.externalHosts`).

## Palette and design tokens

| id | name                                     | Mocha hexes | distinct hex | off-palette | `--ctp-*` | flavors seen |
| -- | ---------------------------------------- | ----------- | ------------ | ----------- | --------- | ------------ |
| 30 | facebook.com                             | 26          | 26           | 0           | no        | mocha        |
| 32 | TikTok Catppuccin Mocha — UI Fix v4 (Uni | 18          | 48           | 2           | no        | mocha        |
| 33 | reddit.com                               | 26          | 29           | 1           | yes       | mocha        |
| 34 | x.com/home                               | 20          | 22           | 0           | no        | mocha        |
| 36 | Dark Docs                                | —           | —            | —           | no        | —            |
| 37 | Google GTA                               | 0           | 4            | 0           | no        | —            |
| 39 | Google AI Mode - UltraWide               | —           | —            | —           | no        | —            |
| 40 | Google Classroom Rose Pine               | —           | —            | —           | no        | —            |
| 45 | Gmail dark loading screen                | —           | —            | —           | no        | —            |
| 56 | dictionary.cambridge.org                 | 17          | 18           | 0           | no        | mocha        |
| 57 | chatgpt.com                              | 26          | 33           | 0           | yes       | mocha        |
| 61 | Claude — Catppuccin Mocha                | 26          | 317          | 137         | yes       | mocha        |
| 62 | X.com — Catppuccin Mocha                 | 24          | 26           | 0           | no        | mocha        |
| 63 | Gmail — Catppuccin Mocha                 | 26          | 41           | 9           | no        | mocha        |
| 65 | Telegram Web — Catppuccin Mocha          | 23          | 74           | 4           | no        | mocha        |
| 67 | Vietnam Linux Family - Catppuccin Mocha  | 13          | 18           | 0           | no        | mocha        |
| 68 | GitHub – Catppuccin Mocha                | 19          | 22           | 2           | no        | mocha        |
| 69 | Facebook – Catppuccin Mocha              | 13          | 14           | 0           | no        | mocha        |
| 70 | YouTube – Catppuccin Mocha               | 26          | 28           | 0           | yes       | mocha        |
| 72 | TikTok – Catppuccin Mocha                | 19          | 52           | 3           | no        | mocha        |
| 74 | x.com                                    | 24          | 26           | 0           | no        | mocha        |
| 75 | Reddit – Catppuccin Mocha                | 17          | 18           | 0           | no        | mocha        |
| 76 | Gmail – Catppuccin Mocha                 | 21          | 29           | 3           | no        | mocha        |
| 77 | Gemini — Catppuccin Mocha                | 24          | 28           | 0           | no        | mocha        |
| 79 | YouTube – Catppuccin Mocha               | 26          | 26           | 0           | yes       | mocha        |
| 80 | YouTube – Catppuccin Mocha               | 26          | 26           | 0           | yes       | mocha        |
| 81 | X 2                                      | 26          | 26           | 0           | no        | mocha        |
| 82 | Reddit – Catppuccin Mocha 3              | 26          | 26           | 0           | no        | mocha        |
| 83 | senglish.net                             | 26          | 26           | 0           | no        | mocha        |
| 84 | TikTok – Catppuccin Mocha (TUX)          | 19          | 48           | 0           | no        | mocha        |
| 85 | Senglish – edit 2                        | 26          | 26           | 0           | no        | mocha        |
| 87 | Gmail – Catppuccin Mocha (Unified Square | 21          | 30           | 3           | no        | mocha        |

* 27 local styles use hard-coded Mocha values (`palette.stylesUsingMochaValues`),
  and no style uses another flavor's values
  (`palette.stylesUsingOtherFlavorValues` is empty): the export is Mocha-only,
  which is why flavor switching needs the runtime configuration phase 1 built.
* Six styles namespace the palette as `--ctp-*` (33, 57, 61, 70, 79, 80); the
  same 26 values are re-declared in every style, under a private prefix
  (`--rd-*`, `--ttm-*`, `--xm-*`, …) or not at all.
* Hand-mixed values that are *not* palette steps appear where the palette had no
  matching role, e.g. `#202032` / `#262637` (ids 34, 74, 84 — folded into
  `@surface0` in the ports), `#232337` (id 33, comment hover), `#ee7fa3` (id 75),
  and the blue tints `#9cc2fb` / `#7ba6f1` / `#8eb7fa` / `#92bafa` / `#97bdfa`
  (ids 32, 72, 84). The per-style `paletteShades` map in the inventory records,
  for every off-palette 6-digit value, the nearest Mocha token and its RGB
  distance, so a reviewer can decide case by case.
* id 61 (Claude) is the extreme case: 317 distinct hex values, 137 of them more
  than 24 RGB units away from every Mocha token.

## Radius and font policy

* Radius: 23 styles declare `border-radius` or a `*radius*` custom property
  (22 of them local; the extra one is remote id 37), which is the "square UI"
  work already present in the baseline; 84 radius declarations in id 30 alone.
* Fonts: exactly **one** style declares `font-family` (id 77, 8 declarations,
  all of them TikTok's own Material Symbols icon stacks). **No** style ships an
  `@font-face` rule, and no style sets a text font. The earlier inventory's claim
  of "6 styles set font-family (id 30 also ships an @font-face)" is wrong for the
  export: id 30's three mentions of `font-family` and its single mention of
  `@font-face` are inside comments that state the opposite.
* Eight `@import` rules exist: seven in id 33 (Google Fonts for SUSE, Arvo, Fira
  Code, Source Code Pro plus two `zenstorage.github.io` faces) and one in id 77
  (**enabled**): `https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined`.
  Any port must not inherit these: the collection's font policy is
  `#lib.typography()` and fetches nothing at runtime.

## Scope map

| scope                                                                                                                                                      | styles         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| chat.google.com                                                                                                                                            | 63, 87         |
| chatgpt.com                                                                                                                                                | 57             |
| claude.ai                                                                                                                                                  | 61             |
| claude.com                                                                                                                                                 | 61             |
| dictionary.cambridge.org                                                                                                                                   | 56             |
| facebook.com                                                                                                                                               | 30, 69         |
| gemini.google.com                                                                                                                                          | 77             |
| github.com                                                                                                                                                 | 68             |
| http://twitter.com/                                                                                                                                        | 81             |
| http://www.youtube.com/                                                                                                                                    | 80             |
| http://x.com/                                                                                                                                              | 81             |
| http://youtube.com/                                                                                                                                        | 80             |
| https://ads.x.com/                                                                                                                                         | 81             |
| https://classroom.google.com                                                                                                                               | 40             |
| https://docs.google.com/document/d/                                                                                                                        | 36             |
| https://docs.google.com/document/u/                                                                                                                        | 36             |
| https://docs.google.com/sharing/driveshare                                                                                                                 | 36             |
| https://docs.google.com/viewer?a=v&pid=kix-pp&srcid=id%3D1lsgKVqNTqLPVvc5ZTz22EXHH4dOpGnHnZMykE-5ZKk0%2Cprint%3D1%2Cmp%3Df&chrome=false&pp=true&authuser=0 | 36             |
| https://mobile.twitter.com/                                                                                                                                | 81             |
| https://pro.x.com/                                                                                                                                         | 81             |
| https://twitter.com/                                                                                                                                       | 81             |
| https://www.twitter.com/                                                                                                                                   | 81             |
| https://www.x.com/                                                                                                                                         | 81             |
| https://www.youtube.com/                                                                                                                                   | 80             |
| https://x.com/                                                                                                                                             | 81             |
| https://youtube.com/                                                                                                                                       | 80             |
| mail.google.com                                                                                                                                            | 45, 63, 76, 87 |
| meet.google.com                                                                                                                                            | 87             |
| messenger.com                                                                                                                                              | 30             |
| old.reddit.com                                                                                                                                             | 82             |
| reddit.com                                                                                                                                                 | 33, 75, 82     |
| senglish.net                                                                                                                                               | 83, 85         |
| tiktok.com                                                                                                                                                 | 32, 72, 84     |
| twitter.com                                                                                                                                                | 62, 74         |
| vietnamlinuxfamily.net                                                                                                                                     | 67             |
| web.telegram.org                                                                                                                                           | 65             |
| www.google.com                                                                                                                                             | 39             |
| www.tiktok.com                                                                                                                                             | 84             |
| x.com                                                                                                                                                      | 62, 74         |
| x.com/home                                                                                                                                                 | 34             |
| youtube.com                                                                                                                                                | 70             |

regexp scopes:

| regexp                                                                                                                                                                    | styles |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `^https?://(www\.)?youtube\.com/(?!embed)`                                                                                                                                | 79     |
| `https:\\/\\/contacts\\.google\\.com\\/widget\\/hovercard\\/v\\/2\\?origin=https%3A%2F%2Fdocs\\.google\\.com[\\S]+parent=https%3A%2F%2Fdocs\\.google\\.com[\\S]+`         | 36     |
| `https:\\/\\/docs\\.google\\.com\\/document\\/d[\\S]+\\/pub#[\\S]+`                                                                                                       | 36     |
| `https:\\/\\/docs\\.google\\.com\\/document\\/u\\/[0-9]+\\/d\\/.*`                                                                                                        | 36     |
| `https:\\/\\/docs\\.google\\.com\\/drivesharing\\/dialog\\/share\\?[\\s\\S]+&origin=https%3A%2F%2Fdocs\\.google\\.com[\\s\\S]+`                                           | 36     |
| `https:\\/\\/docs\\.google\\.com\\/picker\\/v2\\/home\\?[\\s\\S]+Google%20Images[\\s\\S]+parent=https%3A%2F%2Fdocs\\.google\\.com[\\s\\S]+`                               | 36     |
| `https:\\/\\/docs\\.google\\.com\\/sharing\\/boq\\/driveshare\\?[\\s\\S]+origin=https%3A%2F%2Fdocs\\.google\\.com`                                                        | 36     |
| `https:\\/\\/drive\\.google\\.com\\/picker\\/minpick\\/main\\?parent=https%3A%2F%2Fdocs\\.google\\.com&mreq=[\\S]+%22application%2Fvnd\\.google-apps\\.document%22[\\S]+` | 36     |
| `https:\\/\\/meet\\.google\\.com\\/_\\/frame\\?authuser=[0-9]+&frameType=2&origin=https%3A%2F%2Fdocs.google.com#cb=pip_frame`                                             | 36     |
| `https:\\/\\/meet\\.google\\.com\\/_\\/frame\\?authuser=[0-9]+&frameType=6&origin=https%3A%2F%2Fdocs\\.google\\.com#cb=pip_frame`                                         | 36     |

sections without any scope (they apply to every page):

| style | section | bytes | enabled | name                      |
| ----- | ------- | ----- | ------- | ------------------------- |
| 77    | 0       | 190   | yes     | Gemini — Catppuccin Mocha |

* The one section without a scope belongs to **id 77 section 0** (190 bytes,
  enabled): that CSS is applied on every page the browser visits.
* Ids 79, 80 and 81 are **not** unscoped, contrary to the earlier inventory: id 79
  scopes itself with a `regexp()`, ids 80 and 81 with four and nine `url-prefix`
  entries. The earlier claim ("enabled and carry no domain → they apply to every
  page") confused "no `domains` entry" with "no scope".
* Domains covered by more than one style, in declaration-conflict terms: see the
  next two sections.

## Duplicate styles

Pairwise similarity over non-empty code lines and over declaration multisets
(1.0 = identical). Threshold 0.45 on either measure.

| a  | b  | line sim. | decl sim. | shared scope       | KiB   |
| -- | -- | --------- | --------- | ------------------ | ----- |
| 62 | 74 | 0.93      | 0.99      | x.com, twitter.com | 31.0  |
| 79 | 80 | 0.85      | 0.97      | — (see notes)      | 120.0 |
| 32 | 72 | 0.95      | 0.9       | tiktok.com         | 135.9 |
| 83 | 85 | 0.65      | 0.92      | senglish.net       | 34.8  |
| 72 | 84 | 0.71      | 0.6       | tiktok.com         | 150.9 |
| 32 | 84 | 0.68      | 0.55      | tiktok.com         | 148.7 |
| 76 | 87 | 0.61      | 0.64      | mail.google.com    | 127.8 |

* 79 ↔ 80 share no scope *token* (a `regexp()` versus four `url-prefix` entries)
  but target the same site; the similarity is computed from code only.
* 62 ↔ 74 are the same style at 0.99 declaration similarity (id 74 is enabled).
* Consolidating each pair is the roadmap's consolidation list; `docs/design/decisions/0002-reddit.md`
  shows what a consolidation costs and how it is verified.

## Conflicting declarations

A conflict is a `(selector, property)` pair declared with different values by two
or more styles that can apply to a common domain. 160 such declarations exist, in
four groups:

| styles       | conflicting declarations | example selector                                                         | property                       |
| ------------ | ------------------------ | ------------------------------------------------------------------------ | ------------------------------ |
| 32 + 72 + 84 | 82                       | `:is(:root, html, body, [data-theme], [data-tux-theme], [data-tux-color` | --tux-colorBGBrand             |
| 63 + 76 + 87 | 42                       | `*`                                                                      | --gm3-sys-color-background-rgb |
| 30 + 69      | 31                       | `:root, body, body *`                                                    | --accent                       |
| 72 + 84      | 5                        | `:root, body, body *`                                                    | --semi-color-link              |

* The largest groups are exactly the duplicate sets, so a consolidation removes
  the conflict rather than picking a winner by luck (`baseline.winner` in the
  port's `meta.json` does pick one, and the check proves the loser's declaration
  is gone on purpose).
* Conflicts between styles that can never meet are not reported: the styles that
  agree on `*`-level selectors but target different domains (for example the
  `--accent` custom property declared by many styles) are filtered by the common
  domain requirement.

## Selector fragility and `!important`

| id | on  | !important | !imp/rule | rules | `[class*=]` | `:has()` | hash-like classes | `*` | display:none | outline:none |
| -- | --- | ---------- | --------- | ----- | ----------- | -------- | ----------------- | --- | ------------ | ------------ |
| 77 | yes | 936        | 6.2       | 150   | 3           | 9        | 0                 | 4   | 0            | 6            |
| 61 | yes | 778        | 16.9      | 46    | 1           | 2        | 0                 | 3   | 0            | 2            |
| 30 | yes | 593        | 8.2       | 72    | 0           | 0        | 36                | 8   | 0            | 0            |
| 80 | yes | 516        | 5.6       | 92    | 11          | 0        | 0                 | 8   | 1            | 0            |
| 79 | yes | 487        | 6.1       | 80    | 11          | 0        | 0                 | 8   | 0            | 0            |
| 84 | yes | 464        | 3         | 153   | 126         | 25       | 0                 | 4   | 0            | 9            |
| 87 | no  | 449        | 1.4       | 331   | 3           | 38       | 2                 | 21  | 0            | 1            |
| 72 | no  | 420        | 3.2       | 131   | 115         | 22       | 0                 | 4   | 0            | 9            |
| 82 | yes | 402        | 17.5      | 23    | 0           | 0        | 0                 | 7   | 0            | 0            |
| 32 | no  | 393        | 3.1       | 128   | 114         | 22       | 0                 | 2   | 0            | 9            |
| 81 | yes | 376        | 17.1      | 22    | 1           | 0        | 0                 | 4   | 0            | 0            |
| 57 | yes | 322        | 5.3       | 61    | 29          | 1        | 0                 | 0   | 0            | 0            |
| 70 | no  | 186        | 2.6       | 72    | 3           | 0        | 0                 | 3   | 0            | 0            |
| 65 | yes | 175        | 21.9      | 8     | 0           | 0        | 0                 | 0   | 0            | 0            |
| 63 | no  | 168        | 3.9       | 43    | 0           | 4        | 0                 | 1   | 0            | 0            |
| 76 | yes | 168        | 0.7       | 231   | 0           | 4        | 2                 | 10  | 0            | 1            |
| 74 | yes | 165        | 2.5       | 65    | 0           | 5        | 4                 | 2   | 0            | 0            |
| 62 | no  | 164        | 2.6       | 64    | 0           | 5        | 4                 | 1   | 0            | 0            |
| 68 | yes | 137        | 8.1       | 17    | 0           | 0        | 0                 | 0   | 0            | 0            |
| 85 | yes | 131        | 2.1       | 63    | 19          | 3        | 0                 | 8   | 0            | 0            |
| 33 | no  | 124        | 2.5       | 50    | 2           | 6        | 0                 | 0   | 4            | 0            |
| 75 | no  | 103        | 7.4       | 14    | 0           | 0        | 0                 | 2   | 0            | 0            |
| 56 | yes | 98         | 1.4       | 68    | 1           | 0        | 0                 | 1   | 0            | 0            |
| 83 | no  | 89         | 2.2       | 40    | 3           | 0        | 0                 | 4   | 0            | 0            |
| 69 | no  | 57         | 8.1       | 7     | 0           | 0        | 0                 | 2   | 0            | 0            |
| 34 | no  | 48         | 1.5       | 33    | 0           | 0        | 0                 | 0   | 0            | 0            |
| 67 | yes | 43         | 3.1       | 14    | 0           | 0        | 0                 | 1   | 0            | 0            |
| 37 | yes | 15         | 0.8       | 19    | 0           | 0        | 8                 | 0   | 2            | 0            |

* `[class*=…]` substring selectors (126 in id 84, 115/114 in 72/32, 29 in 57, 21
  in 87) break silently when the site renames or re-hashes its classes.
* 36 hash-like class names in id 30 (Facebook `x1…` classes) and 4 in ids 62/74
  (X's `.r-1roi411`) are the strongest fragility evidence: they are generated by
  the site's build, not authored.
* `:has()` is used 38 times in id 87 and 25/22 times in the TikTok styles; it is
  a matching-cost and support-surface risk (all current engines support it).
* `outline: none` appears 9 times in each TikTok style and 6 times in id 77:
  those rules remove the keyboard focus indicator, which is an accessibility
  regression unless a replacement ring is provided.
* `display: none` on ids 33, 37 and 80 removes elements the site may rely on
  (id 33 hides `#blocking-modal`, `#nsfw-qr-dialog` and the blurred backdrop).

## Documented claims vs verified results

| claim (source) | verdict | evidence |
| --- | --- | --- |
| 32 styles, 21 enabled, 11 disabled (`docs/baseline-inventory.md`) | confirmed | `totals` |
| 1012 KiB of style code | confirmed | `totals.sectionCodeKib = 1012.1` |
| 27 styles keep their code in the export, 5 are URL installs | confirmed, with a correction | the 5 remote styles have no section code **but** carry 256.4 KiB of cached `sourceCode` in the export (`totals.sourceCodeKib`), so their CSS can be inspected after all — if the preprocessor is accounted for (4 of 5 use one) |
| "Styles that define a user configuration: 0" | **corrected** | `totals.withConfig = 4`: ids 36, 39, 40, 45 declare `@var` entries in `usercssData.vars` (among them `document-filter`, a `select`, and `document-contrast`, a `number`). The claim holds only for the 27 local styles |
| "Styles using Catppuccin overrides via a shared token file: 0" | confirmed | no style imports a shared library; each re-declares the palette |
| "Styles mentioning `Maple Mono`: 0" | confirmed | no match for the font name anywhere in the export |
| "22 styles touch `border-radius`" | confirmed | 22 local styles (+1 remote: 37) |
| "6 styles set `font-family` (id 30 also ships an `@font-face`)" | **corrected** | 1 style sets `font-family` (id 77) and 0 ship `@font-face`; id 30's mentions are comment text |
| "Only id 70 mentions Latte, as a comment" | confirmed for values | `palette.stylesUsingOtherFlavorValues = []` — no Latte/Frappé/Macchiato value is used |
| "Ids 79, 80, 81 are enabled and carry no domain, so they apply to every page" | **corrected** | they carry `regexps`/`urlPrefixes` scopes; the only unscoped section is id 77's 190-byte one |
| "id 30 is 119.8 KiB with 607 `!important`" | corrected in precision | 593 `!important` declarations; 607 raw text occurrences, the extra 14 being comment text |
| "id 77 is 114.2 KiB with 936 `!important`" | confirmed | 936 declarations in both measures |
| similarity 0.95 (32↔72), 0.93 (62↔74), 0.85 (79↔80), 0.71 (72↔84), 0.68 (32↔84), 0.65 (83↔85), 0.61 (76↔87) | confirmed | same line-based Jaccard, to two decimals |
| "Domains covered by more than one style" list | confirmed, extended | the inventory also resolves URL-prefix and regexp scopes, and adds declaration-conflict counts per group |
| "id 33's three variants are consolidated" (`docs/roadmap.md`, consolidation item 1) | confirmed | `dist/reddit.com.user.less` + `docs/design/decisions/0002-reddit.md` |
| "x.com/home (34) merged into the phase 1 port" (`docs/roadmap.md` phase 3) | **not verified** | `dist/x.com.user.less` declares `baseline.id = 74` only; its compiled CSS is missing 5 of id 34's 46 declarations (`color-scheme: dark`, `color: #cdd6f4`, `background-color: rgb(17 17 27 / 60%) !important`, `background: #585b70`, `color: #fff`). Id 62 is missing 1 (`border-radius: 50%`, a deliberate policy difference) |

## Stylus capabilities and limitations (authoritative references)

| capability | what the reference says | what this collection relies on |
| --- | --- | --- |
| UserCSS metadata block | required for configuration; a style with `==UserStyle==` and `@var` gets a Configure dialog ([Writing UserCSS](https://github.com/openstyles/stylus/wiki/Writing-UserCSS)) | `build/build.mjs` generates one per artifact |
| `@var` types | `text`, `color`, `checkbox` (value `1`/`0`), `select` (JSON object or array, default marked with `*`), `range`, `number` | `select` for flavor/accent, `checkbox` for the two Reddit switches |
| `@preprocessor` | `default`, `uso`, `less`, `stylus`; with `less` a `@var` becomes a Less variable (`@myBorder`) | every artifact is `@preprocessor less`; the check injects the same variables |
| preprocessor gaps | `@import`, `@require` and `@font-face` are not available to the Stylus-language preprocessor | the collection inlines its library instead of importing it |
| install source | the URL of a style must end in `.user.css`, `.user.styl` or `.user.less` for the installer to open | artifacts are `.user.less` under `dist/` |
| scope syntax | `@-moz-document` with `url()`, `url-prefix()`, `domain()` (domain or subdomain), `media-document()`, `regexp()`; only Firefox implements it natively ([MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@document)) | ports emit `@-moz-document domain(...)`; Stylus performs the matching itself in other browsers |
| update path | `@updateURL` when present, otherwise the URL the style was installed from | `@updateURL` points at the raw `dist/` file |

Not verified here: nothing in this audit exercises the extension itself. The
`@var` → Less-variable mapping is confirmed by the wiki and by
`npm run check` compiling the generated artifacts with injected variables; the
Configure dialog, the installer and the update flow are documented behaviour I
have not driven in a browser this phase.

## Limitations of this audit

* Metrics are computed on the code as exported. A remote style whose source uses
  a preprocessor is not parsed (`metrics: null`): 4 of the 5 remote styles.
* "Conflicts" is a textual, per-`(selector, property)` comparison. It cannot see
  two different selectors that match the same element, and it deliberately
  ignores styles that share no domain.
* Fragility, hash-like class names and "off-palette colour" are heuristics with
  the exact thresholds recorded in `tools/audit/inventory.mjs`; they rank work,
  they do not prove breakage.
* No DOM was inspected in this phase: the numbers describe the styles, not their
  effect on any page. Reachability was probed separately (see
  `docs/audit/compatibility-matrix.md`), which is not the same as coverage.
* 0 `@font-face` and 1 `font-family` style are statements about the export; a
  remote style's cached source may reference fonts in ways its preprocessor
  syntax hides (id 36's `sourceCode`, 223 KiB, was not parsed).
