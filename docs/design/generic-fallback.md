# Generic fallback theming (evaluated, experimental)

Status: **experimental, opt-in, not part of a release.** Nothing in `dist/`
contains it. Rationale and measurements below; the gate is
`npm run verify:generic`.

## Claim

A generic stylesheet can theme a domain that has no dedicated adapter — the
canvas, the ink, the links and the code surfaces — but it cannot do what an
adapter does: it does not know the site's own tokens, so it can only repaint what
the page inherits, and it must not touch geometry. It is therefore generated on
demand, per domain list, and **refused for any domain a dedicated adapter
covers**, which is what keeps it from interfering with the adapters.

## Evidence

`node build/generic.mjs lite.cnn.com example.com` then
`npm run verify:generic` (2026-12-11, Chromium 154, `docs/evidence/generic/`):

| domain | flavor | canvas | page height | visible elements painting their own background |
| --- | --- | --- | --- | --- |
| `lite.cnn.com` | mocha | transparent → `rgb(30, 30, 46)` | 3084 → 3084 px | 5 of 246 |
| `lite.cnn.com` | latte | transparent → `rgb(239, 241, 245)` | 3084 → 3084 px | 5 of 246 |
| `example.com` | mocha | transparent → `rgb(30, 30, 46)` | 871 → 871 px | 0 of 12 |
| `example.com` | latte | transparent → `rgb(239, 241, 245)` | 871 → 871 px | 0 of 12 |

The last column is the honest limit: on a flat, server-rendered page almost every
background follows the fallback (241 of 246), because those elements have no
background of their own; a page whose containers paint their own colours, or that
renders client-side, keeps more. The gate also asserts the ink colour changes, no
element collapses, and the height moves by less than 10 % (measured: 0 %).

Interference, asserted by the same gate: the ten domains of the five shipped
adapters — and any subdomain or parent domain of them — are refused before a file
is written:

```console
$ node build/generic.mjs tiktok.com
generic fallback refused: tiktok.com is covered by the tiktok.com adapter (tiktok.com);
a dedicated adapter wins over the generic fallback, so remove it from the request
```

Statically the gate also proves the generated artifact is the flavour and the
accent only (no `squareUI` switch), carries one `@-moz-document` per requested
domain, sets **no** layout property and **no** radius declaration, and leaves
`dist/` alone (the output lives in `experimental/`, which is gitignored).

## Mechanism

```
build/generic.mjs        <domain…> → experimental/generic.user.css (+ .meta.json)
tools/verify-generic.mjs guard + static contract + live before/after measurement
```

* the body is deliberately three roles: `html, body { background-color: @canvas;
  color: @ink }`, `a:link, a:visited { color: @accent-ink }`, `::selection` as
  `fade(@accent, 35%)`, plus the shared `#lib.typography()`;
* **no** `#lib.square()` and no `#lib.square-tokens()`: squaring an interface
  nobody has inspected is the fastest way to break one, and the collection's
  square policy is documented per site (`docs/design/square-ui.md` §5);
* **no** layout property, no `filter`, no `background-image`, so the fallback
  cannot reflow a page or hide content;
* the guard reads every `src/sites/*/meta.json` `match` and refuses a requested
  domain that equals, contains or is contained by one of those domains. It runs at
  generation time — the only place where interference can be prevented, because a
  stylesheet cannot detect at runtime whether another style is installed.

## Alternatives considered

| alternative | why not |
| --- | --- |
| Ship the fallback in `dist/catppuccin.user.css` under `url-prefix("http")` | It would apply to the five adapter domains too, and any user who installed the unified artifact would get both. Refusing at generation time is the only enforce-able form. |
| A marker custom property that adapters set, and `@supports (--catppuccin-dedicated: 1)` in the fallback | The two styles are installed independently by the user, and a document-scoped `@supports` cannot tell which style set a property; it also cannot help when only the fallback is installed. |
| Square the interface as well | Measured exceptions and specificity wars (`docs/design/square-ui.md`) are per site; a generic reset on an unknown site is unverifiable. |
| `filter: invert(1) hue-rotate(180deg)` | Breaks images, icons and videos — the mission forbids it. |
| `light-dark()` / `color-scheme` only | Themes form controls and scrollbars, not the page's own colours; measured as insufficient on `lite.cnn.com`. |
| A per-site deep port for every requested domain instead | That is the adapter workflow (`docs/design/adding-a-website.md`), and it is what a user asking for a site should get: the fallback is a stopgap, not a path. |

## Limitations

* Three colour roles only. A site that paints its containers keeps them (measured:
  5 of 246 visible elements on `lite.cnn.com`, 0 of 12 on `example.com`); a
  JavaScript-rendered site was not measured at all.
* No radius, no layout, no `!important` on anything but colours — so a site rule
  with `!important` beats it.
* The gate measures the logged-out public pages of the domains it is given; it is
  a smoke test, not the per-site gate an adapter gets.
* The state of a generic-covered website is `unsupported`
  (`docs/maintenance/compatibility.md`): the fallback does not make it supported.
* When an adapter appears for a fallback domain, the guard starts refusing it, and
  the user should uninstall the fallback style and install the adapter — the two
  styles would otherwise both declare colours for the same page.

## Follow-ups

1. Measure a client-side-rendered domain to quantify how much of a SPA a
   three-colour fallback reaches.
2. Decide whether the fallback warrants an `accentSurface` role for cards, or
   whether that is already the point where a dedicated adapter is required.
3. If it is ever shipped, it needs its own artifact identity, a `CHANGELOG` entry
   and an entry in the release checklist; today it is deliberately outside
   `dist/` and outside `release:check`.
