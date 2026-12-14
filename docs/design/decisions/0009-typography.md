# 0009 — Typography engine: verified families, local install, measured fallback

Status: accepted (phase 4).

## Claim

Maple Mono NF CN can be the collection's preferred font without bundling it, and
without a runtime fetch: the family names the artifacts reference are the ones the
official release files actually carry, the stack degrades per script when the font
is missing, and nothing functional (prose, rich editors, `select`, icon fonts,
SVG, emoji, weights, italics) is touched.

## Evidence

* Family names, read with `fc-scan` from the v7.9 release archives:
  `MapleMono-NF-CN-Regular.ttf` → `Maple Mono NF CN` (Regular/Bold/Italic),
  `MapleMono-NF-Regular.ttf` → `Maple Mono NF`, `MapleMono[wght].ttf` →
  `Maple Mono` (variable weight axis, italic file included),
  `MapleMonoNL[wght].ttf` → `Maple Mono NL` (ligatures disabled). Variants and
  package naming are documented upstream
  ([choose.md](https://github.com/subframe7536/maple-font/blob/HEAD/documentation/choose.md)).
* Licensing: `OFL.txt` is SIL Open Font License 1.1, `Copyright 2022 The Maple
  Mono Project Authors`, with **no Reserved Font Name** declared; packages ship
  `LICENSE.txt`. Redistribution is allowed with the licence; this collection
  chooses not to bundle and documents installation instead.
* Coverage of the `NF CN` face, from fontconfig after installing it:
  `U+0041` ✓, `U+0110`/`U+1EBF`/`U+1EC7` ✓ (Vietnamese), `U+6F22`/`U+3042` ✓ (CJK),
  `U+AC00` ✗ (Hangul ships in the `KR` build), `U+1F600` ✗ (no emoji in the font).
* Resolution, measured with canvas metrics in headless Chromium: with the font
  installed, the shared stack paints Latin at 249.601px against 250.453px for bare
  `monospace` and CJK at 115.2px against 97.5px; with the per-user font directory
  hidden, Latin measures 250.453px and CJK 97.5px, i.e. the fallback painted, and
  the code box shrinks from 21px to 18px tall without overflow.
* Protection: the fixture's page gives `code` a class-level
  `font-family: "Site Mono", monospace`; without `!important` the engine loses
  (measured), which is why the declaration is important — the same reasoning as the
  square engine's.
* Baseline practice: only 1 of 32 styles set a font family at all (id 77, TikTok's
  own Material Symbols stacks), and the baseline's 8 `@import`s (7 in id 33, 1 on
  the enabled id 77) are exactly the runtime font fetching this engine avoids.

## Mechanism

```
src/lib/typography.less   #lib.typography(), guarded by the standard checkbox
                          @typography (build/build.mjs emits it, default 1)
                          stack: 5 verified Maple families → platform monos →
                          libre monos (Vietnamese) → CJK monos → monospace
                          surfaces: code, pre, kbd, samp, pre/code [contenteditable],
                          textarea, single-line inputs
                          never set: size, weight, style, line-height, letter-spacing
docs/design/poc/typography.test/  fixture adapter + page (prose, code, editors,
                          controls, CJK/Vietnamese/emoji, icon font, SVG, bold/italic)
tools/verify-typography.mjs       static diff + 3 Chromium runs + docs contract
```

## Alternatives considered

| alternative | why not |
| --- | --- |
| Bundle the font in the repository | 20 MB per CJK face, and the OFL obligations move to this repository for no benefit: the font is a system asset the user installs once. |
| `@font-face` with a CDN URL | A runtime network fetch on every themed page — the policy the collection exists to avoid (0004, 0006), and the baseline's own anti-pattern (8 `@import`s). |
| Apply the font to everything (`*` or `body *`) | Breaks icon fonts and ligature icons, overrides prose and rich editors, and is exactly what the audit's "preserve native functionality" rule forbids. |
| No `!important` | Loses to any class-level site rule (measured), so the engine would usually do nothing. |
| Pin an emoji or Hangul family | The font has neither; the operating system's fallback already serves them, and pinning one would tie the artifact to a platform's font set. |
| Require the font (no fallback) | The stack degrades per script instead: monospace families carry the look with a different face, which the gate measures. |

## Verification

* `npm run verify:typography` — declaration diff for the fixture and both shipped
  adapters (only `font-family` may change with the switch); stack assertions
  (verified families in order, fallbacks present, ends in `monospace`, no
  `@font-face`/`url()`); browser probes with the font installed and hidden; the
  documentation contract.
* Negative tests used while developing (each produced the named failure, then was
  reverted): removing `!important` left the code element on `"Site Mono"`;
  dropping the CJK fallbacks failed the stack check; adding `font-size` to the
  engine failed the declaration diff; targeting `select` failed the "untouched"
  assertion; adding `@font-face` failed the runtime-font check.
* Both shipped ports keep passing `npm run check` with the new stack, since the
  check accepts the documented font policy as an addition.

## Limitations

* A site with a more specific `!important` font rule on a text surface still wins;
  that is a per-site documented exception.
* `line-height: normal` follows the font's metrics, so installing Maple Mono
  changes the line box height (measured 21px vs 18px for the code sample) — that is
  the font doing its job; declared line-heights are preserved.
* Coverage depends on which package the user installs: `CN` has no Hangul, no
  package has emoji, and only the NF builds bring Nerd Font icons.
* Resolution is proven per script with canvas metrics, and the browser probe runs
  in Chromium only.
