# Baseline inventory

Source of truth for the migration: `stylus-2026-12-11-12-58.json`, exported from
Stylus on 2026-12-11 (33 top-level entries: one settings object and 32 styles).

Reproduce every number below with:

```sh
node tools/audit-baseline.mjs
```

## Findings

| Metric | Value |
| --- | --- |
| Styles | 32 (21 enabled, 11 disabled) |
| Total style code | 1012 KiB |
| Styles whose code lives in the export | 27 |
| Styles installed from a URL (no local code) | 5 — ids 36, 37, 39, 40, 45 |
| Styles that define a user configuration (`==UserStyle==` / `@var`) | 0 |
| Styles using Catppuccin overrides via a shared token file | 0 |
| Styles mentioning `Maple Mono` | 0 |
| Styles that touch `border-radius` | 22 |
| Styles that set `font-family` | 6 (id 30 also ships an `@font-face`) |

## Palette strategy in the baseline

* Every local style hardcodes Mocha hex values (`#1e1e2e`, `#cba6f7`, …) directly
  in its rules; the same 26 colors are re-declared per style.
* Six styles namespace them as `--ctp-*` (ids 33, 57, 61, 70, 79, 80), the rest
  invent a private prefix (`--xm-*`, `--rd-*`, `--ttm-*`, `--tux-*`, …). The
  values are identical; only the prefix differs.
* Only id 70 mentions Latte, as a comment. No style offers a flavor choice, and
  no style can be reconfigured without editing code.
* Ad-hoc colors that are not part of the official palette appear where the
  palette had no matching step, e.g. `--xm-mid: #202032` and
  `#262637` in ids 34/74. Ports fold these back into `@surface0`.

## Configuration

Stylus supports runtime configuration only for UserCSS styles: a
`==UserStyle==` metadata block with `@var` entries, rendered as a Configure
dialog (text / color / checkbox / select / number / range), plus a
`@preprocessor` choice — see
[Writing UserCSS](https://github.com/openstyles/stylus/wiki/Writing-UserCSS).
The baseline contains **no** UserCSS style, so today "centralized
configuration" means editing each style by hand. `src/lib/palette.less` plus
the generated `@var` block in each `dist/*.user.less` is the replacement.

## Duplication (consolidation candidates)

Jaccard similarity over non-empty, non-comment code lines (`>= 0.45`):

| Similarity | Styles | Subject |
| --- | --- | --- |
| 0.95 | 32 ↔ 72 | TikTok |
| 0.93 | 62 ↔ 74 | X / twitter.com |
| 0.85 | 79 ↔ 80 | YouTube |
| 0.71 | 72 ↔ 84 | TikTok |
| 0.68 | 32 ↔ 84 | TikTok |
| 0.65 | 83 ↔ 85 | senglish.net |
| 0.61 | 76 ↔ 87 | Gmail |

Domains covered by more than one style: `chat.google.com` (63, 87),
`facebook.com` (30, 69), `mail.google.com` (63, 76, 87), `reddit.com`
(33, 75, 82), `senglish.net` (83, 85), `tiktok.com` (32, 72, 84), `x.com`
(62, 74).

## Regression risks found in the baseline

* **Ids 79, 80, 81 are enabled and carry no domain**, so Stylus applies those
  55.6 / 64.4 / 38.3 KiB stylesheets to every page. They are YouTube and X
  rewrites, and two of them (79/80) are 0.85 similar to each other. Any port
  must declare `match` domains.
* Ids 30 (119.8 KiB, 607 `!important`) and 77 (114.2 KiB, 936 `!important`)
  are the heaviest styles; both use blanket selectors (`*`, `body *`).
* Ids 36, 37, 39, 40, 45 are URL installs whose code is not present in the
  export; they cannot be audited or ported from this file alone.

## Porting implications

1. Port in domain order, one style per domain, replacing the duplicate set —
   never add a second style for a domain that already has one.
2. Each port must keep a `baseline` pointer in `src/sites/<slug>/meta.json` so
   `npm run check` can prove no declaration was lost against the original.
3. Domains with no local code (36, 37, 39, 40, 45) stay untouched until their
   source is available; they are upstream third-party styles, not Catppuccin
   ports, and are out of scope for this collection.
