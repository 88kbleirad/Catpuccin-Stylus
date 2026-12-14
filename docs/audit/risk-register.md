# Risk register — baseline styles

Every risk below cites the field in `docs/audit/style-inventory.json` (or the
command) that proves it. Severity is this project's judgement, not a measurement;
the evidence column is the measurement. Regenerate with
`node tools/audit/inventory.mjs` and `node tools/audit/check.mjs`.

Summary:

| id | risk | severity | affected styles |
| --- | --- | --- | --- |
| R-01 | duplicated styles per domain, drifting apart | high | 30/69, 32/72/84, 33/75/82, 62/74, 76/87, 79/80, 83/85 |
| R-02 | CSS applied to every page | high | 77 (section 0, 190 B, enabled) |
| R-03 | `!important` density defeats site styles and its own cascade | high | 77, 61, 30, 80, 79, 84, 87, 72, 82, 32 |
| R-04 | fragile selectors: substring matches, `:has()`, hashed classes | high | 84, 72, 32, 87, 30, 57 |
| R-05 | hand-mixed colours instead of palette steps | medium | 61, 32/72/84, 33, 75, 34/74 |
| R-06 | runtime network fetches from an enabled style | medium | 77 (enabled), 33 (disabled) |
| R-07 | third-party licensing/attribution constraints | medium | 37, 39, 36, 40, 45 |
| R-08 | accessibility regressions (focus rings, hidden elements) | medium | 32, 72, 84, 77, 61, 87, 76, 33, 80 |
| R-09 | squaring avatars/icons conflicts with the intended policy **(closed for x.com in 0012)** | low | 62, 33, 84 (and the ports) |
| R-10 | documented coverage that the harness does not verify **(closed in 0012)** | high | 34, 62 (x.com port), roadmap claims |
| R-11 | authenticated surfaces never inspected | high | 63, 76, 87, 61, 57, 65, 77, 30, 69 |
| R-12 | unanalysable third-party sources | low | 36, 39, 40, 45 |
| R-13 | a port drops the site's icon-font declarations, so ligature icons render their glyph name | medium | 77 (gemini.google.com) |

## R-01 — Duplicated styles per domain

* Evidence: `duplicates[]` — 62↔74 at 0.99 declaration similarity, 79↔80 at 0.97,
  32↔72 at 0.90, 83↔85 at 0.92, 76↔87 at 0.64, plus 32/72/84 agreeing on 82
  `(selector, property)` keys (`conflicts.byPattern[0]`).
* Impact: fixes land in one copy only; `docs/design/decisions/0002-reddit.md` documents a
  case where id 82's rule was silently dead because of an unterminated comment
  (`* /`) that its siblings did not have — the browser dropped the whole rule.
* Mitigation: one artifact per domain, `baseline.ids` + `baseline.winner`, with the
  declaration accounting `npm run check` prints (reddit: 108/98/417 declarations,
  0 unexplained losses).

## R-02 — CSS applied to every page

* Evidence: `scopes.unscoped` / the "sections without any scope" table:
  **id 77 section 0**, 190 bytes, `enabled: true`.
* Impact: every navigation pays for it and it can collide with any site; the
  earlier documentation described ids 79/80/81 as the global ones, which is
  wrong (they are `regexp`/`url-prefix` scoped).
* Mitigation: fold those 190 bytes into the Gemini port's scoped section; the gate
  `node tools/audit/check.mjs` fails if a new unscoped section appears.

## R-03 — `!important` density

* Evidence: `totals.important = 8007` over 28 analyzable styles;
  per-style density in the table below (`importantPerRule`): id 65 = 21.9,
  id 82 = 17.5, id 81 = 17.1, id 61 = 16.9, ids 84/72/32 = 3.0/3.2/3.1.
* Impact: overriding needs `!important` too (the export shows that escalating),
  site-injected styles lose, and specificity reasoning stops working. The Phase 1
  decision had to justify each `!important` (`docs/design/decisions/0001-foundation.md`).
* Mitigation: phase 4 of the roadmap re-checks every `!important` against the
  "site injects styles after load" rule per site.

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

## R-04 — Fragile selectors

* Evidence: `metrics.classSubstringSelectors` (126 in id 84, 115 in 72, 114 in 32,
  29 in 57, 21 in 87, 11 in 79/80), `metrics.hasSelectors` (38 in 87, 25 in 84),
  `metrics.hashLikeClasses` (36 in id 30, 8 in 37, 4 in 62/74), examples in
  `metrics.hashLikeClasses` (`x1n2onr6`, `r-1roi411`).
