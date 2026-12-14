# 0001 — Collection foundation (build pipeline, palette library, verification)

Status: accepted (phase 1). The library file this record names was split into
four modules by the architecture phase; see `0005-adapter-contract.md` for the
module list and `docs/design/architecture.md` for the layering.

## Claim

A single Less library plus a generated UserCSS file per site can replace the
baseline's copy-pasted Mocha hex values, expose all four flavors as runtime
configuration, and stay provably faithful to the styles it ports.

## Evidence

* Stylus compiles UserCSS styles itself and supports `@preprocessor less`, a
  `==UserStyle==` metadata block, and `@var` entries rendered in the Configure
  dialog — [Writing UserCSS](https://github.com/openstyles/stylus/wiki/Writing-UserCSS).
* The same metadata mechanism is what upstream Catppuccin userstyles use for
  `lightFlavor` / `darkFlavor` / `accentColor`; their library exposes
  `#lib.palette()` reading a flavor map — [userstyles.catppuccin.com](https://userstyles.catppuccin.com/contributing/tutorials/writing-a-userstyle/)
  and `https://userstyles.catppuccin.com/lib/std/v1.less`.
* Palette hex values come from the canonical
  [catppuccin/catppuccin](https://github.com/catppuccin/catppuccin) palette (MIT).
* The baseline (see `docs/baseline-inventory.md`) has 0 styles with a
  configuration block and re-declares the palette in every style.
* Verified in a real browser (headless Chromium, `x.com`, logged out): the
  generated file, with the `@-moz-document` prelude unwrapped the way Stylus
  does when it injects the style, parses to 63 rules, sets
  `html { background: #1e1e2e }` (= `@base`), `body { color: #cdd6f4 }`
  (= `@text`), `color-scheme: dark`, and reduces every element's
  `border-radius` to `0px`. Re-running with `@flavor: latte; @accentColor: blue`
  switches the same page to `#eff1f5` / `#4c4f69` and `color-scheme: light`
  without reloading the style.

## Mechanism

```
src/lib/palette.less         palette map + #lib.palette()      (split in phase 1)
src/lib/semantics.less       role aliases + #lib.semantics()   (split in phase 1)
src/lib/square.less          #lib.square()                     (split in phase 1)
src/lib/typography.less      #lib.typography()                 (split in phase 1)
src/sites/<slug>/meta.json   name, namespace, match, themeMode, defaults, baseline id
src/sites/<slug>/style.less  the rules, using @base/@text/@accent/...
build/build.mjs              metadata + inlined library + @-moz-document wrapper
dist/<slug>.user.less        installable artifact (committed; @updateURL target)
build/check.mjs              metadata, compile matrix, baseline declaration diff
```

* `themeMode: "fixed"` emits one `@var select flavor`; `"auto"` emits
  `lightFlavor` + `darkFlavor` selected through `prefers-color-scheme`.
* The library is inlined into each artifact, so an installed style never
  fetches a URL at runtime.
* `#lib.typography()` (Maple Mono NF CN) is applied only to text surfaces —
  `code`, `pre`, `kbd`, `samp` and text inputs — so SVG icons, icon fonts,
  emoji, images and video keep rendering.

## Alternatives considered

| Alternative | Why not |
| --- | --- |
| Plain CSS artifacts, no preprocessor | Flavor switching would need four artifacts per site and no runtime Configure dialog. |
| `@import` of a hosted library (upstream pattern) | Adds a runtime network dependency and a second source of truth; the artifact must be self-contained. |
| SCSS | Stylus ships Less/Stylus/USO preprocessors only. |
| Keep per-style palette copies | That is the baseline's failure mode: 26 hex values duplicated 27 times, no flavor support. |
| Universal `*` font override | Breaks icon fonts and emoji; violates the collection's "preserve native functionality" rule. |

## Verification

* `npm run build` regenerates `dist/`.
* `npm run check` asserts: metadata completeness (`@name`, `@namespace`,
  `@version`, `@description`, `@license`, `@updateURL`, `@preprocessor less`,
  `@var flavor|light+darkFlavor`, `@var accentColor`, four flavor options,
  exactly one default each), unique `@name`+`@namespace`, successful Less
  compile for all 4 flavors × 2 accents with no mixin call or Less variable left
  in the output, and, for ports with a `baseline` pointer, that no declaration of
  the baseline style is missing while the only added declaration is the font
  policy one. (Merged ports extend this: `0002-reddit.md` adds `baseline.ids`,
  the winner rule, per-baseline profiles, documented drops and `@var checkbox`
  switches.)
* Negative test performed: deleting a single declaration from
  `src/sites/x.com/style.less` makes `npm run check` fail with
  `declaration lost from baseline: --x-fg-alpha-10: …`.
* Visual evidence: `docs/evidence/x-before.png` (native light landing page) vs
  `docs/evidence/x-after-mocha.png` and `docs/evidence/x-latte-blue.png`.

## Limitations

* Fidelity is compared as a set of `property: value !important` strings, so a
  port that keeps an identical declaration inside a different selector group
  still passes. Selector-level fidelity is not machine-checked; the ports are
  line-by-line transcriptions of the baseline.
* Two deliberate value changes are whitelisted for id 74: `#202032` and
  `#262637` → `@surface0`.
* `themeMode: "auto"` is implemented but no port uses it yet, so it is exercised
  only by `npm run check`'s compile step, not by a real site.
* The logged-out x.com landing page (signup modal) is not themed; the baseline
  style did not cover it either.
* No authenticated DOM was inspected: `x.com` was verified logged out, matching
  the baseline's own scope. Sites that require a login (Gmail, Gemini, Claude,
  Telegram) must be ported against an authenticated session before their ports
  can claim coverage.
