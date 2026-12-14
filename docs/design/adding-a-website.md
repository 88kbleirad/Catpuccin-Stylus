# Adding a website adapter

One adapter, one directory, no shared file edits. Adding a website must not require
touching another adapter, the palette library, the build or the gates — and this
document is the workflow that keeps that true. The acceptance rule of the
collection is exactly this: **a new adapter can be added, tested and distributed
without modifying unrelated adapters or duplicating the shared palette system.**

```sh
npm run new-site -- example.com "Example Catppuccin" example.com www.example.com
```

That writes four files and nothing else:

```
src/sites/example.com/meta.json          identity, scope, defaults, switches, status
src/sites/example.com/style.less         the port itself
src/sites/example.com/tests/fixture.html the structures the port targets
src/sites/example.com/tests/expect.json  what the port must do to them
```

## 1. The metadata

| key | what it is |
| --- | --- |
| `name`, `namespace` | the style's identity in Stylus. `list(dist)` is generated from the slug; `namespace` must stay unique across the repository (`npm run check` fails on a duplicate `@name` + `@namespace`) |
| `description`, `homepageURL`, `supportURL`, `author`, `license` | the metadata block every artifact carries |
| `themeMode` | `fixed` (the site has one scheme) or `auto` (it has its own light/dark toggle, and then `lightFlavor` + `darkFlavor` are required). An `auto` adapter ships as its own artifact: the unified style has one flavor variable (`build/distribution.mjs` refuses to merge it) |
| `defaultFlavor` | always `mocha` (`build/check.mjs` enforces the collection default) |
| `defaultAccent` | one of the 15 accents; pick the value the site's own brand colour is closest to, or the one the baseline hardcoded |
| `match` | the `@-moz-document` scope, one `domain("…")` per host |
| `vars` | the adapter's own switches, if any (a layout preference, an overlay hider). They appear in the Configure dialog and are namespaced into the unified artifact automatically |
| `status`, `statusNote` | the compatibility state — start with `experimental`; see [compatibility.md](../maintenance/compatibility.md) |
| `baseline` | only for a port of a style in the migration export: `{ file, ids, winner, dropped, added }`. `npm run check` then proves no declaration was lost. A brand-new adapter has no `baseline` and is compared against nothing |

The version is not in `meta.json`: `package.json` is the single source of truth and
the build stamps it into every artifact (`docs/distribution.md` §2).

## 2. The port

* **Tokens, not values.** Write `@base`, `@canvas`, `@ink`, `@accent-ink`, … from
  `src/lib/semantics.less`, or a palette step from `src/lib/palette.less`. A hex of
  one of the 26 colours in `style.less` (or in `expect.json`) fails
  `npm run test:adapter` — that is the "no duplicated palette" rule, enforced.
* **Never set `font-family`.** `#lib.typography()` owns fonts; `test:adapter` fails
  on a `font-family` declaration.
* **Geometry through the engines.** `#lib.square()` (or `#lib.square-tokens()` +
  `#lib.square-hard()` when the site's own `!important` radius rules fight back) and
  `#lib.scheme()` for `color-scheme`. Do not write `border-radius` by hand: an
  unconditional reset makes the collection-wide `squareUI` switch inert (measured —
  `docs/design/decisions/0003-tiktok-scoping.md`).
* **Preserve layout.** Colours, borders, and the engines' properties only. If a
  layout change is genuinely needed, make it an opt-in switch off by default.
* **Prefer the site's own tokens.** If the site resolves its colours from custom
  properties, set those (and say so in a comment); selectors are the fallback.

## 3. The test

`src/sites/<slug>/tests/fixture.html` is a synthetic page: the classes, ids and
`data-*` attributes the port targets, reduced to what the selectors need. It is
*not* a copy of the live DOM and does not need to be — it is a contract the adapter
must keep. `expect.json` lists what must be true of it:

```json
{ "flavors": ["mocha", "latte"],
  "checks": [ { "selector": "body", "property": "background-color", "equals": "@canvas" },
              { "selector": "input", "property": "border-radius", "equals": "0px" },
              { "selector": "pre", "property": "font-family", "contains": "Maple Mono" } ] }
```

`equals` takes a literal (`0px`), a palette token (`@base`) or a role token
(`@canvas`, `@accent-surface`, …). Tokens are resolved by compiling the shared
library for the same flavor and accent, so the fixture never repeats a palette
value.

```sh
npm run test:adapter -- example.com          # this adapter only
npm run test:adapters                        # every adapter, the CI gate
npm run build && npm run check               # metadata, compile matrix, dist, determinism
npm run verify:architecture                  # scope isolation and shared configuration
```

## 4. The live evidence

```sh
npm run verify:live -- example.com https://example.com/ --flavor mocha,latte
npm run verify:live:rendered -- example.com https://example.com/ --wait '<selector>'   # JS-rendered sites
```

Both write `docs/evidence/<slug>/live-report.json` and before/after screenshots,
and fail when the canvas does not paint `@base`, when the page height moves more
than 10 %, when elements collapse, or when the font stack is missing from a form
control. A site that cannot be reached from the development environment keeps its
screenshots missing and its state `partial` — say so in `statusNote` instead of
pretending.

## 5. The state, the docs, the distribution

```sh
# 1. set status + statusNote in meta.json, then refresh the documented table
npm run verify:compatibility -- --write

# 2. add the website to README.md (install URL, domains, state, evidence) and a
#    "### Added" line to CHANGELOG.md with a minor version bump in package.json
# 3. regenerate everything and prove the release set is consistent
npm run build
npm run check
npm run release:check
```

Then commit. `dist/` carries the new artifact, the unified style and the backup
automatically: `build/build.mjs` iterates `src/sites/`, `build/distribution.mjs`
merges every adapter, and `npm run check` fails if `dist/` and `src/` disagree.

## 6. What must *not* change

If a new adapter needs an edit to another adapter, to `src/lib/*`, to
`build/check.mjs`, to a gate or to `tools/test-adapter.mjs`, then either the
adapter is doing something the library should provide (file an issue, add a module
with its own gate) or the shared contract is missing a case — in both cases the
change is its own decision record, not part of a port. That constraint is what the
phase-8 acceptance gate checks, and it is why the fixtures and expectations live
inside the adapter's directory.

## 7. Checklist

- [ ] `meta.json`: unique `namespace`, `match` hosts, `defaultFlavor: "mocha"`, a
      `status` and (unless `supported`) a `statusNote`, `baseline` only for a port.
- [ ] `style.less`: tokens only, no `font-family`, engines for geometry and
      `color-scheme`, layout untouched.
- [ ] `tests/`: fixture covers what the selectors name, expectations use tokens.
- [ ] `npm run test:adapter -- <slug>` green; `npm run test:adapters` still green.
- [ ] `npm run build && npm run check && npm run verify:architecture`.
- [ ] Live gate run and its evidence committed, or `partial` with a `statusNote`.
- [ ] `docs/maintenance/compatibility.md` refreshed, README row added, CHANGELOG
      entry written, `release:check` green.