* Impact: a site-side class rename turns a rule into dead code with no error; the
  TikTok styles carry 355 such substring selectors between them.
* Mitigation: prefer semantic tokens and `[data-e2e]`-style stable hooks; the port
  policy is to keep the baseline selector verbatim and record the fragility, so a
  later fix is a scoped change rather than a rewrite.

## R-05 — Hand-mixed colours

* Evidence: `metrics.paletteShades` (per-style nearest-token map),
  `metrics.offPaletteHexCount` (id 61: 137 of 317 distinct values, ids 32/72/84:
  2/3/0), and the named values `#202032`, `#262637`, `#232337`, `#ee7fa3`,
  `#9cc2fb`, `#7ba6f1`, `#8eb7fa`, `#92bafa`, `#97bdfa`.
* Impact: those values cannot follow a flavor or an accent, so a port either
  keeps them (and looks wrong under Latte) or normalises them (and must document
  the change); reddit's port normalised one such value, TikTok's scoping decision
  (`docs/design/decisions/0003-tiktok-scoping.md`) keeps seven because the alpha bytes
  do not round-trip through `fade()`.
* Mitigation: normalise case by case, in `BASELINE_NORMALIZE` (value renames) or in
  the port's `baseline.dropped` list with a reason.

## R-06 — Runtime network fetches

* Evidence: `totals.importRules = 8`; `metrics.externalUrls` and
  `inventory.externalHosts` = `fonts.googleapis.com`, `zenstorage.github.io`,
  `i.imgur.com`, `www.w3.org`. Id 77 (**enabled**) imports
  `fonts.googleapis.com/css2?family=Material+Symbols+Outlined`; id 33 (disabled)
  imports seven sheets.
* Impact: privacy (third-party request on every themed page), latency, offline
  breakage, and a policy conflict with this collection's rule that an artifact
  must not fetch anything at runtime.
* Mitigation: ports drop the imports and use `#lib.typography()`; the reddit port
  documents dropping exactly this.

## R-07 — Third-party licensing

* Evidence: the origins table in `docs/audit/baseline.md`
  (`usercss.license`): 37 = "No License", 39 = CC-BY-NC-4.0, 36 =
  GPL-3.0-or-later, 40 and 45 = MIT.
* Impact: nothing under `dist/` may absorb "No License" code; CC-BY-NC forbids
  commercial use and requires attribution; GPL-3.0-or-later would relicense a
  derived artifact.
* Mitigation: those five stay in Stylus as third-party installs and are excluded
  from the collection's scope; the audit records their metadata so the decision is
  reproducible.

## R-08 — Accessibility regressions

* Evidence: `metrics.outlineNone` (9 in each of 32/72/84, 6 in 77, 2 in 61, 1 in
  76/87) and `metrics.displayNone` (4 in 33, 2 in 37, 1 in 80).
* Impact: `outline: none` without a replacement removes the keyboard focus
  indicator; id 33 hides `#blocking-modal` / `#nsfw-qr-dialog` / the blurred
  backdrop, which can leave a site's own consent or age gate unreachable.
* Mitigation: the reddit port puts id 33's hiding behind an off-by-default
  `hideOverlays` switch; every port must keep or provide a focus ring (the
  TikTok styles undo their `outline: none` in the same sheet — 9 rules each way is
  the signal to check).

## R-09 — Squaring avatars and icons — closed for x.com (phase 9, batch 3)

* Evidence: id 62's `border-radius: 50% !important` (three rules: the avatar
  container, its image and the progress ring) is a declaration the shipped x.com
  port does not carry (audit script output), and id 33's avatar rule is an
  explicit `dropped` entry in the reddit port.
* Impact: images masked as circles become rectangles; that is a visual decision the
  collection's "square UI" rule makes deliberately, but it is invisible unless
  recorded per site.
* Mitigation executed: the policy is stated once and switch-governed
  (`docs/design/square-ui.md`, the `squareUI` checkbox every artifact ships), and
  the losing side is recorded in `baseline.dropped` with its reason — id 62's three
  rules in `docs/design/decisions/0012-x-consolidation.md`. Both states of the
  switch are measured live (x.com: 12 radii stay 12 with it off; YouTube: 188 → 0
  on; TikTok: 78 → 0 on, 58–76 off), so a user who wants circles has the switch and
  a maintainer has the numbers.

## R-10 — Documented coverage the harness does not verify — closed (phase 9, batch 3)

