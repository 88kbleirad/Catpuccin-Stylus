# 0015 — claude.ai / claude.com migrated (implementation coverage, phase 9.4)

Status: accepted (phase 9.4). Adapter state: `experimental` (decision 0013).

## Claim

Baseline id 61 ("Claude — Catppuccin Mocha", enabled, 44 KiB, 794 unique
declarations, 42 rules, 748 declared custom properties, 780 `!important`, scope
`claude.ai` + `claude.com`) becomes one adapter covering both domains, in which
Claude's design system ("cds") is carried in two layers: a primitive ramp of nine
hue ladders × 35 steps (`--cds-red-0` … `--cds-red-900`) **generated** from the
flavor's palette, and the semantic layer the components read (`--bg-*`,
`--text-*`, `--border-*`, `--accent-*`, `--brand-*`, `--danger-*`/`--success-*`/
`--warning-*` as `H S% L%` triplets, plus `--cds-surface-*`, `--cds-text-*`,
`--cds-fill-*`). Geometry and `color-scheme` come from the engines, the accent
family follows `@accent`, and the adapter is **implementation coverage only**:
neither of its two domains exposes the themed surface to this environment.

## Evidence

* Baseline 61, read out of `stylus-2026-12-11-12-58.json`.
* **claude.ai — blocked by an access challenge.**
  `docs/evidence/claude.ai/access.json`: the document request answers **HTTP 403**
  with `cf-mitigated: challenge` (Cloudflare), the page that renders is the
  Turnstile interstitial (title `Just a moment...`, 33 elements, 2 stylesheets, 0
  custom properties on `:root`). This environment does not solve challenges, so no
  surface of the app was inspected.
* **claude.com — a marketing site, not the app.** `access-claude.com.json` and
  `live-probe-claude.com.json`: the page renders (1306 elements, 1011 visible, 121
  rounded, 1 input), but **0 of the baseline's 748 custom properties** is declared
  by its stylesheets and only **14 of the baseline's 137 selector parts** match.
  The `cds` token vocabulary the port carries is therefore not observable on
  either reachable domain.
* `npm run check`, measured against id 61: of the **794** unique declarations,
  **127** appear verbatim in the compiled artifact, **26** are the `--ctp-*`
  palette copies the check exempts, **641** match a `baseline.dropped` entry (the
  primitive ramp, the regenerated triplets, the radius/font/scheme policies, the
  hand-mixed clay shade, the token-level mappings) and **0** is unaccounted for;
  the port adds 764 unique declarations, all covered by its 12 `baseline.added`
  patterns.
* Fixture: `src/sites/claude.ai/tests/{fixture.html,expect.json}`, **82 checks**
  (41 per flavor) over the `.cds-root` scope with its `data-mode` variants, the
  prose/Markdown surfaces, the code block and its highlight classes, the
  dialog/menu/popper family, the form controls and the scrollbars. The fixture
  declares Claude's own light-mode values for `--bg-000`, `--text-000`,
  `--border-100`, `--accent-main-100` and `--radius-md` so the port has to win the
  cascade — the check that caught the two bugs below.
* Two defects the fixture and a compile-level reading found, both fixed:
  * the ramp was emitted as `mix(@hue, @pole, @p)` with a **unitless** weight;
    Less reads a unitless weight as a fraction of one percent, so every step
    collapsed onto its pole — measured before the fix: `--cds-gray-450` was
    `#cdd6f4` (the ink) instead of `@overlay0`, and `--cds-red-0` did not exist as
    a distinct value. With `92%`/`100%` weights and the arguments in
    (pole, hue) order, `--cds-red-450` is `@red`, `--cds-red-900` is `@crust`
    (mocha) / `@text` (latte) and the ladder is monotonic;
  * twelve selector lists had been transcribed without their commas
    (`:root .cds-root .cds-root[data-mode="light"] …`, the popper family,
    `input select textarea`, the two focus lists, the `:has()` lists), which turns
    a selector list into a descendant chain that matches nothing. The baseline's
    lists are restored.

## Mechanism

* **Ramp.** `.cds-ramp(@name; @hue)` emits 35 steps: two RGB lerps — the steps
  below 450 mix the hue toward the flavor's *lightest* pole (92 % of that pole at
  step 0, none at 450), the steps above 450 toward its *darkest* (the whole pole at
  900). The poles are flavor-relative: in the three dark flavors the lightest
  surface is the ink (@text) and the darkest the crust (@crust); in Latte they are
  the canvas (@base) and the ink (@text). That is what makes one ramp work in all
  four flavors. Each step also emits its `H S% L%` triplet through
  `#lib.hsl-triplet()`.
* **Semantic layer.** Every `--bg-*`/`--text-*`/`--border-*`/`--accent-*`/
  `--brand-*`/`--danger-*`/`--success-*`/`--warning-*` triplet is emitted by
  `#lib.hsl-triplet()` from the palette step the baseline pointed at, so the
  triplet and the solid token can never disagree.
