# Palette engine — semantic tokens, configuration and validation

Status: phase 2 deliverable. Reproduce every table and number below:

```sh
npm run verify:palette              # the checks
npm run verify:palette:markdown     # the tables in this document
```

Machine-readable source: `src/lib/palette.less` (the 26 colours × 4 flavors) and
`src/lib/semantics.less` (the role definitions). Nothing in this document is
transcribed by hand.

## 1. Source of truth and resolution

`src/lib/palette.less` holds the official Catppuccin values for Latte, Frappé,
Macchiato and Mocha (26 colours each, copied from
[catppuccin/catppuccin](https://github.com/catppuccin/catppuccin), MIT).
`#lib.palette()` binds the flavor the user selected plus `@accent` (the accent
entry the user selected out of 15 palette colours).

`src/lib/semantics.less` defines roles as *aliases* of those steps:

```less
@canvas: @base;                 // role -> palette step
@ink: @text;
@ink-disabled: @overlay0;
@accent-surface: fade(@accent, 22%);   // role -> fade() of a step
@canvas-rgb: red(@canvas), green(@canvas), blue(@canvas);  // role -> triplet
```

A role never carries a literal: `tools/verify-palette.mjs` fails if any shared
module other than `palette.less` contains a hex, `rgb()` or `hsl()` value, and it
checks each role's resolution chain against the contract table in that script
(role → palette step, plus the alpha of a translucent role).

## 2. Roles

The tables are generated from the compiled fixture
(`docs/design/poc/palette.test`, not installed) for each flavor, with the default
accent for the translucent roles.

### Solid roles

| role                | resolves to | latte     | frappe    | macchiato | mocha     |
| ------------------- | ----------- | --------- | --------- | --------- | --------- |
| `@canvas`           | `@base`     | `#eff1f5` | `#303446` | `#24273a` | `#1e1e2e` |
| `@canvas-alt`       | `@mantle`   | `#e6e9ef` | `#292c3c` | `#1e2030` | `#181825` |
| `@canvas-deep`      | `@crust`    | `#dce0e8` | `#232634` | `#181926` | `#11111b` |
| `@surface`          | `@surface0` | `#ccd0da` | `#414559` | `#363a4f` | `#313244` |
| `@surface-alt`      | `@surface1` | `#bcc0cc` | `#51576d` | `#494d64` | `#45475a` |
| `@surface-hover`    | `@surface1` | `#bcc0cc` | `#51576d` | `#494d64` | `#45475a` |
| `@surface-active`   | `@surface2` | `#acb0be` | `#626880` | `#5b6078` | `#585b70` |
| `@surface-selected` | `@surface2` | `#acb0be` | `#626880` | `#5b6078` | `#585b70` |
| `@surface-disabled` | `@mantle`   | `#e6e9ef` | `#292c3c` | `#1e2030` | `#181825` |
| `@overlay`          | `@overlay0` | `#9ca0b0` | `#737994` | `#6e738d` | `#6c7086` |
| `@ink`              | `@text`     | `#4c4f69` | `#c6d0f5` | `#cad3f5` | `#cdd6f4` |
| `@ink-muted`        | `@subtext0` | `#6c6f85` | `#a5adce` | `#a5adcb` | `#a6adc8` |
| `@ink-faint`        | `@overlay2` | `#7c7f93` | `#949cbb` | `#939ab7` | `#9399b2` |
| `@ink-disabled`     | `@overlay0` | `#9ca0b0` | `#737994` | `#6e738d` | `#6c7086` |
| `@ink-on-accent`    | `@crust`    | `#dce0e8` | `#232634` | `#181926` | `#11111b` |
| `@line`             | `@surface1` | `#bcc0cc` | `#51576d` | `#494d64` | `#45475a` |
| `@line-strong`      | `@surface2` | `#acb0be` | `#626880` | `#5b6078` | `#585b70` |
| `@line-faint`       | `@surface0` | `#ccd0da` | `#414559` | `#363a4f` | `#313244` |
| `@line-disabled`    | `@surface0` | `#ccd0da` | `#414559` | `#363a4f` | `#313244` |
| `@accent-ink`       | `@accent`   | `#8839ef` | `#ca9ee6` | `#c6a0f6` | `#cba6f7` |
| `@accent-fill`      | `@accent`   | `#8839ef` | `#ca9ee6` | `#c6a0f6` | `#cba6f7` |
| `@accent-hover`     | `@lavender` | `#7287fd` | `#babbf1` | `#b7bdf8` | `#b4befe` |
| `@focus-ring`       | `@accent`   | `#8839ef` | `#ca9ee6` | `#c6a0f6` | `#cba6f7` |
| `@success`          | `@green`    | `#40a02b` | `#a6d189` | `#a6da95` | `#a6e3a1` |
| `@warning`          | `@yellow`   | `#df8e1d` | `#e5c890` | `#eed49f` | `#f9e2af` |
| `@error`            | `@red`      | `#d20f39` | `#e78284` | `#ed8796` | `#f38ba8` |
| `@info`             | `@sky`      | `#04a5e5` | `#99d1db` | `#91d7e3` | `#89dceb` |

### Translucent roles (accent: the fixture default, mauve)

| role                    | resolves to          | latte                      | frappe                      | macchiato                   | mocha                       |
| ----------------------- | -------------------- | -------------------------- | --------------------------- | --------------------------- | --------------------------- |
| `@accent-surface`       | `fade(@accent, 22%)` | `rgba(136, 57, 239, 0.22)` | `rgba(202, 158, 230, 0.22)` | `rgba(198, 160, 246, 0.22)` | `rgba(203, 166, 247, 0.22)` |
| `@accent-surface-hover` | `fade(@accent, 32%)` | `rgba(136, 57, 239, 0.32)` | `rgba(202, 158, 230, 0.32)` | `rgba(198, 160, 246, 0.32)` | `rgba(203, 166, 247, 0.32)` |
| `@success-surface`      | `fade(@green, 22%)`  | `rgba(64, 160, 43, 0.22)`  | `rgba(166, 209, 137, 0.22)` | `rgba(166, 218, 149, 0.22)` | `rgba(166, 227, 161, 0.22)` |
| `@warning-surface`      | `fade(@yellow, 22%)` | `rgba(223, 142, 29, 0.22)` | `rgba(229, 200, 144, 0.22)` | `rgba(238, 212, 159, 0.22)` | `rgba(249, 226, 175, 0.22)` |
| `@error-surface`        | `fade(@red, 22%)`    | `rgba(210, 15, 57, 0.22)`  | `rgba(231, 130, 132, 0.22)` | `rgba(237, 135, 150, 0.22)` | `rgba(243, 139, 168, 0.22)` |
| `@info-surface`         | `fade(@sky, 22%)`    | `rgba(4, 165, 229, 0.22)`  | `rgba(153, 209, 219, 0.22)` | `rgba(145, 215, 227, 0.22)` | `rgba(137, 220, 235, 0.22)` |

### RGB triplets (mocha, accent mauve)

| role                    | resolves to                                                                 | mocha           |
| ----------------------- | --------------------------------------------------------------------------- | --------------- |
| `@canvas-rgb`           | `red(@canvas), green(@canvas), blue(@canvas)`                               | `30, 30, 46`    |
| `@canvas-alt-rgb`       | `red(@canvas-alt), green(@canvas-alt), blue(@canvas-alt)`                   | `24, 24, 37`    |
| `@canvas-deep-rgb`      | `red(@canvas-deep), green(@canvas-deep), blue(@canvas-deep)`                | `17, 17, 27`    |
| `@surface-rgb`          | `red(@surface), green(@surface), blue(@surface)`                            | `49, 50, 68`    |
| `@surface-alt-rgb`      | `red(@surface-alt), green(@surface-alt), blue(@surface-alt)`                | `69, 71, 90`    |
| `@surface-hover-rgb`    | `red(@surface-hover), green(@surface-hover), blue(@surface-hover)`          | `69, 71, 90`    |
| `@surface-active-rgb`   | `red(@surface-active), green(@surface-active), blue(@surface-active)`       | `88, 91, 112`   |
| `@surface-selected-rgb` | `red(@surface-selected), green(@surface-selected), blue(@surface-selected)` | `88, 91, 112`   |
| `@surface-disabled-rgb` | `red(@surface-disabled), green(@surface-disabled), blue(@surface-disabled)` | `24, 24, 37`    |
| `@overlay-rgb`          | `red(@overlay), green(@overlay), blue(@overlay)`                            | `108, 112, 134` |
| `@ink-rgb`              | `red(@ink), green(@ink), blue(@ink)`                                        | `205, 214, 244` |
| `@ink-muted-rgb`        | `red(@ink-muted), green(@ink-muted), blue(@ink-muted)`                      | `166, 173, 200` |
| `@ink-faint-rgb`        | `red(@ink-faint), green(@ink-faint), blue(@ink-faint)`                      | `147, 153, 178` |
| `@ink-disabled-rgb`     | `red(@ink-disabled), green(@ink-disabled), blue(@ink-disabled)`             | `108, 112, 134` |
| `@ink-on-accent-rgb`    | `red(@ink-on-accent), green(@ink-on-accent), blue(@ink-on-accent)`          | `17, 17, 27`    |
| `@line-rgb`             | `red(@line), green(@line), blue(@line)`                                     | `69, 71, 90`    |
| `@line-strong-rgb`      | `red(@line-strong), green(@line-strong), blue(@line-strong)`                | `88, 91, 112`   |
| `@line-faint-rgb`       | `red(@line-faint), green(@line-faint), blue(@line-faint)`                   | `49, 50, 68`    |
| `@line-disabled-rgb`    | `red(@line-disabled), green(@line-disabled), blue(@line-disabled)`          | `49, 50, 68`    |
| `@accent-ink-rgb`       | `red(@accent-ink), green(@accent-ink), blue(@accent-ink)`                   | `203, 166, 247` |
| `@accent-fill-rgb`      | `red(@accent-fill), green(@accent-fill), blue(@accent-fill)`                | `203, 166, 247` |
| `@accent-hover-rgb`     | `red(@accent-hover), green(@accent-hover), blue(@accent-hover)`             | `180, 190, 254` |
| `@focus-ring-rgb`       | `red(@focus-ring), green(@focus-ring), blue(@focus-ring)`                   | `203, 166, 247` |
| `@success-rgb`          | `red(@success), green(@success), blue(@success)`                            | `166, 227, 161` |
| `@warning-rgb`          | `red(@warning), green(@warning), blue(@warning)`                            | `249, 226, 175` |
| `@error-rgb`            | `red(@error), green(@error), blue(@error)`                                  | `243, 139, 168` |
| `@info-rgb`             | `red(@info), green(@info), blue(@info)`                                     | `137, 220, 235` |

Roles cover the required categories: background (`@canvas`, `@canvas-alt`,
`@canvas-deep`), surface (`@surface`…`@surface-disabled`, `@overlay`), text
(`@ink`, `@ink-muted`, `@ink-faint`, `@ink-disabled`, `@ink-on-accent`), border
(`@line`, `@line-strong`, `@line-faint`, `@line-disabled`), accent
(`@accent-ink`, `@accent-fill`, `@accent-hover`), focus (`@focus-ring`), hover
(`@surface-hover`, `@accent-hover`, `@accent-surface-hover`), disabled
(`@ink-disabled`, `@surface-disabled`, `@line-disabled`), success, warning, error
and info (each plus a `-surface` tint).

## 3. RGB triplets and alpha

Website-native token systems ask for either a colour or its channels. The audit
found both shapes in the baseline (`docs/audit/style-inventory.json`):

* Google Material 3 triplets, comma separated: ids 63, 76, 87 —
  `--gm3-sys-color-background-rgb: 30, 30, 46 !important`,
  `--gm3-sys-color-on-background-rgb: 205, 214, 244 !important`;
* Gemini's `--gem-sys-color--surface--rgb: 30, 30, 46 !important`, id 77;
* Telegram's `--color-text-rgb`, ids 65/… — the same shape.

So every solid role has an `-rgb` companion, emitted exactly in that shape:
`--x-rgb: @ink-rgb` compiles to `--x-rgb: 205, 214, 244`, usable as
`rgb(var(--x-rgb))` or `rgba(var(--x-rgb), 0.5)`.

Alpha comes in three forms, all expressible from a role:

| need | construct | compiled result |
| --- | --- | --- |
| tinted surface | `fade(@accent, 22%)` or `@accent-surface` | `rgba(203, 166, 247, 0.22)` |
| arbitrary alpha over a site token | `rgba(@ink-rgb, 0.5)` | `rgba(205, 214, 244, 0.5)` |
| the site stores 8-digit hex | `#89b4fa0a`-style literals cannot be derived | kept as written by the adapter — see the limitation below and `docs/design/decisions/0003-tiktok-scoping.md` |

A third shape appears on shadcn/ui sites (senglish.net, `0010`): colours are HSL
triplets consumed as `hsl(var(--x))`. `#lib.hsl-triplet(@name; @color)` emits one
in the site's own convention (`240 21.1% 14.9%`, hue rounded, saturation and
lightness to one decimal), computed from a palette step, so such an adapter never
writes a literal either.

`fade()` is a percentage: `fade(@color, 4%)` renders `0.04`, so a baselines' own
`#…0a` (alpha 10/255 = 0.039) does not round-trip. Adapters that port such a
baseline keep the literal, and `build/check.mjs` records it in the port's
`baseline.dropped` list when it is deliberately replaced.

## 4. Light and dark color-scheme

`#lib.scheme()` emits

```less
:root, html { color-scheme: if(@flavor = latte, light, dark) !important; }
```

so the browser paints the canvas, scrollbars and form controls to match: Latte is
the collection's light flavor, the other three are dark. With
`themeMode: "auto"` the build calls an adapter's body inside a
`@media (prefers-color-scheme: light|dark)` branch, so `@flavor` is that branch's
flavor and `#lib.scheme()` reports the matching scheme without an adapter-side
condition (Stylus `@var` semantics: the wiki's `@var`/`@preprocessor` section).

`npm run verify:palette` compiles all four flavors × 15 accents and fails unless
`color-scheme` is `light` for Latte and `dark` for the rest.

## 5. Configuration metadata

One schema (`src/sites/<slug>/meta.json`) is rendered by `build/build.mjs` into
the artifact's UserCSS block. The palette-related part:

```less
@preprocessor less
@var select flavor      "Flavor" ["latte:Latte", "frappe:Frappé", "macchiato:Macchiato", "mocha:Mocha*"]
@var select accentColor "Accent" ["rosewater:Rosewater", …, "lavender:Lavender", "subtext0:Gray"]
```

* Mocha is the collection default (`build/check.mjs` fails if an adapter declares
  another `defaultFlavor`; the mission fixes Mocha).
* All four flavors are always offered, so a light-first site still gets Latte.
* The accent list is the 15 palette entries that read as an accent; `subtext0` is
  exposed as "Gray".
* A site's own switches (`meta.vars`) are generated next to these, in the same
  Configure dialog, and default to the baseline's actual behaviour.

## 6. Website-specific distinctions

The role names are the common denominator; a site's own vocabulary stays in its
adapter, expressed in palette steps:

* id 82 (reddit) distinguishes `--color-upvote-*` from `--color-downvote-*`, and
  tints banners by role (`fade(@peach, 22%)`, `fade(@red, 22%)`) — the port keeps
  those tokens and their values (`dist/reddit.com.user.less`).
* ids 63/76/87 (Gmail) pair every Material 3 colour with an `-rgb` companion; the
  port maps both, which is why the shared `-rgb` convention exists.
* id 74 (x.com) keeps primitives (`--x-black`, `--x-white`) and semantic layers
  (`--x-bg-primary`, …) separate; the port preserves both layers.
* id 84 (TikTok) carries TUX/Semi token layers plus literal alpha hexes; the
  scoping decision (`0003`) records what is kept verbatim and why.

Rule of thumb: if a site's distinction is not one of the shared roles, it belongs
in the adapter and it must be written in palette steps (or `fade()` of one); the
palette gate fails on literals *in shared modules*, not in adapters, because an
adapter's literals are the recorded transcription of a baseline.

## 7. Validation

`npm run verify:palette` builds the shipped adapters and the fixture, then:

1. compiles the fixture for **4 flavors × 15 accents** and compares every emitted
   `--semantic-*` value with the value derived from `src/lib/palette.less`
   (3600 values);
2. checks each role's resolution chain against the contract table (step and
   alpha) and that solid roles have `-rgb` companions while translucent roles do
   not;
3. checks `color-scheme` per flavor;
4. checks that the *shipped* adapters follow the flavor: `--x-bg-primary`
   (x.com) and `--color-neutral-background` (reddit.com) equal that flavor's
   `@base` for all four flavors — the acceptance gate, without editing an
   adapter;
5. checks that no shared module other than `palette.less` contains a colour
   literal;
6. checks that the fixture emits exactly the roles the module defines (no drift
   between the roles, the fixture and the docs).

Negative tests run while developing this phase (each produced the named failure,
then was reverted):

| change | failure |
| --- | --- |
| `@error: @green` | `@error resolves to @green, the contract says @red` |
| `@error-surface: fade(@red, 15%)` | `@error-surface uses 15% alpha, the contract says 22%` |
| delete `@ink-rgb` | `@ink has no -rgb companion, expected the opposite for a solid role` |
| `@ink-muted: @surface0` | `@ink-muted resolves to @surface0, the contract says @subtext0` |
| `@warning: #f9e2af` | `role warning has an unrecognised definition: #f9e2af` |
| reddit `--color-neutral-background: @mantle` | `reddit.com/latte: site token … is #e6e9ef, palette canvas is #eff1f5` |
| drop `--semantic-focus-ring` from the fixture | `role focus-ring is not emitted by the fixture` |
| `color-scheme: dark` unconditionally | `latte/rosewater: color-scheme is dark, expected light` |

## 8. Limitations

* Translucent *literals* from a baseline (`#89b4fa0a`) stay literal in an adapter:
  `fade()` cannot reproduce alpha 10/255 exactly, and the palette gate only
  forbids literals in shared modules.
* The accent is a palette colour, not a computed one: an accent that reads poorly
  on a light surface (e.g. the "Gray" entry on Latte) is the user's choice, not
  something the engine corrects.
* `-rgb` companions exist for solid roles only; a site that wants the channels of
  a tint derives them itself (`rgba(@accent-rgb, 0.22)`).
* The fixture proves the *engine*; it does not prove that an adapter uses the
  roles well — that is a port review, per site.
