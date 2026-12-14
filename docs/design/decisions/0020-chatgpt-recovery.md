# 0020 — chatgpt.com recovery: the live build's stable hooks (phase 10.1)

Status: accepted (phase 10.1). Adapter state: `experimental` — unchanged
(decision 0013). Supersedes the mechanism of [0014](0014-chatgpt.md) while keeping
its state and its evidence trail.

## Claim

The build chatgpt.com serves today does not speak baseline id 57's vocabulary any
more, and the reachable page is measurable, so the adapter is rewritten as a
**colour layer over the live build's stable hooks** instead of a transcription of
a vocabulary nothing declares: 12 of id 57's 251 declarations are carried verbatim,
213 are dropped with a reason each (21 `dropped` entries, 0 unaccounted for by
`npm run check`), and the result is **live-verified** on the logged-out home in
mocha and latte — the flavor's canvas and ink paint `html`/`body`, the 83–84
elements with a radius go to 0 (the count is the site's own and moved by one
between two runs of the same page), the page does not resize, and the theme follows
the site's own light/dark switch instead of fighting it. The authenticated app stays
unmeasured and the adapter therefore stays `experimental`: the reachable shell is
evidence for the selector *hooks*, not for the signed-in surfaces the same hooks
also match.

## Evidence

All of it is committed under `docs/evidence/chatgpt.com/`.

* **The baseline.** id 57, read from `stylus-2026-12-11-12-58.json`: one section,
  24,543 bytes, 251 unique declarations after its private palette copy is resolved,
  213 declared custom properties, 136 selector groups (159 parts) and 323
  `!important`.
* **The served build** (`live-architecture.json`, collected on the real origin
  with the desktop agent): two bundles,
  `unauth-mweb/assets/stylex-initial-modern-B9-4dxym.css` (124,292 B, 1,505
  rules, 12 `!important`) and `stylex-remaining-modern-1t2iIY78.css` (634,150 B,
  9,660 rules, 2 `!important`) — 758 KB of CSS text, 863 declared custom
  properties, 1,594 atomic StyleX classes. **0 of the baseline's 213 names** is
  declared by them; the 1,144 names of the legacy bundles the server's HTML
  references add none either. The vocabulary was replaced, not re-valued.
* **The paint map** (`live-paint-map.json`, the same two bundles parsed with
  postcss): 1,025 `(property, colour)` keys with the selectors that carry them;
  the atoms paint literal colours, and the class names are build hashes
  (`x1s85apg`, `xdfbh42`, …).
* **The selector inventory** (`live-probe.json`): 122 of the baseline's 136
  selector parts (159 occurrences across its selector groups) match **nothing** on
  the page (`matched = 0`). The 14 that do are
  element- and role-level hooks — `:root`, `html`, `body`, `main`, `button`,
  `input`, `textarea`, `select`, `::placeholder`,
  `:where(button, input, textarea, select, [role="menuitem"], [role="option"]):focus-visible`,
  `nav[aria-label*="Chat history" i]` — which is what the port targets.
