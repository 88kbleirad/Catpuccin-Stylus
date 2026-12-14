# 0010 — senglish.net migrated (first adapter batch)

Status: accepted (phase 5, batch 1). Supersedes the `senglish.net` rows of
`docs/audit/compatibility-matrix.md` for the public pages it covers.

## Claim

senglish.net is the best-case adapter: a shadcn/ui + Tailwind site whose entire
palette is 30 CSS custom properties in HSL-triplet form, plus a small set of
Tailwind utility classes the tokens do not reach. Overriding the tokens and those
utilities, with the shared palette, square and typography engines, converts the
site to Catppuccin in every flavor, and the result was verified against the real
DOM — not just against the baseline export.

## Evidence

* Baseline: ids **83** ("senglish.net", disabled) and **85** ("Senglish – edit 2",
  enabled); the port declares `baseline.ids = [83, 85]`, winner 85. `npm run check`
  reports every declaration of both accounted for: 0 losses, 4 documented additions
  (the square engine's logical corner longhands).
* Live page (fetched 2026-12-11): `https://senglish.net/` HTTP 200, 258 KB of
  server-rendered HTML, `<html lang="vi">`, body classes
  `font-sans bg-background dark:bg-gray-900`, two stylesheet bundles
  `/_next/static/css/8336a9fdc7ebcd3b.css` (201,674 B) and
  `/_next/static/css/7232359708e7cb5f.css` (5,071 B).
* Native tokens, from the bundled CSS: `--background`, `--foreground`, `--card`,
  `--popover`, `--primary`, `--secondary`, `--muted`, `--accent`, `--destructive`,
  `--warning`, `--success`, `--info`, `--border`, `--input`, `--ring`,
  `--chart-1…5` and `--radius`, all in `H S% L%` form (e.g.
  `--background: 0 0% 100%`), consumed as `hsl(var(--x))`. The baseline's 30
  hand-rounded triplets convert back to exactly the palette hexes it names in its
  comments (verified: `240 21.1% 14.9%` → `#1e1e2e`, `217 91.9% 75.9%` →
  `#89b4fa`, …), which is why the port can compute them from the palette instead of
  copying them.
* Radius: one token `--radius: 0.5rem`, consumed by `.rounded-lg`
  (`var(--radius)`) and `.rounded-md` (`calc(var(--radius) - 2px)`); literals live
  in `.rounded` (0.25rem), `.rounded-2xl` (1rem), `.rounded-full` (9999px).
  The port zeroes the token and runs the escalated square reset, which is what the
  baselines did (`:root:root` plus `[class*="rounded"]`).
* Typography: the site ships `--font-quicksand` through a Next.js variable class,
  locale stacks (`--font-locale: var(--font-noto-sans-{sc,jp,kr,devanagari})`,
  `--font-vazirmatn`) and a UI stack `Noto Sans, Segoe UI, …`; the baselines set no
  font at all. The port adds `#lib.typography()` (code and form values only).
* Live verification, `node tools/verify-live.mjs senglish.net https://senglish.net/
  --flavor mocha,latte` on the real DOM + the site's own bundles:
  * `--background` computed as `240 21.1% 14.9%` (mocha) and `220 23.1% 94.9%`
    (latte), matching `@base` of the flavor; `body` paints `rgb(30, 30, 46)` /
    `rgb(239, 241, 245)` respectively;
  * `--radius` computes `0px`; elements with a non-zero computed radius:
    **99 → 0**;
  * form controls resolve to the shared stack (`Maple Mono NF CN, …`);
  * page height unchanged (`13637 → 13637`), no element collapses;
  * screenshots: `docs/evidence/senglish.net/senglish.net-before.png`,
    `…-after-mocha.png`, `…-after-latte.png`; measurements in
    `docs/evidence/senglish.net/live-report.json`.
* The same live run exposed a real pipeline bug: the first generated adapter
  still carried the baseline's own token block, so the compiled latte artifact
  contained both the latte and the mocha triplets and a browser would have painted
  latte as mocha. The port now compiles to exactly one `--background` declaration
  per flavor (checked in the decision's verification below).

## Mechanism

```
src/sites/senglish.net/meta.json    match: domain("senglish.net"), domain("www.senglish.net")
                                    baseline.ids [83, 85], winner 85
src/sites/senglish.net/style.less   #lib.scheme(); #lib.semantics();
                                    token rule: #lib.hsl-triplet(<token>; @<step>) × 30
                                    + --radius: 0px  (the site's own radius token)
                                    + the baselines' utility rules (white/black/
                                      gradient/svg/recharts/focus/scrollbar/selection)
                                    #lib.square-tokens(0px; radius); #lib.square-hard();
                                    #lib.typography();
src/lib/semantics.less              #lib.hsl-triplet() — the shadcn token shape,
                                    shared with any future HSL-triplet site
```

Token mapping (baseline comments → shared role): background→`@base`,
foreground→`@text`, card/popover/muted→`@surface0`, secondary→`@mantle`,
accent/border/input→`@surface1`, accent color of the UI (`primary`, `info`)→
`@accent` with `@accentColor` default blue (the baseline's own value),
`primary-foreground`→`@crust`, muted-foreground→`@subtext0`,
destructive→`@red`, warning→`@yellow`, success→`@green`, ring→`@lavender`,
chart-1…5→`@blue`/`@mauve`/`@green`/`@peach`/`@teal` (the baseline's choices).

## Alternatives considered

| alternative | why not |
| --- | --- |
| Copy the baseline's hand-rounded triplets | Two sources of truth; a flavor or accent change would need 30 hand edits, and the palette engine exists to prevent that. The round-trip check above proves the computed values are the same colours. |
| Override Tailwind utilities instead of tokens | Hundreds of utilities, and chart/SVG utilities are not token-driven; the tokens cover the app. Utilities stay only where the baselines needed them. |
| Keep the baseline's `--cm-*` palette copy | The audit's duplication finding; the shared library replaces it. |
| Skip live verification (static only) | It caught the double-token bug described above; the phase's acceptance gate is about the real site. |
| Test only mocha | The live run exercises mocha and latte, which is also the light/dark scheme split. |

## Verification

* `npm run check` — 3 artifacts green; senglish.net accounts for ids 83 + 85 with
  0 losses and the 4 documented logical-corner additions; 4 flavors × 2 accents ×
  2 switch states compile.
* `npm run verify:architecture` — 7 adapters, scopes unique, config reaches all.
* `npm run verify:live senglish.net https://senglish.net/ --flavor mocha,latte` —
  the measurements above; `docs/evidence/senglish.net/` holds the screenshots and
  the JSON report (bundles, window, measurements).
* Artifact check: the compiled `dist/senglish.net.user.less` contains exactly one
  `--background` declaration, whose value is the flavor's base triplet, and no
  `--cm-*` copy (asserted while developing; guarded by the fidelity check and the
  live token assertion).

## Limitations and untested surfaces

* Only the public landing page was inspected. The authenticated area (account,
  courses, progress, chat) cannot be reached here; the audit already records that
  authenticated DOMs were never inspected for any site (R-11). No claim beyond the
  public pages is made.
* The site's own dark mode (`dark:bg-gray-900` on `<body>`, gray literals inside
  `dark:` utilities) is not neutralised: the port forces the flavor's scheme, so
  the token layer wins in the default theme, but a `dark:` literal utility that
  does not read a token keeps its gray (the same gap the baselines had).
* Charts: the baselines' recharts rules are carried, but no chart was rendered in
  the verification run (charts live behind data-dependent views).
* Locale pages (JP/KR/SC/Devanagari font stacks) were not opened; the port does not
  touch prose or the site's locale stacks, so they are expected to be unaffected.
* The live tool snapshots the page HTML and injects the compiled CSS into the
  snapshot (a browser cannot be told to add a stylesheet to a remote tab from the
  command line); it is the real DOM and the real bundles, not a hand-written page,
  but it is not a logged-in session.
