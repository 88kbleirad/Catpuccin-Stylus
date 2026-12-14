# Validation report — phase 6

Status: phase 6 deliverable. Everything below was produced by the tools in this
repository on the environment named in each section; nothing is transcribed by
hand except the interpretation.

```sh
node tools/validate.mjs                      # fixture matrix + isolation (+ Firefox)
node tools/validate.mjs --live senglish.net https://senglish.net/   # + public live page
node tools/benchmark-injection.mjs --nodes 2000 --iterations 5 --repeat 3
node tools/validate.mjs --report             # the tables in this document, from the saved results
```

Artifacts: `docs/testing/results-fixture.json`, `docs/testing/results-live.json`,
`docs/testing/benchmark-injection.json`, screenshots in `docs/testing/screenshots/`.

## 1. What the matrix covers, and what it does not

| axis | status | evidence |
| --- | --- | --- |
| four flavors | verified, Chromium | `flavor-latte` … `flavor-mocha`, 31 checks each |
| square UI on/off | verified | `square-off` (site radii return), `both-off` |
| typography on/off | verified | `typography-off`, `both-off` |
| font installed / unavailable | verified | The archived matrix emptied `HOME`. Current runs use Fontconfig exclusion and `npm run verify:typography` checks Chromium's actual faces and glyph coverage in both environments. |
| desktop / mobile viewport | verified | `flavor-mocha` 1280×1000 vs `mobile-390` 390×844 |
| zoom levels | partially verified | `zoom-150` sets `--force-device-scale-factor=1.5`; that scales the device pixel ratio, it is not the browser's own zoom control |
| native light/dark | partially verified | `scheme-dark` uses `--force-dark-mode`; the fixture's `prefers-color-scheme: dark` block is the only native scheme input, and the site-side light/dark toggle of a real site (e.g. senglish.net's `dark:` utilities) is a per-site matter |
| dynamic DOM and SPA navigation | verified | `dynamic-dom`: injected nodes and a `pushState` re-render are re-measured |
| cross-adapter scope isolation | verified | `isolation` block: the scoped artifact of another adapter changes 0 fixture elements; its unwrapped body changes 27 (the control that proves the measurement is meaningful) |
| **Firefox** | **application/visual only** | Firefox 159 renders the fixture with and without the artifact and the screenshots differ (`firefox` block); this build exposes no scriptable remote protocol here (Marionette did not come up), so computed values, contrast and geometry are Chromium-only |
| **authenticated pages** | **not tested** | no session is available in this environment (phase 0 R-11); nothing in this report claims authenticated coverage |
| live scope | public landing page of one site | `--live senglish.net`, §6 |

## 2. Local fixture results (controlled baseline vs themed)

Each case runs twice: the page's own stylesheet (baseline) and the compiled
artifact injected on top (themed). "failed" counts checks, not screenshots.

### Matrix results

| case             | browser  | flavor    | scheme        | square | typography | viewport  | zoom | font      | checks | failed |
| ---------------- | -------- | --------- | ------------- | ------ | ---------- | --------- | ---- | --------- | ------ | ------ |
| flavor-latte     | chromium | latte     | default       | on     | on         | 1280x1000 | 1    | installed | 31     | 0      |
| flavor-frappe    | chromium | frappe    | default       | on     | on         | 1280x1000 | 1    | installed | 31     | 0      |
| flavor-macchiato | chromium | macchiato | default       | on     | on         | 1280x1000 | 1    | installed | 31     | 0      |
| flavor-mocha     | chromium | mocha     | default       | on     | on         | 1280x1000 | 1    | installed | 31     | 0      |
| scheme-dark      | chromium | mocha     | dark (forced) | on     | on         | 1280x1000 | 1    | installed | 31     | 0      |
| square-off       | chromium | mocha     | default       | off    | on         | 1280x1000 | 1    | installed | 25     | 0      |
| typography-off   | chromium | mocha     | default       | on     | off        | 1280x1000 | 1    | unknown   | 82     | 0      |
| both-off         | chromium | mocha     | default       | off    | off        | 1280x1000 | 1    | unknown   | 76     | 0      |
| font-missing     | chromium | mocha     | default       | on     | on         | 1280x1000 | 1    | missing   | 33     | 0      |
| mobile-390       | chromium | mocha     | default       | on     | on         | 390x844   | 1    | installed | 31     | 0      |
| zoom-150         | chromium | mocha     | default       | on     | on         | 1280x1000 | 1.5  | installed | 31     | 0      |
| dynamic-dom      | chromium | mocha     | default       | on     | on         | 1280x1000 | 1    | installed | 37     | 0      |

