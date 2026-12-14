# 0005 — Adapter contract, module split and isolation invariants

Status: accepted (phase 1).

## Claim

A website adapter is two files (`meta.json`, `style.less`) whose compiled output
is provably confined to its own `@-moz-document` scope, and the shared library is
four mixin-only modules that emit no CSS of their own.

## Evidence

* Stylus's own model is one style = one set of scopes
  ([Writing UserCSS](https://github.com/openstyles/stylus/wiki/Writing-UserCSS),
  "Applies to"); the build turns `meta.match` into the artifact's only
  `@-moz-document` block, and the gate asserts that the compiled CSS has exactly
  one top-level node.
* Before this phase the library was one file (`src/lib/catppuccin.less`) mixing
  palette data, the palette binding, and the typography policy; adapters that
  only needed a canvas colour still pulled the whole file, and there was no
  shared expression of the "square UI" policy — x.com and reddit each restated
  it (`docs/design/decisions/0002-reddit.md`, audit R-09).
* The audit shows what happens without a contract: 27 local styles, each
  restating palette, radius and metadata conventions in its own dialect
  (`--xm-*`, `--rd-*`, `--ttm-*`).

## Mechanism

```
src/lib/palette.less      @catppuccin map + #lib.palette()      data + binding
src/lib/semantics.less    #lib.semantics()                      role aliases
src/lib/square.less       #lib.square()                         radius policy
src/lib/typography.less   #lib.typography()                     font policy
```

* Modules are concatenated into the artifact in name order; Less resolves mixin
  and variable references lazily, so order carries no meaning.
* A module emits no rule at the top level: inlining it cannot leak CSS.
* `#lib.square()` covers `*`, `*::before`, `*::after` plus the scrollbar, slider
  and progress pseudos that a bare `*` reset misses. An adapter that must beat a
  site's own `!important` radius rules escalates the selector itself (reddit's
  `:root:root` variant) and says so in its header — the escalation is a measured
  site behaviour, not a library policy.
* Adapter contract: `meta.json` fields listed in `docs/design/architecture.md`
  §5; `style.less` header states baseline id, inherited mechanism, deliberate
  changes and unverified areas; a port adds `baseline` and the check then proves
  declaration fidelity.

Isolation invariants (checked, not assumed):

1. exactly one top-level `@-moz-document`, whose parameters equal `meta.match`;
2. no scope token claimed by two adapters;
3. an adapter's compiled CSS never mentions another adapter's scope tokens;
4. `dist/` matches `src/sites/` one-to-one, and the build is deterministic.

## Alternatives considered

| alternative | why not |
| --- | --- |
| Keep one library file | No seam for the square/typography policies and no way to state "mixins only" as a reviewable rule; scaffolding a new site would start from a monolith. |
| Put site data (radius tokens, class names) in the library | Contradicts "shared design tokens vs website-specific implementations" (AGENTS.md) and would leak one site's names into every artifact. |
| Enforce isolation by review only | The invariants are mechanically checkable in seconds; the fixture-based negative tests show the checks fire. |
| Give every adapter the same selector-escalation (`:root:root *`) | Higher specificity than needed on sites whose baselines used a plain `*` reset; escalation is per-site evidence. |

## Verification

* `npm run verify:architecture` — positive run on x.com, reddit.com, example.test;
  negative runs: duplicate scope token, stray `}` (compile failure), hardcoded
  canvas colour, and an adapter that ignores `@accent`.
* `npm run check` — the two shipped ports keep their fidelity accounting after
  the split: reddit reports the same 108/98/417 baseline declarations and x.com
  the same id 74 accounting as before it, so the split changed no compiled
  declaration.
* `npm run new-site -- scaffold.test …` produced an adapter that passed both gates
  unchanged (then removed).

## Limitations

* The gate proves scope *confinement*, not that a selector is correct on the live
  DOM, nor that a site's own `!important` rules are beaten.
* A new adapter still has to transcribe the baseline by hand; the contract makes
  the result checkable, not automatic.
* `#lib.semantics()` role names are a convention: nothing stops an adapter from
  using `@base` directly, and the two ports do.