* **Clay.** `--cds-clay` is Peach; `--cds-clay-emphasized` is `mix(@red, @peach,
  22.5%)`, which reproduces the baseline's hand-mixed shade within 0.5/255 per
  channel and follows the flavor.
* **Accent.** The tokens the baseline painted blue follow `@accent`:
  `--accent-main-000/100/200` (all three are `var(--ctp-blue)` in the baseline)
  and the `--accent-100`/`-200`/`-900` `H S% L%` twins, plus `--cds-text-accent`.
  `defaultAccent: "blue"` reproduces the baseline byte for byte. Everything else
  keeps the palette step the baseline named: `--accent-main-900` is Surface1,
  `--accent-000` is the lighter Lavender step, the focus ring is Lavender, the
  clay brand family (`--cds-clay*`, `--cds-fill-brand*`, `--accent-brand`,
  `--brand-*`) and the Pro badge (`--cds-text-pro`, `--accent-pro-*`) are palette
  steps, and the status colours keep their hue.
* **Engines.** `#lib.scheme()` (the baseline hardcoded `dark` for all four
  flavors), `#lib.square-tokens(0px; radius-sm, radius-md, radius-lg, radius-xl)`
  plus `#lib.square-hard()`, and `#lib.typography()` on the text surfaces. The two
  scrim colours are `fade(@crust, 60%)` / `fade(@crust, 40%)` rather than the
  baseline's literal `rgb(17 17 27 / 60%)`, so Latte's scrim is light.

## Alternatives considered

* **Reproduce the baseline's 35 × 9 literals.** Rejected: they are Mocha values
  written for all four flavors, and their light end runs to near-white
  (`--cds-red-0: #fef6f8`), which would put a white block on a Latte page. The
  ramp is therefore regenerated and the literals are a `baseline.dropped` entry.
* **Reproduce the baseline's ramp *shape* (HSL lightness to near-white).** Not
  possible from the palette: there is no near-white step, and inventing
  `mix(@hue, #ffffff, …)` would introduce a colour the palette does not have. The
  port anchors on the flavor's own poles and says so.
* **Narrow the scope to `claude.com`.** Rejected: the baseline themes
  `claude.ai` + `claude.com`, and a Stylus `domain()` match that drops one domain
  silently un-themes it if it ever becomes reachable.
* **Two adapters, one per domain.** Rejected: one baseline, one style, one token
  vocabulary — and `claude.com` shows none of the vocabulary, so there is nothing
  to split on.
* **Wait for access before porting.** Rejected by the phase brief: port the
  declarations with documented evidence and mark the adapter `experimental`
  instead of inventing selectors or dropping them.

## Verification

* `npm run check --only claude.ai` — green: 0 unexplained losses, 17
  `baseline.dropped` and 12 `baseline.added` entries, each with a reason.
* `npm run verify:architecture` — the gate caught a real defect while this record
  was written: the first version of the port named `@blue` in the accent family,
  so `mauve` and `blue` compiled identically and the adapter's `defaultAccent`
  was inert ("the accent variable does not reach the adapter"). The accent family
  above is the fix; the gate is green with it.
* `npm run test:adapter -- claude.ai` — green: static contract and 82 fixture
  checks, both flavors; the checks include the ramp's anchor steps
  (`--cds-red-450 = @red`, `--cds-gray-450 = @overlay0`), the step that must *not*
  be the pole (`--cds-gray-0 ≠ @text` via a token-valued `notEquals`),
  `--cds-surface-*`/`--cds-text-*`, the triplets' `H S% L%` shape, `--radius-*` =
  `0px`, `color-scheme`, and the Maple Mono stack on `pre`/inputs.
* `npm run check` (whole collection) — the adapter is built to
  `experimental/claude.ai.user.less`, absent from the release artifact.
* Not run: any live measurement of the port. Neither domain exposes the surface.

## Limitations

* No surface of Claude is measured: the chat UI (claude.ai) is behind a Cloudflare
  challenge, and claude.com is the marketing site with a different DOM (0/748
  token names, 14/137 selector parts).
* The ramp is the port's own curve, not the baseline's: in Mocha the steps 0–300
  are pulled toward the ink where the baseline's were near-white. Every consumer
  of the low steps sees a different tint than the baseline produced.
* The `--cds-*` semantic names are palette tokens in this port (the baseline
  pointed them at its own `--ctp-*` copy), so a future change of Claude's design
  system has to be re-mapped by hand rather than inheriting.
* `themeMode: "fixed"`: the baseline forced one dark scheme for all four flavors;
  under Latte the port is light (`#lib.scheme()`), and Claude's own
  `data-mode`/`[data-theme]` branches are overridden through the same selector list
  the baseline used.