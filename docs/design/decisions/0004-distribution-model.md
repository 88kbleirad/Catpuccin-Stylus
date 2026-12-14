# 0004 — Distribution model: generated per-site artifacts

Status: accepted (phase 1). Supersedes nothing; extends `0001-foundation.md`
(which fixed the artifact format) by choosing how the collection is distributed.

## Claim

The collection is distributed as **one generated UserCSS artifact per website**,
all produced from a shared library and a per-site adapter, rather than as a
single bundled style or as independent hand-written styles.

## Evidence

* Scope model: Stylus applies a style only where its sections' `@-moz-document`
  matchers hold ([MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@document),
  [Writing UserCSS](https://github.com/openstyles/stylus/wiki/Writing-UserCSS)).
  A single bundled artifact can therefore only be "all or nothing": either every
  site's CSS is applied on every matching page or the style needs a matcher per
  site, which is what per-site artifacts already are.
* Baseline duplication, `docs/audit/style-inventory.json`: 7 duplicate pairs
  (62↔74 at 0.99 declaration similarity, 79↔80 at 0.97, 32↔72 at 0.90,
  83↔85 at 0.92, 76↔87 at 0.64), 160 conflicting declarations in four groups,
  0 styles with a shared token file, and 27 local styles re-declaring the same
  26 colours. Independent hand-written styles are the failure mode the audit
  measured.
* Configuration: Stylus renders one Configure dialog per UserCSS style; the
  baseline had 0 styles with `@var`. A bundled artifact would give one dialog for
  sites that need different switches (reddit's layout switches have no meaning on
  x.com).
* Payload: the two shipped artifacts are 20 KiB (x.com) and 45 KiB (reddit.com)
  of Less source, of which 7.1 KiB is the inlined library (`wc -c src/lib/*.less`).
  Bundling the 27 local styles would ship their 1012 KiB of section code to every
  matching page instead of one site's share.

## Mechanism

```
src/lib/*.less                     shared, mixins only
src/sites/<slug>/{meta.json,style.less}   one adapter per website
build/build.mjs                    metadata + inlined library + @-moz-document(meta.match)
dist/<slug>.user.less              installable, committed, @updateURL target
```

Each artifact carries its own copy of the library (no runtime `@import`) and
exactly one scope block (`docs/design/architecture.md` §6, gates in §8).

## Alternatives considered

| alternative | why not |
| --- | --- |
| One bundled UserCSS for all sites | No per-site switches or scopes; one color change ships every site's CSS everywhere; scope isolation unprovable (the architecture gate's scope-uniqueness check would be meaningless). |
| Independent hand-written styles (status quo of the export) | Reproduces the measured duplication: 27 palette copies, 0 shared tokens, 7 duplicate pairs, 160 conflicting declarations, and no runtime configuration at all. |
| One artifact per flavor (4 × per site) | Multiplies artifacts and updates by four; runtime flavor switching is free with `@var` + Less. |
| `@import` of a hosted library (upstream Catppuccin pattern) | Runtime network fetch, second source of truth, and the Stylus-language preprocessor cannot `@import` at all (the wiki), so the collection would be locked out of that preprocessor. |
| `@-moz-document` with a `regexp()` covering several sites | Invites the leakage the gate forbids, and `regexp()` is the least readable of the matchers. |

## Verification

* `npm run verify:architecture`: three adapters (x.com, reddit.com, and the
  `example.test` fixture) build from the same library, each compiled artifact has
  exactly one `@-moz-document` block whose parameters equal its `meta.match`, no
  scope token is claimed twice, and one flavor/accent selection reaches all three.
* `npm run check`: `dist/` holds exactly one artifact per adapter, the build is
  deterministic, and each port's declarations are accounted for against the
  baseline.
* Negative tests: an adapter that claims `domain("x.com")` fails the gate
  (duplicate scope + cross-adapter mention); an adapter with a stray `}` fails
  with a compile error; an adapter that hardcodes its canvas colour fails the
  "shared palette reaches this adapter" assertion.

## Limitations

* Every artifact duplicates the library text (~10 KiB), which is the price of not
  fetching anything at runtime; the source of truth is still `src/lib/`, `dist/`
  is generated.
* Adding a site means a real port (selectors, values, evidence). The architecture
  removes the boilerplate, not the porting work.
* Per-site switches are per artifact; the same switch in two adapters is two
  independent settings.