* **The live gate** (`live-rendered.json`, `npm run verify:live-rendered`,
  2026-12-14, 1280×1000, mocha and latte, both switches on): 694 elements, 170
  visible; canvas `rgb(30, 30, 46)` (mocha) / `rgb(239, 241, 245)` (latte) and ink
  `rgb(205, 214, 244)` / `rgb(76, 79, 105)` on `html` **and** `body`; the radiused
  elements go **83 → 0** in the second run and **84 → 0** in the first (the report
  keeps both runs: the count is the site's own and moves by one between loads);
  height **1000 → 1000** px; the textarea carries the
  Maple stack and the button and textarea are square in both flavors. Two
  screenshots: `live-rendered-home-{mocha,latte}-mauve-sw1.png`.
  The token-takeover assertion is **0/0** for this adapter and is vacuous here:
  the port declares no hex-valued custom property the page also defines (its only
  custom properties are the two `--lightningcss-*` roles and five radius tokens),
  so the paint and geometry assertions above are what the run proves.
* **Fidelity accounting** (`npm run check --only chatgpt.com`): of the 251 unique
  declarations, 12 appear verbatim in the compiled artifact, 26 are the style's
  `--ctp-*` palette copies the check exempts by design, 213 are covered by the 21
  `dropped` entries and **0 is unaccounted for**; the port's own 31 unique
  declarations are the carried 12, the 18 covered by its 9 `added` entries and the
  collection's `font-family`/`color-scheme` lines. The artifact is 3,881 bytes
  with 53 `!important`, against the baseline's 24,543 bytes with 323.
* **Cloudflare.** Without `--user-agent` the gate is served the interstitial
  ("Just a moment…", 24 elements) instead of the page — twice in a row here. With
  the desktop agent (`Chrome/131.0.0.0`) it passes both variants, twice. Records
  the caveat that the measurement needs the desktop agent, not that the site is
  unreachable.

## Mechanism

* **The theme switch, not a token block.** `--lightningcss-light` /
  `--lightningcss-dark` (lightningcss's `light-dark()` polyfill) are flipped on
  `:root` **and** `body` to the flavor's mode: the site then paints everything the
  adapter does not repaint in its own matching-mode colour instead of ink on ink,
  which is what makes a hand-written colour layer safe without knowing the atoms.
* **Stable hooks only.** Canvas (`:root`, `html`, `body`, `#web-mobile-root`),
  sidebar (`#ds-sidebar`), raised surfaces (`form`, `dialog`, `[role="dialog"]`,
  `[popover]`, `[role="menu"]`, `[role="listbox"]`, `[role="tooltip"]`), row
  surfaces (`[role="menuitem"]:hover`, `[role="option"]:hover`,
  `[data-highlighted]`, `[role="tab"]:hover`), controls (`input`, `textarea`,
  `select`, `[contenteditable]`), `::placeholder`, `:focus-visible`, `::selection`,
  scrollbars, `a`/`a:visited`, a fence and inline code, `hr`/`table`/`th`/`td`,
  `[role="status"]`, `[role="alert"]`.
* **Engines own the rest.** `#lib.scheme()` sets `color-scheme`,
  `#lib.square-tokens()` zeroes the build's five own radius tokens,
  `#lib.square() + #lib.square-hard()` reset the atoms' radii (the `!important`
  ones included: the fixture asserts the escalated route), `#lib.typography()`
  covers the code surfaces.
* **What is dropped, and why** (21 entries, each with its measurement):
  the `--app-color-*`, `--color-*`, `--ctp-*`, `--app-shell-*` and
  `--(bg|text|normal|border)-*` token families (no served stylesheet declares one
  of their names); the shadcn/Tailwind families (`--composer-*`, `--radius*`,
  `--oai-*`, `--theme-*`, `--tw-*`); the ADD-ON PATCH `display`/`filter`/
  `visibility` rules; the circular-avatar exception (identity imagery is squared
  like the rest of the interface — R-09); the class-based widget vocabulary
  (`.PortalBoundary-*`, `.PortalSurface-*`, `.Renderer-*`, `.choice-*`,
  `.learnMore-*`, `._…` hashes, `[class*="ComposerLayout…"]`,
  `[class*="inputSurface-"]`, `[data-sonner-toast]`, the `.subtitle-*` hooks), all
  measured dead; the old ids (`#root`, `#__next`, `#app-shell`, `#stage-*`,
  `#history`, `#prompt-textarea`, `#composer-*`) and `[data-testid="…"]` hooks the
  live page does not carry; and the plain spellings of two declarations the port
  states with the `!important` its rules need (the inline-code chip) plus the fence
  roles the port states as `@canvas-deep`/`@line` instead of id 57's
  mantle/surface0 pair.

## Alternatives considered

* **Keep the 24 KB token block and add the live rules.** Rejected: 0 of those 213
  names is declared by any served stylesheet, so the block can only outrank the
  app's own atoms (323 `!important`s) while painting nothing; `npm run check`
  would keep reporting it as "carried" while the page shows no effect.
* **Target the atomic classes (`x…`) instead of the hooks.** Rejected: the names
  are content-hashed per deploy (`x1s85apg`), so every rule would be a
  per-release guess. `AGENTS.md` forbids inventing selectors that were not
  measured.
* **Keep id 57's per-widget rules "for the authenticated app".** Rejected: those
  selectors measured dead on the reachable page, so keeping them would add
  hundreds of `!important` declarations that can only fight the live build; their
  *intent* (a link colour in answers, a code chip, a highlighted row) is carried on
  the element/role hook instead, or dropped with its measurement.
* **Promote to `partial` and ship in `dist/`.** Rejected for now: `partial` means
  the theme is live-measured, and while the shell is, the selector set is broad
  (`form`, `dialog`, `pre`, `a`) and its effect on the signed-in app is
  unmeasured. Promotion is the natural follow-up once account-held evidence exists
  (R-11, `docs/maintenance/dom-evidence.md`); the compatibility state carries that
  follow-up.
* **Drop the adapter.** Rejected: it is the export's only implementation of this
  theme, and the migration rule is not to remove a style because live verification
  was unavailable — here it became available, which is why the port was rewritten
  instead.

## Verification

* `npm run check --only chatgpt.com` — green; the accounting above, 0 declarations
  unaccounted for, every `dropped`/`added` entry carrying a reason.
* `npm run test:adapter -- chatgpt.com` — green: the static contract (no palette
  hex in `style.less`/`expect.json`, no `font-family` in the adapter) and **70**
  fixture checks (35 per flavor) over the hooks the port paints: canvas, sidebar,
  the composer form, a dialog, a menu, the controls, `caret-color`, the square
  engine's three routes (the five radius tokens, the plain reset, the
  `:root:root` escalation that beats the fixture's own `!important` class rules),
  identity imagery, links, fence and inline code, `hr`/`td`, status and alert, and
  the typography switch on the code surfaces but not on body text.
* `npm run verify:live:rendered -- chatgpt.com https://chatgpt.com/ --flavor
  mocha,latte --label home --user-agent "Mozilla/5.0 (X11; Linux x86_64)
  AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"` — green;
  both variants, numbers above, report and screenshots committed.
* `npm run build && npm run check` — the whole collection: the adapter builds to
  `experimental/chatgpt.com.user.less` and is absent from `dist/` and from the
  release artifact's membership (decision 0013).

## Limitations

* **The authenticated app is unmeasured**: conversation history, message content,
  markdown/code/tables/math, streaming, artifacts, settings — named in
  `statusNote`. The port paints the *hooks* those surfaces use (`a`, `pre`,
  `:not(pre) > code`, `kbd`, `hr`, `table`, `[role="dialog"]`, `[role="menu"]`,
  `[role="status"]`, `[role="alert"]`), which the fixture asserts as a contract;
  whether the app renders them as this adapter assumes is not measured here.
* **The hover and focus states of the popovers were not measured**: the menus are
  closed while the gate looks at the page (`[role="menu"]` matched 0 elements), so
  `[role="menuitem"]:hover`/`[data-highlighted]` are carried from id 57's roles
  rather than read off a hovered element, and `:focus-visible` and `::selection`
  are stated as colours only.
* **The token-takeover assertion is vacuous (0/0)** for this adapter, for the
  reason in Evidence; the run's paint, radius and height assertions carry it.
* **Cloudflare intermittently serves the interstitial** instead of the page (the
  gate needs the desktop agent); a run that hits it fails loudly rather than
  measuring the challenge page.
* `themeMode: "fixed"`: the adapter follows the **user's** flavor choice and flips
  the site's own switch to match it, rather than following
  `prefers-color-scheme` — the same choice decisions 0016 and 0017 record.