# 0003 — tiktok.com: one style for the three baseline styles

Status: accepted (second consolidation in `docs/roadmap.md`). Port:
`src/sites/tiktok.com/`, artifact `dist/tiktok.com.user.less`, live evidence
`docs/evidence/tiktok.com/live-rendered.json`.

## Claim

The three baseline styles for TikTok are one theme in three copies: id 32
("TikTok Catppuccin Mocha — UI Fix v4", disabled), id 72 ("TikTok – Catppuccin
Mocha", disabled) and id 84 ("TikTok – Catppuccin Mocha (TUX)", enabled, three
sections). Merging them into `src/sites/tiktok.com/`:

* loses no declaration that is not either a per-style copy of the shared palette
  (20 `--ttm-*` names, plus `--ttm-peach` in the two disabled styles) or a
  declaration whose value the winner id 84 already carries for the same
  (selector, property) key — two exceptions are documented below;
* adds exactly the declarations the shared engines emit (the four logical corner
  longhands from `#lib.square-hard()` and the Maple Mono font stack), and nothing
  else;
* follows the flavor and the accent: the four role tokens the baseline painted
  blue (`--tux-colorPrimary`, `--tux-colorLink`, `--semi-color-primary`,
  `--semi-color-link`) are `@accent`, whose default is blue — the value the
  baseline hardcoded — so the default output is byte-identical to id 84;
* replaces the baseline's 40 hand-written `border-radius: 0` declarations with the
  shared, switchable square engine, and this port is the first one measured
  against the live DOM rather than a synthetic page.

## Evidence

`npm run audit` (`tools/audit-baseline.mjs`) — the three styles:

| id | KiB | enabled | domains | rules | declarations | `!important` | custom props |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 32 | 66.8 | no | tiktok.com | 128 | 415 | 393 | 195 |
| 72 | 69.1 | no | tiktok.com | 131 | 442 | 420 | 219 |
| 84 | 81.8 | **yes** | tiktok.com, www.tiktok.com | 153 | 487 | 466 | 220 |

Comparison of `(selector, property)` keys against the enabled id 84, with
comma-aware selector splitting (PostCSS `rule.selectors`), recounting the merge
scope this record opened with:

| style | keys | identical to 84 | same key, different value | key absent from 84 |
| --- | --- | --- | --- | --- |
| 32 | 702 | 547 | 136 | 19 |
| 72 | 794 | 634 | 141 | 19 |
| 84 | 885 | — | — | — |

The 19 absent keys per disabled style are **one palette copy** (`--ttm-peach`,
which the check drops like any other palette copy: `build/check.mjs` now resolves
the `--ttm-*` prefix) and **18 declarations** that fold into three rules — the
count of "seven declarations on three rules" is the count of distinct declaration
texts:

* the comment post/send button: `background-image` (inline SVG arrow,
  `fill='%2311111b'`), `background-repeat`, `background-position`,
  `background-size`, carried on the three selector groups the disabled styles used
  (12 of the 18 keys);
* `[data-e2e="recommend-list-item-container"] … :is(div, section, a)` (4
  selectors): `background-color: transparent`;
* `*:has([role="tablist"]) > *`: `background-color: transparent`,
  `background-image: none`.

The other 136 / 141 keys are disagreements about a value the merged styles both
declare; the port keeps id 84's, e.g. `--ui-text-primary` is `#cba6f7` (mauve) in
ids 32/72 and `#89b4fa` (blue) in id 84 — the winner rule of `build/check.mjs`
covers each of them without per-declaration bookkeeping.

Palette mapping of id 84: 20 of its 220 custom properties are its own palette copy
(`--ttm-*`, all 26-name palette values except the six it never used), `--ttm-mid`
is `#202032`, a hand-mixed grey that normalizes to `@surface0`, and no other
palette step hides in the file. 49 of the 487 declarations keep a literal value
because no palette step is byte-equal to it: 42 eight-digit alpha hexes
(`#89b4fa0a`, `#11111bd9`, `#585b7066`, …) and 5 hand-mixed primary shades
(`#9cc2fb`, `#7ba6f1`, `#8eb7fa`, `#92bafa`, `#97bdfa`), plus the `#fff` in the
logo rules and the `rgba()` tints of the Semi layer. The 20 `--ttm-*` names, the
`--ttm-peach` of the disabled styles and `--ttm-mid` are dropped in favour of the
shared palette.

Radius policy, measured on the live feed in this session (headless Chromium on
`https://www.tiktok.com/`, `body *` elements with a `border-radius`):