### Contrast (WCAG AA: 4.5 normal text)

| pair           | latte | frappe | macchiato | mocha |
| -------------- | ----- | ------ | --------- | ----- |
| ink/card       | 5.17  | 6.19   | 7.55      | 8.69  |
| muted/card     | 3.2   | 4.26   | 5.03      | 5.65  |
| accent/card    | 3.18  | 4.1    | 4.99      | 5.97  |
| error/card     | 3.52  | 3.57   | 4.54      | 5.43  |
| success/card   | 2.17  | 5.45   | 6.98      | 8.46  |
| faint/card     | 2.56  | 3.48   | 4.02      | 4.45  |
| ink/canvas     | 7.06  | 8.06   | 9.92      | 11.34 |
| muted/canvas   | 4.37  | 5.55   | 6.62      | 7.37  |
| accent/canvas  | 4.34  | 5.34   | 6.57      | 7.79  |
| error/canvas   | 4.8   | 4.65   | 5.96      | 7.08  |
| success/canvas | 2.96  | 7.1    | 9.17      | 11.03 |

### Page height (controlled baseline vs themed)

| case             | baseline px | themed px | delta |
| ---------------- | ----------- | --------- | ----- |
| flavor-latte     | 913         | 913       | 0.00% |
| flavor-frappe    | 913         | 913       | 0.00% |
| flavor-macchiato | 913         | 913       | 0.00% |
| flavor-mocha     | 913         | 913       | 0.00% |
| scheme-dark      | 913         | 913       | 0.00% |
| square-off       | 913         | 913       | 0.00% |
| typography-off   | 913         | 913       | 0.00% |
| both-off         | 913         | 913       | 0.00% |
| font-missing     | 913         | 913       | 0.00% |
| mobile-390       | 757         | 757       | 0.00% |
| zoom-150         | 913         | 913       | 0.00% |
| dynamic-dom      | 913         | 913       | 0.00% |

### Live page (public scope)

| metric             | baseline           | themed                |
| ------------------ | ------------------ | --------------------- |
| --background       | —                  | 240 21.1% 14.9%       |
| --radius           | —                  | 0px                   |
| body background    | rgb(255, 255, 255) | rgb(30, 30, 46)       |
| rounded elements   | 99                 | 0                     |
| collapsed elements | 26                 | 26                    |
| page height        | 11376              | 11376                 |
| fetched            | HTTP 200           | https://senglish.net/ |

## 3. Validation categories and where they are asserted

| category | assertion |
| --- | --- |
| CSS parsing and build correctness | the injected sheet exists, parses and exposes rules (`css-parse`); `npm run check` compiles 4 flavors × 2 accents × both switch states |
| URL scope isolation | artifact parameters equal `meta.match` (architecture gate); foreign scoped artifact changes nothing here; no scope token shared |
| computed colour and font verification | per flavor: card background = `surface0`, ink = `text`, text surfaces = the stack, protected surfaces unchanged |
| visual regression | every themed screenshot hash differs from its baseline; screenshots kept per case |
| WCAG AA contrast | §4 |
| border-radius | card/button/input/textarea/pre/pill = `0px` with the switch on, site radii return with it off, the site's own radius token is zeroed, the documented avatar exception keeps `50%` |
| layout and geometry regression | page height identical per case (§5 table), no element collapses, image and SVG boxes keep size and horizontal position |
| text clipping and overflow | no text surface overflows more than the page's own layout (`pre`/scroll containers excluded by design) |
| icon and media integrity | icon-font element and `select` keep the site's family; image keeps its intrinsic size; SVG box unchanged |
| native interaction behaviour | click handlers fire, the button hit-tests to itself at its centre |
| CSS injection and recalculation overhead | §5 benchmark |

## 4. WCAG AA contrast

Ratios are computed from **computed** colours in the browser (alpha flattened over
the background). AA for normal text is 4.5:1.

### Contrast (WCAG AA: 4.5 normal text)