* Evidence (then): `dist/x.com.user.less` declared `baseline.id = 74`, while
  `docs/roadmap.md` said id 34 ("x.com/home") was merged into it. Compiling the
  artifact and diffing declarations showed 5 of id 34's 46 absent
  (`color-scheme: dark`, `color: #cdd6f4`,
  `background-color: rgb(17 17 27 / 60%) !important`, `background: #585b70`,
  `color: #fff`). Id 62 was missing 1 (R-09).
* Impact: the roadmap read as "done" while 11 % of one style and 1 declaration of
  another were unaccounted for — the same class of error the fidelity check exists
  to prevent.
* Mitigation executed: the x.com port declares `baseline.ids = [34, 62, 74, 81]`
  with `winner: 81`, `npm run check` accounts for every declaration of all four
  (one documented drop list, one documented addition list), and every key of all
  four has a machine-readable disposition in `docs/audit/x-consolidation.json`,
  re-derived and gated by `npm run audit:gate`. The roadmap wording is fixed in the
  same change. Closed in `docs/design/decisions/0012-x-consolidation.md`.

## R-11 — Authenticated surfaces never inspected

* Evidence: session probes (`curl` with a desktop UA): `mail.google.com` → 301,
  `docs.google.com` / `contacts.google.com` / `meet.google.com` / `drive.google.com`
  → 302, `claude.ai` → 403, `reddit.com` / `old.reddit.com` → 403,
  `facebook.com` → 400. The styles for ids 63, 76, 87 (Gmail), 61 (Claude),
  57 (ChatGPT), 65 (Telegram Web), 77 (Gemini), 30, 69 (Facebook) were written
  against a logged-in DOM that this environment cannot reproduce.
* Impact: their coverage claims cannot be tested here; a port could look green in
  the harness and be wrong on the real page.
* Mitigation: record the verification status per port ("static only" vs "verified
  in browser") and keep the unmeasured surfaces out of the release set. All nine
  styles now have adapters: 57/61/65/77 in phase 9.4 (two `experimental`, two
  `partial` and measured where the site let this environment in) and 30/63/69/76/87
  in phase 9.5 (five `experimental` ports of facebook.com/messenger.com and the
  Google Workspace products, whose public pages declare none of the baselines'
  custom properties). Phase 10.1 closed the reachable half of 57's gap —
  chatgpt.com's logged-out shell is measured (canvas and ink, 83–84 → 0 radiused
  elements) while the signed-in app stays unmeasured, which is why the port remains
  `experimental` ([0020](../design/decisions/0020-chatgpt-recovery.md)). Every one of them names its unmeasured surfaces in
  `statusNote` ([migration-coverage.md](migration-coverage.md),
  `docs/maintenance/compatibility.md`).

## R-12 — Unanalysable third-party sources

* Evidence: `code.analyzed = false` with `code.reason` for ids 36, 39, 40, 45
  (preprocessor in the UserCSS metadata); only id 37 is plain CSS among the remote
  set. `totals.analyzable = 28`.
* Impact: their selectors, `!important` density and colour mixing are unknown to
  this audit; they may collide with a future port on `docs.google.com` /
  `meet.google.com`.
* Mitigation: none needed for the collection (they are out of scope); if a Google
  port is ever written, these five must be re-read in Stylus's editor first.

## R-13 — A port drops the site's icon-font declarations

* Evidence: `AGENTS.md` forbids a `font-family` declaration in an adapter and the
  collection never fetches a URL at runtime, so `#lib.typography()` owns fonts.
  Baseline id 77 (Gemini) opens with an unscoped
  `@import url("https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined…")`
  and names five icon families in eight `font-family` declarations
  (`Material Symbols Outlined/Rounded/Sharp`, `Google Symbols`); all of them are
  dropped in the port, while the ligature plumbing
  (`font-feature-settings`, `font-variant-ligatures`, the `font-size: 0` mask
  routes) is carried ([decision 0016](../design/decisions/0016-gemini.md)).
* Impact: an icon span whose family the site's *own* bundle no longer names — for
  instance a font-family that only the dropped `@import` provided — renders the
  ligature name (`search`, `more_vert`) as text instead of a glyph.
* Mitigation: the port keeps the icon surfaces themed and the drop is stated in
  `meta.json > statusNote` and in README's "Known limitations"; a reader report of
  a glyph-name text is a first-class bug for the issue templates. A future variant
  could re-state the family names the site's own bundles define (read from the live
  page) without fetching anything.
