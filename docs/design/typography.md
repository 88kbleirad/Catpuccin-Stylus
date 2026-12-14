# Typography engine — Maple Mono NF CN, fallbacks and measurements

See [decision 0023](decisions/0023-typography-reproducibility.md) and §8 for Linux test setup.

```sh
npm run verify:typography          # static diff + headless Chromium measurements + docs contract
npm run verify:typography:report   # print local observations without writing the reference
npm run verify:typography -- --reference  # require the §7 environment and exact table
```

Sources: `src/lib/typography.less` (the engine),
`docs/design/poc/typography.test/` (fixture adapter + page).

## 1. Font verification (official release files)

Downloaded [v7.9](https://github.com/subframe7536/maple-font/releases/tag/v7.9), extracted the TTFs and read their name
tables with `fc-scan`:

| release file | family name (verified) | style |
| --- | --- | --- |
| `MapleMono-NF-CN-Regular.ttf` | `Maple Mono NF CN` | Regular |
| `MapleMono-NF-CN-Bold.ttf` | `Maple Mono NF CN` | Bold |
| `MapleMono-NF-CN-Italic.ttf` | `Maple Mono NF CN` | Italic |
| `MapleMono-NF-Regular.ttf` | `Maple Mono NF` | Regular |
| `MapleMono[wght].ttf` | `Maple Mono` | variable (`wght` axis) |
| `MapleMonoNL[wght].ttf` | `Maple Mono NL` | variable, ligatures disabled |

`Maple Mono CN` (CJK without Nerd Font icons) follows the release's documented
naming rule (`base + locale`, the rule the verified `NF-CN` file follows); its
package is 140 MB, so it is named here but not downloaded.

Variants, from the upstream documentation
([choose.md](https://github.com/subframe7536/maple-font/blob/HEAD/documentation/choose.md)):
weights are continuous in the variable font (`MapleMono[wght].ttf`, italic file
included); static packages ship Thin…ExtraBold plus italics; `NL` disables
ligatures; `NR`/`SL` are narrower widths; `NFM`/`NFP` change Nerd Font icon
spacing; `CN`/`TC`/`JP`/`KR` pick the CJK locale.

## 2. Licensing and redistribution

* `OFL.txt` in the repository: **SIL Open Font License 1.1**, first line
  `Copyright 2022 The Maple Mono Project Authors
  (https://github.com/subframe7536/maple-font)`.
* The licence text present is the standard OFL body; the copyright line declares
  **no Reserved Font Name**, so the OFL's name restriction does not apply.
* OFL allows bundling and redistribution provided the font is not sold on its own
  and the licence accompanies the files; the `MapleMono-Variable.zip` package
  ships `LICENSE.txt` for exactly that.
* This collection does **not** bundle or redistribute the font: it references the
  installed family by name and documents installation (§9). That keeps the
  artifact self-contained without shipping 20 MB per face, and keeps the OFL
  obligations with the user's own installation.
* Credit is in `README.md` ("Font: Maple Mono (OFL) — not bundled, install it
  locally to use it").

## 3. Local install versus webfont

Decision: **local install only**, with a documented opt-in for users who want a
webfont.

| option | verdict |
| --- | --- |
| Local install (system font) | chosen: no runtime request, no CSP interaction, works offline, and the engine degrades to the fallback stack when the family is missing (measured in §7) |
| `@font-face` with a URL in the artifact | rejected: the collection forbids runtime network fetches (`docs/design/decisions/0004-distribution-model.md`, `0006-shared-configuration.md`), and the audit counted 8 such `@import`s in the baseline (7 in id 33, 1 in id 77 — the id 77 one is on an *enabled* style) |
| `@font-face` with `local()` only | unnecessary: naming the family in `font-family` already resolves a locally installed face |
| CDN (`fontsource`, ZeoSeven, Chinese Web Fonts Plan) | documented for users who want it; it is a webfont package the user installs into their own setup, not something an artifact embeds |

## 4. The stack

```less
"Maple Mono NF CN", "Maple Mono NF", "Maple Mono CN", "Maple Mono",
"Maple Mono NL", ui-monospace, "SFMono-Regular", Menlo, Consolas,
"Liberation Mono", "DejaVu Sans Mono", "Noto Sans Mono CJK SC",
"Sarasa Mono SC", "PingFang SC", "Hiragino Sans", "Microsoft YaHei",
"Malgun Gothic", monospace
```

* The five Maple families come first, in the order of "most complete install
  first": icons + CJK, icons, CJK, plain, ligature-free.
* Then the platform mono keywords (`ui-monospace`, `SFMono-Regular`, Menlo,
  Consolas) and two libre monos (`Liberation Mono`, `DejaVu Sans Mono` — the
  latter covers Vietnamese).
* Then CJK monoscripts (`Noto Sans Mono CJK SC`, `Sarasa Mono SC`) and the CJK
  families shipped by macOS/Windows (`PingFang SC`, `Hiragino Sans`,
  `Microsoft YaHei`, `Malgun Gothic` for Hangul).
* `monospace` last, so a platform without any of the above still gets a
  monospace face rather than a proportional default.
* No emoji family is pinned: emoji are served by the operating system's own
  fallback (measured in §7), which keeps the artifact independent of any
  platform's emoji font.

The declaration is `!important`, for the same reason the square engine uses it: a
site that names a font for its own code block does it with a class selector
(`.code-surface`, `pre.hljs`), which would otherwise win — the fixture measures
exactly that (off-state family `"Site Mono"`, on-state `"Maple Mono NF CN"`).

## 5. What the engine covers

Text surfaces: `code`, `pre`, `kbd`, `samp`, `pre [contenteditable]`,
`code [contenteditable]`, `textarea`, and the single-line input types
(`text`, `search`, `email`, `password`, `url`, `tel`, `number`).

Deliberately not covered, so nothing functional breaks:

* **prose**: `body` and content text keep the site's face (measured: `Georgia`
  untouched);
* **rich-text editors**: `[contenteditable]` outside `pre`/`code` (Gmail compose,
  ChatGPT's composer, Claude's editor) keep the site's prose font; only an
  editable region *inside* a code block gets the mono stack;
* **`select`**: its options are usually prose labels (measured: untouched);
* **icon fonts**: elements styled with an icon family (Material Symbols, Font
  Awesome) keep it (measured: `"Material Symbols Outlined"` untouched), which also
  preserves ligature-based icon rendering;
* **SVG, images, video, emoji**: no font is declared on them at all.

## 6. Semantics preserved

The engine sets **only** `font-family`. `font-size`, `font-weight`, `font-style`,
`line-height`, `letter-spacing`, `font-variant-*` and `text-transform` are never
touched, so a site's hierarchy, its `font-weight` tokens and its italics survive:
the gate fails if any of those differ between the switch states, and the fixture
measures `weight 700` / `style italic` inside a code surface.

## 7. Measurements

The original phase 4 table is retained verbatim. The canvas columns labelled
“stack” and “resolution” compare `"Maple Mono NF CN", monospace` with `monospace`
at 16px. Widths describe layout. The actual compiled stack is checked separately
on `<code>` nodes using Chromium's `CSS.getPlatformFontsForNode`.

Reference environment for remeasurement (OS, `chromium --version`, SHA-256 of
sorted `fc-list` family, PostScript name and font version records with LF endings)

```text
Debian GNU/Linux 13 (trixie) | Chromium 154.0.8037.57 built on Debian GNU/Linux 13 (trixie) | 31638a1b32057886cb1570e10504e5440174b2bb8076385c53a276ea7b15c8fa
```

The reference uses Fontconfig 2.15.0-2.3, Maple Mono NF CN v7.9,
fonts-dejavu-core 2.37-8, fonts-liberation 1:2.1.5-3,
fonts-noto-cjk 1:20240730+repack1-1, fonts-noto-color-emoji 2.051-0+deb13u1
and fonts-wqy-zenhei 0.9.45-8. To inspect the inventory, run
`fc-list -f '%{family[0]}|%{postscriptname}|%{fontversion}\n' | LC_ALL=C sort`.
The original table did not record all package versions. This fingerprint describes
the environment used for replay.

| probe | measured (switch on; off where it matters) |
| --- | --- |
| `hangul (script)` | stack 48px vs monospace 48px — OS fallback expected |
| `emoji (script)` | stack 19.963px vs monospace 19.963px — OS fallback expected |
| `code` | family "Maple Mono NF CN" · weight 400 · style normal · line-height 22.4px (off: 22.4px) · box 173×21 (scroll 0×0) |
| `pre` | family "Maple Mono NF CN" · weight 400 · style normal · line-height 22.4px (off: 22.4px) · box 230×92 (scroll 814×75) |
| `kbd` | family "Maple Mono NF CN" · weight 400 · style normal · line-height 19.2px (off: 19.2px) · box 38×21 (scroll 0×0) |
| `samp` | family "Maple Mono NF CN" · weight 400 · style normal · line-height 19.2px (off: 19.2px) · box 48×21 (scroll 0×0) |
| `textarea` | family "Maple Mono NF CN" · weight 400 · style normal · line-height 16px (off: 16px) · box 185×42 (scroll 183×40) |
| `input-text` | family "Maple Mono NF CN" · weight 400 · style normal · line-height 16px (off: 16px) · box 242×26 (scroll 240×25) |
| `input-search` | family "Maple Mono NF CN" · weight 400 · style normal · line-height 16px (off: 16px) · box 242×26 (scroll 240×25) |
| `input-number` | family "Maple Mono NF CN" · weight 400 · style normal · line-height 16px (off: 16px) · box 242×26 (scroll 240×25) |
| `ce-plain-inner` | family "Maple Mono NF CN" · weight 400 · style normal · line-height 22.4px (off: 22.4px) · box 221×21 (scroll 0×0) |
| `prose` | untouched · Georgia · weight 400 · style normal · 507×36 |
| `select` | untouched · "Site UI" · weight 400 · style normal · 150×27 |
| `ce-rich` | untouched · Georgia · weight 400 · style normal · 741×34 |
| `icon-font` | untouched · "Material Symbols Outlined" · weight 400 · style normal · 63×37 |
| `svg-icon` | untouched · Georgia · weight 400 · style normal · 42×42 |
| `emoji` | untouched · Georgia · weight 400 · style normal · 214×38 |
| `bold` | inherits the stack · "Maple Mono NF CN" · weight 700 · style normal · 77×21 |
| `italic-em` | inherits the stack · "Maple Mono NF CN" · weight 400 · style italic · 96×21 |
| `fallback branch (family not installed)` | exercised: latin 250.453px = monospace 250.453px · cjk 97.5/97.5 · code box 173×18 · weight 400 · no overflow |
| `resolution` | available: the shared stack vs `monospace` — latin 249.601px/250.453px, vietnamese 144/144.492, cjk 115.2/97.5, hangul 48/48, emoji 19.963/19.963 |

Coverage of the installed `Maple Mono NF CN` face, checked with fontconfig
(`fc-list :charset=<codepoint>` after installing the three faces into `~/.fonts`):
`U+0041` A ✓, `U+0110` Đ ✓, `U+1EBF` ế ✓, `U+1EC7` ệ ✓ (Vietnamese), `U+6F22` 漢 ✓,
`U+3042` あ ✓ (CJK), `U+AC00` 가 ✗ (Hangul is the `KR` build), `U+1F600` 😀 ✗
(no emoji in the font).

## 8. Validation

On Debian or Ubuntu install Chromium or Chrome, `fontconfig`, `curl`, `unzip`,
`fonts-dejavu-core`, `fonts-liberation`, `fonts-noto-cjk` and `fonts-noto-color-emoji`.
Use `bash tools/install-typography-fonts.sh` to install the three verified v7.9
faces and license in the current user's font directory. CI records Chrome, OS
and package versions. Both typography and the fixture matrix require the faces.

Each environment gets a fresh Chromium profile. `fc-list` checks the installed
faces and then confirms that Fontconfig excludes every Maple family in the second
process. `fc-match` is logged for diagnosis. With the switch on, separate Latin,
Vietnamese and CJK nodes must use the intended local face and cover all sample
characters. The fallback run requires mono fallback faces. Bold and italic
probes require the actual variants. Each profile also loads the page with only
its own CSS. With the switch off, computed families and typography properties
must match that page. The rendered PostScript names and glyph counts must also
match for each font sample, with character coverage checked in all three states.
Chromium may choose Maple for native CJK fallback only in the installed profile.
Ordinary CI checks the reference host record, row schema and SHA-256 of the
reviewed table. Use `--reference` on the matching host for exact live comparison.
Review changes to reference evidence explicitly. Neither command rewrites it.
Run `npm run test:typography` to exercise native Maple fallback and seven failure
paths in a temporary copy.

* `npm run verify:typography` — declaration diff (only `font-family` may differ
  when the switch flips, in the fixture and every shipped adapter), stack
  assertions (verified family order, fallbacks, ends in `monospace`, no
  `@font-face`/`url()` in the module or the compiled fixture), the four-state browser
  probe (surfaces, untouched surfaces, inherited weight/style, wrapping, overflow,
  resolution) and the documentation contract.
* Negative tests used while developing this phase (each produced the named
  failure, then reverted): dropping `!important` left the fixture's code element on
  the site's `"Site Mono"`; removing the CJK fallbacks left `Noto Sans Mono CJK SC`
  out of the stack; adding `font-size` to the engine failed the declaration diff;
  targeting `select` failed the "untouched" assertion; a `@font-face` in the module
  failed the no-runtime-font check.

## 9. Installation (user side)

The artifacts reference the family; install it once per machine.

```sh
# package managers (currently v7.9)
scoop bucket add nerd-fonts && scoop install Maple-Mono-NF      # Windows
brew install --cask font-maple-mono-nf                          # macOS, Linux
paru -S ttf-maplemono-nf-unhinted                               # Arch (archlinuxcn)
# nixpkgs: fonts.packages = [ pkgs.maple-mono.NF-unhinted ];

# any platform, full packages (icons + CJK)
#   https://github.com/subframe7536/maple-font/releases/latest → MapleMono-NF-CN.zip
#   unzip, then install the TTFs (Linux: ~/.fonts + fc-cache -f)
```

Which package to pick: `NF-CN` for icons **and** CJK (the recommended one),
`CN` for CJK only, `NF` for icons only, plain `Maple Mono` for code alone, `NL`
variants when programming ligatures are unwanted. Variables of up to ~20 MB per
static face for the CJK builds; the plain variable package is ~380 KB.

Web-font alternative (opt-in, not part of this collection): `Maple Mono` is on
[fontsource](https://fontsource.org/fonts/maple-mono), and the CN build on the
[Chinese Web Fonts Plan](https://chinese-font.netlify.app/zh-cn/fonts/maple-mono-cn/MapleMono-CN-Regular)
and [ZeoSeven](https://fonts.zeoseven.com/items/442/) — installing one of those
makes the first family in the stack resolve.

## 10. Limitations

* The `CN` build has no Hangul and the font has no emoji; both are served by the
  operating system's fallback (measured), so a machine without a Korean or emoji
  font shows the site's own fallback for those characters.
* A site with `font-family` on a text surface *and* `!important` of its own is not
  overridden — the engine's declaration is `!important` at `*`-level specificity
  for those tags, so a more specific `!important` site rule wins; that case is a
  documented exception per site, like the square engine's.
* `line-height: normal` keeps following the font's metrics: with Maple Mono
  installed the line box is taller than with the fallback, which is expected, not
  a defect. The gate asserts that any *declared* line-height is preserved.
* CDP identifies the faces used for the chosen samples. Glyph counts and
  Fontconfig character coverage cannot establish the visual quality of a glyph.
  The gate assumes the Linux fallback packages listed above.
* The browser probe is Chromium; the stack's Firefox-only entries
  (`SFMono-Regular`, `-moz` behaviour) are covered by the static assertions only.