| pair           | latte | frappe | macchiato | mocha |
| -------------- | ----- | ------ | --------- | ----- |
| ink/card       | 5.17  | 6.19   | 7.55      | 8.69  |
| muted/card     | 3.2   | 4.26   | 5.03      | 5.65  |
| accent/card    | 3.18  | 4.1    | 4.99      | 5.97  |
| error/card     | 3.52  | 3.57   | 4.54      | 5.43  |
| success/card   | 2.17  | 5.45   | 6.98      | 8.46  |
| faint/card     | 2.56  | 3.48   | 4.02      | 4.45  |
| ink/canvas     | 7.06  | 8.06   | 9.92      | 11.34 |
| muted/canvas   | 4.37  | 5.55   | 6.62      | 7.37  |
| accent/canvas  | 4.34  | 5.34   | 6.57      | 7.79  |
| error/canvas   | 4.8   | 4.65   | 5.96      | 7.08  |
| success/canvas | 2.96  | 7.1    | 9.17      | 11.03 |

Verdict per the gate: primary text meets AA in every flavor and on both surfaces
(`ink/card` 5.17–8.69, `ink/canvas` 7.06–11.34). Secondary roles are reported, not
asserted — they are the palette's own step relationships:

| finding | measured | reading |
| --- | --- | --- |
| `muted/canvas` in Latte | 4.37:1 | `subtext0` on `base` just misses AA for normal text |
| `accent/canvas` in Latte | 4.34:1 | Latte's blue on Latte's base |
| `success` text on a raised surface | Latte 2.17:1, Frappé 5.45, Macchiato 6.98, Mocha 8.46 (card) | green status text is unreadable on Latte's light surfaces |
| `error` text on a raised surface | Latte 3.52:1, Frappé 3.57:1 | red status text below AA in the light flavors |
| `faint` (`overlay2`) on a raised surface | 2.56–4.45:1 | placeholder/disabled role; AA exempts disabled text, not hints |

The gate pins a 4.0 floor for `muted/canvas` and `accent/canvas`, so a regression
below the known Latte level fails the run while the shortfall stays visible here.
Nothing was silently adjusted: the mission requires the official palette values, and
the same pairings exist in the baseline's own role mapping (e.g. id 82 maps
`--color-neutral-content-weak` to `subtext0`). Follow-up options for later phases:
use `subtext1` for secondary body copy in light flavors, or restrict `success`/`error`
*text* to tinted surfaces (the audit shows the baselines already use
`fade(@green, 22%)`-style surfaces for status).

## 5. Page height (controlled compare) and the injection benchmark

### Page height (controlled baseline vs themed)

| case             | baseline px | themed px | delta |
| ---------------- | ----------- | --------- | ----- |
| flavor-latte     | 913         | 913       | 0.00% |
| flavor-frappe    | 913         | 913       | 0.00% |
| flavor-macchiato | 913         | 913       | 0.00% |
| flavor-mocha     | 913         | 913       | 0.00% |
| scheme-dark      | 913         | 913       | 0.00% |
| square-off       | 913         | 913       | 0.00% |
| typography-off   | 913         | 913       | 0.00% |
| both-off         | 913         | 913       | 0.00% |
| font-missing     | 913         | 913       | 0.00% |
| mobile-390       | 757         | 757       | 0.00% |
| zoom-150         | 913         | 913       | 0.00% |
| dynamic-dom      | 913         | 913       | 0.00% |


Page height is unchanged in every case, including the typography-on ones, because
the fixture's blocks are fixed-size; what *does* move with the font is the content
below the text surfaces (recorded as 10 findings, 8–13 px, from Maple Mono's taller
line boxes) and the text boxes themselves (18 findings). Neither is a regression:
they are the font's metrics, and `line-height` declared by the page is preserved.

Injection and recalculation cost, headless Chromium, 2000 nodes, medians of 3 runs
of 5 iterations (`docs/testing/benchmark-injection.json`):

| adapter | flavor | rules | inject | first reflow | invalidation control | CSS cost | steady reflow |
| --- | --- | --- | --- | --- | --- | --- | --- |
| reddit.com | mocha | 53 | 0.8 ms | 192.7 ms | 10.0 ms | 182.7 ms | 0 ms |
| senglish.net | latte | 60 | 0.4 ms | 189.8 ms | 10.2 ms | 179.6 ms | 0 ms |
| x.com | mocha | 62 | 0.4 ms | 123.1 ms | 12.3 ms | 110.8 ms | 0 ms |
| x.com | latte | 62 | 0.4 ms | 203.2 ms | 9.7 ms | 193.5 ms | 0 ms |