| build | switch on | switch off |
| --- | --- | --- |
| id 84's own 40 `border-radius: 0` declarations (first attempt) | 0 of 69 | **2 of 69** — the switch squared nothing back |
| `#lib.square-tokens()` + `#lib.square-hard()` only (accepted) | 0 of 66 | 67 of 66 — the site's own geometry |

That is why the port carries no radius declaration of its own: a transcribed reset
makes the collection-wide `squareUI` switch inert, while the engine reproduces the
result and keeps the switch meaningful.

Live matrix, the shipped artifact, one run of
`npm run verify:live:rendered -- tiktok.com https://www.tiktok.com/ --wait
'[data-e2e="recommend-list-item-container"]' --dismiss Skip --flavor mocha,latte
--accent blue,mauve --switches 1,0` (eight variants, `docs/evidence/tiktok.com/`):

| variant | radiused elements | canvas | `color-scheme` | tokens taken over | input font |
| --- | --- | --- | --- | --- | --- |
| unthemed page | 37 (27 circles) | `rgb(255, 255, 255)` | `normal` | — | `TikTokFont, Arial, …` |
| mocha/blue, switches on | 0 | `rgb(30, 30, 46)` | `dark` | 174/174 | Maple Mono NF CN |
| mocha/mauve, switches on | 0 | `rgb(30, 30, 46)` | `dark` | 174/174 | Maple Mono NF CN |
| latte/blue, switches on | 0 | `rgb(239, 241, 245)` | `light` | 174/174 | Maple Mono NF CN |
| latte/mauve, switches on | 0 | `rgb(239, 241, 245)` | `light` | 174/174 | Maple Mono NF CN |
| mocha/blue, switches off | 59 | `rgb(30, 30, 46)` | `dark` | 174/174 | `TikTokFont, Arial, …` |
| mocha/mauve, switches off | 70 | `rgb(30, 30, 46)` | `dark` | 174/174 | `TikTokFont, Arial, …` |
| latte/blue, switches off | 59 | `rgb(239, 241, 245)` | `light` | 174/174 | `TikTokFont, Arial, …` |
| latte/mauve, switches off | 58 | `rgb(239, 241, 245)` | `light` | 174/174 | `TikTokFont, Arial, …` |

"tokens taken over" counts the custom properties the artifact states as a hex
colour or `0` that the unthemed page already defined with another value — 174 of
them, all of them at the artifact's value after injection, including TikTok's own
`--tux-colorPrimary: #fe2c55`. The switch-off rows keep the palette and the color
scheme (as the mission wants: the switches govern geometry and typography, not the
theme) and return the site's own radii and font.

## Mechanism

```
src/sites/tiktok.com/meta.json   ids [32, 72, 84], winner 84, one dropped entry
                                 (`border-radius: 50%`), the square engine's four
                                 logical corner longhands as the only addition
src/sites/tiktok.com/style.less  44 sections: the Semi and TUX/UI token layers,
                                 canvas and surfaces, components, the pixel-level
                                 corrections the original author measured (kept
                                 with their Vietnamese notes), the engine calls,
                                 the folded declarations, the font policy
build/check.mjs                  PALETTE_COPY_PREFIXES gains `ttm`,
                                 PALETTE_ALIAS gains `mid: "surface0"` — the two
                                 changes that let a port inline the palette where
                                 the baseline referenced its own copy
tools/verify-live-rendered.mjs   new gate: drives headless Chromium over CDP, lets
                                 the SPA render on its real origin, injects the
                                 compiled artifact, measures before/after
```

* `baseline.ids` merges the three styles for one domain, `baseline.winner: 84`
  names the value that wins a disagreement.
* `baseline.dropped` has one entry: `border-radius: 50%` from ids 32/72 (circles
  and avatars) — id 84 and the collection's square policy zero those, and the live
  matrix shows 0 radiused elements with the engine on.
* The accent is wired to the four role tokens the baseline painted blue;
  everything else keeps its palette value, including the hand-mixed tints above,
  and the record says so instead of deriving them with `lighten()`/`fade()`, which
  does not reproduce the bytes (`fade(@blue, 3.9%)` ≠ `#89b4fa0a`).
* `#lib.scheme()` replaces the hardcoded `color-scheme: dark`, so Latte is a light
  scheme; `#lib.typography()` adds the font policy on text surfaces.

## Alternatives considered

