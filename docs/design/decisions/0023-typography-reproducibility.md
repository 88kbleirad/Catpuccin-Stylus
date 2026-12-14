# 0023 — Reproducible Chromium typography checks

Status: proposed. Updates the measurement method in [0009](0009-typography.md).

## Claim

Test actual glyph selection on every runner. Compare exact measurements on the
recorded reference host. Keep fonts out of the distributed styles.

## Evidence

[CI run 49257966088](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/49257966088/job/151544370863)
reported equal Latin and CJK widths (250.453 and 57.797 px) and a documentation
mismatch at `76ff20f`. The job did not log an inventory or rendered faces.
The same three failures occurred on Debian 13 with `FONTCONFIG_FILE` restricted
to the DejaVu and Liberation directories (243 and 60 px). The
[FontFaceSet check](https://developer.mozilla.org/en-US/docs/Web/API/FontFaceSet/check)
returned true even though `fc-list` had no Maple face. `fc-match` returned
DejaVu Sans for the unavailable family.

With the regular system fallbacks and Maple excluded, Chromium 154 reported
Liberation Mono for Latin (26 glyphs) and Vietnamese (15), Noto Sans Mono CJK SC
for CJK (6) and Hangul (3), and Noto Color Emoji for emoji (1). With Maple
available, the first three used MapleMono-NF-CN-Regular instead. With only
DejaVu and Liberation, Chromium still counted six CJK glyphs on Liberation Mono,
whose charset lacks the characters. This is why the check requires coverage.

## Mechanism

The shared action installs Chrome, Linux fallback packages, zbar and the three
static faces used in the fixture. It logs browser, OS and package versions.
The [official v7.9 asset](https://github.com/subframe7536/maple-font/releases/download/v7.9/MapleMono-NF-CN.zip)
has SHA-256 `af913b6322905348b3f50e4397fedc35b3a880db5effcce7969003051dcd3e94`
from the [release API](https://api.github.com/repos/subframe7536/maple-font/releases/tags/v7.9).
The installer checks the archive before extraction, checks `fc-scan` family,
style and PostScript names, and retains `LICENSE.txt` (SIL OFL 1.1).

Require Regular, Bold and Italic in the installed inventory. Filter all five
Maple families through a process-specific Fontconfig configuration in the second
browser. Both profiles exercise the compiled fixture with both switch states.
[CSS.getPlatformFontsForNode](https://chromedevtools.github.io/devtools-protocol/tot/CSS/#method-getPlatformFontsForNode)
provides the local face and glyph counts. `fc-list :charset=` checks coverage.
In [PR run 49274618650](https://github.com/88kbleirad/Catpuccin-Stylus/actions/runs/49274618650),
Chromium rendered six CJK glyphs with Maple while the switch was off. A generic
family can resolve to Maple. Compare the disabled page with a site-only page in
each profile, including computed typography, PostScript names and glyph counts.
The isolated profile must reject Maple in every state.
For native and disabled pages, a face can cover the original sample or its
canonical decomposition. DejaVu Sans Mono lacks precomposed `ế` (U+1EBF) on
the reference host but covers the decomposed sample. Both pages rendered 16
Vietnamese glyphs. The enabled stack must still cover the original code points.
The [reference table](../typography.md#7-measurements) keeps its original
measurements. Ordinary checks validate the row contract, evidence digest and
reference host record. Exact comparison also requires matching OS, Chromium and
font inventory. Reviewing new evidence requires an explicit table and digest change.

## Alternatives considered

A clean HOME still exposes system fonts. `fc-match` can return a substitute.
Canvas widths can coincide for different faces. A single frozen browser for all
jobs would lose coverage of current Chrome in the live and installation gates.

## Verification

Run `npm run verify:typography`, `npm run test:typography` and `npm run test:validate`.
Negative scenarios remove the required faces, force a different rendered face,
keep the switch on, force proportional fallback, override the disabled family,
change the disabled face or corrupt the reference in a temporary copy. A site
stack with Maple as CJK fallback must pass. Run `npm run verify:typography -- --reference`
on the recorded host.

## Limitations

The failed runner's actual fallback remains unknown. The matrix covers the Linux
font stack and chosen samples. Fontconfig settings, rasterization and viewport
changes can still affect reference geometry. The original measurements did not
include a complete environment manifest. The recorded inventory is for replay.
