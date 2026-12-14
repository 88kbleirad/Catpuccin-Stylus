# 0006 — How far centralized configuration can go

Status: accepted (phase 1). States both the mechanism and the limit.

## Claim

Centralized configuration is feasible exactly to this extent: **one source in
this repository** defines the palette, the flavor/accent contract and the shared
policies, and every generated artifact exposes them through its own Stylus
Configure dialog. There is **no** cross-style configuration in Stylus, so a
flavor change is per installed style, not global.

## Evidence

* Stylus's configuration model is per UserCSS style: `@var` entries are rendered
  as that style's Configure dialog, and the values are injected into that style's
  compilation only ([Writing UserCSS](https://github.com/openstyles/stylus/wiki/Writing-UserCSS),
  "Configuring" and `@var`). There is no documented mechanism for one style to
  read another's configuration, nor for a shared configuration store.
* `select` supports the array form the build emits (`"mocha:Mocha*"` marks the
  default), `checkbox` values are `1`/`0`, and with `@preprocessor less` a `@var`
  arrives as a Less variable — all three are used by the generated artifacts.
* The acceptance gate shows the reach: one generation of `@var select flavor` /
  `@var select accentColor` makes the four flavors and the accents change the
  output of three independent adapters (x.com, reddit.com, example.test), while
  each artifact keeps its own scope.
* The audit's configuration baseline: 0 of the 27 local styles offer any
  configuration, 4 of the 5 third-party UserCSS do (`totals.withConfig = 4`).

## Mechanism

```
src/lib/palette.less        the 26 colours × 4 flavors, one place
meta.json (themeMode, defaultFlavor, defaultAccent, vars[])
        |
        v
build/build.mjs  ->  @var select flavor ["latte:Latte", … "mocha:Mocha*"]
                     @var select accentColor ["rosewater:Rosewater", …]
                     @var checkbox <site switch> "…" <0|1>
        |
        v
dist/<slug>.user.less  ->  Stylus Configure dialog (per style) -> Less compile
```

* `themeMode: "auto"` emits `lightFlavor` + `darkFlavor` selected through
  `@media (prefers-color-scheme: …)`, so a site with its own light/dark toggle
  can follow the system instead of the user's flavor choice.
* Per-site behaviour that the baseline hardcoded (reddit's minimal layout and
  overlay hiding) becomes `checkbox` switches, defaulted to the baseline's actual
  behaviour.
* What is centralized is therefore the *contract* and the *data*, not the runtime
  state: one edit in `src/lib/` reaches every adapter on the next build; one
  dialog click in the browser affects one installed style.

## Alternatives considered

| alternative | why not |
| --- | --- |
| Claim global configuration by shipping one style for all sites | Contradicts 0004 (isolation, per-site switches) and still has one dialog per style from Stylus's point of view. |
| A companion style that sets CSS custom properties on `:root` for all pages | `@-moz-document` cannot express "every page this user has installed a Catppuccin style for"; a style with no scope leaks the variables everywhere and needs its own scope list, i.e. it becomes a per-site artifact again. |
| Write flavor/accent into `:root` custom properties instead of `@var` | Loses the Stylus dialog, the per-flavor compile-time palette (`fade()`, `if()`), and the flavor check matrix. |
| Support only fixed flavors (4 artifacts per site) | Multiplies artifacts by four (0004). |
| A userscript or extension-side config shim | Outside the UserCSS contract AGENTS.md fixes; adds a runtime dependency and a second distribution channel. |

## Verification

* `npm run verify:architecture` — per adapter: 4 distinct flavor outputs, each
  flavor's canvas colour present in its own compile, accent compiles differ, and
  both switch states compile (reddit's `minimalLayout` / `hideOverlays`).
* `npm run check` — 4 flavors × 2 accents × 2 switch states compile with no
  unresolved Less variable, exactly one default marked per `@var`, option names
  `[a-z0-9]+`, checkbox defaults `0|1`.
* Documented behaviour not exercised here: the Configure dialog itself, and the
  installer. Those are Stylus UI, not this repository's code; the phase-0 audit
  records the same limitation (docs/audit/baseline.md, "Stylus capabilities").

## Limitations

* Flavor/accent changes are per installed style; there is no "set once, applied
  everywhere" in Stylus.
* `themeMode: "auto"` is implemented and compiled, but no shipped adapter uses it
  yet (a real site with its own light/dark toggle is the trigger).
* A `@var` without a matching use in the adapter body is invisible to the user:
  the gate warns when a checkbox does not change the output, but a warning is not
  an error.