| Alternative | Why not |
| --- | --- |
| Keep the three styles | The roadmap's one-style-per-domain rule; ids 32/72 are disabled copies of the same theme. |
| Port id 84 only (no fold) | Would lose the 18 declarations of ids 32/72 the check reports by (selector, property); they are the comment-post button, the feed transparency and the tablist transparency fixes. |
| Port id 32 ("UI Fix v4") as the winner | Disabled, 195 tokens against 84's 220, and its `--ttm-mauve` primary is a colour the TUX tokens do not agree with. |
| Whole-selector-string comparison for the merge | Reports ~100 "uncovered" declarations for ids 32/72; that number is an artifact of rule-level strings and a comma-splitting regex that breaks inside `:is(…)`. Compared comma-aware, 19 keys per style are uncovered and 18 of them fold. |
| Keep id 84's 40 `border-radius: 0` declarations | Measured: with them in place the `squareUI` switch leaves 2 of 69 elements squared — the switch would lie to the user (table above). |
| Derive the hand-mixed shades from the accent (`lighten()`, `fade()`, `mix()`) | `mix(#fff, @accent, 4%)` reproduces `#8eb7fa`, but 12 % differs by one in blue (`#97bdfa` vs `#97bdfb`) and `fade()` does not round-trip alpha 10/255; the exact bytes are kept and the limitation is recorded. |
| Keep the `--ttm-*` copies | Contradicts the single-source-of-truth rule; the check resolves them on the baseline side instead. |
| Verify against a static snapshot (`tools/verify-live.mjs`) | TikTok renders its DOM with JavaScript: the fetched HTML is an empty shell (493 px tall, no `body *` elements), so the snapshot verifies nothing. The new gate holds the SPA to the same measurements, and `verify-live.mjs` now fails loudly on a page with fewer than 50 elements. |

## Verification

* `npm run build && npm run check` — green, 4 sites (`reddit.com`,
  `senglish.net`, `tiktok.com`, `x.com`): metadata, the 4-flavor × 2-accent ×
  2-switch-state compile matrix with no unresolved Less variable, and the
  per-baseline fidelity accounting for ids 32/72/84.
* Negative tests, `npm run check` on the shipped port:
  * deleting `--ui-text-primary` fails with `declaration lost from baseline id
    32: --ui-text-primary: #cba6f7 !important` (and the same for 72 and 84);
  * removing the `#lib.square-tokens()` call fails with `declaration lost from
    baseline id 84: --semi-border-radius-small: 0 !important` (small/medium/large);
  * adding an invented `--ttm-invented: @base !important` fails with
    `undeclared declaration added by the port`.
* Live matrix above: eight variants through CDP on the real page, with the
  assertions of `tools/verify-live-rendered.mjs` (nothing collapses, the height
  does not move, declared tokens take over, the font follows the typography
  switch, the radius count falls exactly when the square engine is declared).
* `npm run verify:live -- senglish.net https://senglish.net/` — still green after
  the native-token gating and the empty-snapshot guard (99 → 0 radiused elements,
  both flavors), so the guard did not weaken the static gate.

## Limitations

* **Authenticated TikTok is not verified.** The measurements are the logged-out
  feed and explore pages: the login modal was dismissed, nothing was uploaded,
  messaged or edited. Logged-in surfaces (upload, inbox, profile editing, LIVE
  control rooms) may use selectors this port does not name.
* The hand-mixed shade family (42 alpha hexes, 5 primary shades, the `rgba()`
  tints of the Semi layer) does not follow the accent; only the four role tokens
  do. Picking mauve leaves those tints blue-tinted.
* ids 32/72 wrote their folded declarations against an earlier TikTok DOM
  revision; they are carried because the check demands every baseline
  declaration, and the live run only proves they do not break the current feed.
* The port fixes nothing in the baseline's layering: id 84 declares the same
  components several times (its sections 18–22 and 31 walk back earlier
  transparency fixes); the port inherits that as-is.
* The measurements are Chromium's. Firefox computes a few of these properties
  differently (`docs/testing/validation-report.md` records the same gap), and
  TikTok's own mobile layout was not measured.
* `squareUI` off restores the site's own radii but not the specific corners the
  *site* draws inside shadow roots or with `clip-path`; the engine cannot reach
  those, with or without the switch.

## Follow-ups

1. Re-measure the three folded rules against the current DOM and drop any whose
   component no longer exists (they are the only declarations in the port that no
   current selector justifies).
2. Decide per measured cost whether the alpha-hex shade family should follow the
   accent through `color-mix()` on the site's tokens (byte-accuracy against
   accent-following).
3. Extend `tools/verify-live-rendered.mjs` to x.com (R-10) once that domain is
   reachable, so the last uncovered baseline style (id 34) can be re-measured.
4. Phase 4: review the port's `!important` inventory (466 in the baseline) and
   publish `dist/` (the install URLs in `README.md` now include tiktok.com).