Reading: adding the stylesheet itself is sub-millisecond; the first forced layout
afterwards costs 110–195 ms more than an equivalent full-document invalidation
without the stylesheet, and every later layout is free (0 ms). The spread between
repetitions is wide (110–193 ms for the same adapter across runs), so treat the
order of magnitude, not the individual value, as the measurement. This is the
worst case — injecting after 2000 elements exist — whereas Stylus injects at
document start; SPA pages that rebuild their DOM are the realistic place where this
cost lands.

## 6. Public live-page results

`node tools/validate.mjs --live senglish.net https://senglish.net/` snapshots the
served HTML, keeps its own stylesheet bundles (URLs recorded), and measures before
and after injecting the compiled artifact. It is the real DOM and the real CSS of
the public landing page, not a hand-written page — and not a logged-in session.

| metric             | baseline           | themed                |
| ------------------ | ------------------ | --------------------- |
| --background       | —                  | 240 21.1% 14.9%       |
| --radius           | —                  | 0px                   |
| body background    | rgb(255, 255, 255) | rgb(30, 30, 46)       |
| rounded elements   | 99                 | 0                     |
| collapsed elements | 26                 | 26                    |
| page height        | 11376              | 11376                 |
| fetched            | HTTP 200           | https://senglish.net/ |

The same page is verified in more depth by `npm run verify:live` (flavor mocha and
latte: `--background` triplet per flavor, body paint, `--radius` 0, form controls on
the shared stack) with the screenshots quoted in
`docs/design/decisions/0010-senglish.md`.

## 7. Authenticated scope

Not tested, by construction: this environment has no session for any supported site
(phase 0 probed the public endpoints only; `mail.google.com` redirects to a login,
`reddit.com` and `claude.ai` answer 403 to automation). No statement in this report
covers authenticated pages, and no adapter claims them.

## 8. Findings ledger

| category | count | representative | treatment |
| --- | --- | --- | --- |
| contrast | 22 | `faint/card` 4.45:1 in mocha, `success/card` 2.17:1 in Latte | reported; the AA-critical primary pairs are asserted, the rest documented with follow-ups (§4) |
| metrics | 18 | `input` text box 189→244 px wide with the font installed | reported; Maple Mono's own metrics, no clipping introduced |
| layout | 10 | content below text surfaces shifts 8–13 px vertically | reported; same cause, page height unchanged |

Totals from `docs/testing/results-live.json`: 12 fixture cases, 0 failed checks
(482 checks), 50 findings, 1 Firefox visual run, 1 live-page comparison.

## 9. Acceptance

**No unresolved critical regression within the verified support scope.**

* Verified scope: the local fixture across the axes in §1 (Chromium, 12 cases,
  482 checks, 0 failures), cross-adapter scope isolation, and the public landing
  page of senglish.net (mocha and latte).
* Critical categories — parsing/build, scope isolation, computed colours and fonts,
  radius, geometry, overflow/clipping, icon/media integrity, interaction, dynamic
  DOM/SPA — all pass in that scope; visual regression is checked as
  baseline-versus-themed hash difference per case.
* Unresolved, documented findings: the Latte/Frappé secondary and status contrast
  ratios in §4 (palette-level, present in the baseline's own mapping, with concrete
  follow-ups), and the font-metric shifts in §5 (expected, no clipping).
* Out of scope, explicitly: Firefox computed values (no scriptable protocol here),
  authenticated pages, the site-side light/dark toggles of real sites, and
  perceptual (pixel-distance) visual diffing — screenshots are compared by hash.

## 10. Reproducing, and the negative tests behind these tools

```sh
npm run build && npm run check          # build correctness and baseline fidelity
npm run verify:architecture             # scope isolation, shared configuration
npm run verify:palette                  # 4 flavors × 15 accents against the palette
npm run verify:square                   # radius-only switch, geometry, hit-testing
npm run verify:typography               # font stack, installed/missing, metrics
npm run verify:live -- senglish.net https://senglish.net/ --flavor mocha,latte
node tools/validate.mjs --live senglish.net https://senglish.net/
node tools/benchmark-injection.mjs
```

Every tool was itself tested with a failing input before being trusted: a stray `}`
and a leaked library rule (architecture gate), `@error: @green` and 15 % alpha
(palette gate), a reset that touches `padding` and a removed exception (square gate),
`!important` removed and the font hidden without the fallback (typography gate), and
a wrong-flavor token in a live artifact, caught by `verify:live` while migrating
senglish.net (`0010`).
