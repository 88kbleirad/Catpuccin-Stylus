# 0008 — Square UI engine: three routes, one switch, documented exceptions

Status: accepted (phase 3).

## Claim

Squaring a website's interface is a three-route problem, not a `border-radius: 0`
rule: the site's own radius tokens reach geometry a selector cannot, a plain reset
beats any *normal* site radius whatever its specificity, and an escalated reset is
needed only against the site's own `!important` rules. All three live in one
switchable module, and squaring changes nothing but radius.

## Evidence

* Native radius tokens: id 30 (Facebook) declares **75 distinct `--*radius*`
  tokens** and the baseline zeroes them with `!important` while annotating the
  site's original values; id 82 uses `--radius-5|md|full`; id 84 uses
  `--semi-border-radius-*`.
* `clip-path`: id 30 rounds cards *inside* `clip-path` reading
  `--card-corner-radius`, so zeroing the token squares them and a `border-radius`
  reset cannot (the baseline's comment refuses to touch the clip-path).
* Site-side defence: ids 76/87 declare `border-radius: revert !important`;
  id 30's baseline notes that a `*` reset lost to twelve `!important` rules.
* Direct declarations: 268 `border-radius` in the export — 216 `0`, 22 `0px`,
  15 `50%`, 5 `revert`, a few literal px — and two logical corner declarations.
* Measured cascade (fixture page, headless Chromium, compiled artifact injected
  the way Stylus injects it): a normal site rule loses to the `!important` reset at
  every specificity tested (`.card` 12px → 0px, `ul.menu li` 6px → 0px,
  `.pseudo::before` 6px → 0px); a class + `!important` rule wins against the plain
  reset (`.hard-card` 30px) and loses to the escalated one (0px); an id +
  `!important` rule wins against both (24px); the token route wins regardless
  (`--card-corner-radius` 20px → 0px).
* Geometry: `offsetWidth/Height`, `scrollWidth/Height` and computed `overflow` are
  identical with the switch on and off, for every probe; the static declaration
  diff shows the switch changing radius declarations only.

## Mechanism

```
src/lib/square.less   #lib.square()          route 2, switch-aware
                      #lib.square-hard()     route 3, :root:root escalation
                      #lib.square-tokens(0px; @names…)  route 1, one rule on
                                             :root, html, body, body *
build/build.mjs       adds @var checkbox squareUI "Square UI" 1 to every artifact
docs/design/poc/square.test/  fixture adapter + hostile page for the gate
tools/verify-square.mjs       declaration diff + Chromium probe + docs contract
```

## Alternatives considered

| alternative | why not |
| --- | --- |
| One universal `* { border-radius: 0 !important }` | Loses to a more specific `!important` site rule (measured: 30px) and never reaches `clip-path` geometry; that is the baseline's own experience with id 30. |
| Only the escalated reset | Id-selector `!important` rules still win, and the escalation is unnecessary noise where the plain reset suffices. |
| Token route only | Most sites do not expose radius tokens for every component (id 62/74/79/80/87 expose none). |
| `clip-path`/`mask` rewriting | The audit shows the shapes come from the site's own tokens and box model; rewriting them would change geometry (forbidden by this phase) and break media clipping. |
| Not switchable | Users who want Catppuccin colours without a square interface had no option; the switch costs one `@var` and two guards per mixin. |
| Escalating further (`:root:root:root`) to beat id selectors | Ids are (1,0,0); no practical author escalation beats them without rewriting the site's own rule, which the phase forbids. |

## Verification

* `npm run verify:square` — declaration diff for the fixture and both shipped
  adapters; coverage of shorthand, logical corners, control pseudos, the token
  route and the exception; two Chromium runs (switch on/off) comparing radii,
  geometry, hit-testing and click handlers; the documentation contract (the table
  and every exception/limitation named in `docs/design/square-ui.md`).
* Negative tests used while developing (each failed as named, then reverted):
  removing `#lib.square-hard()` left `hard-card` at 30px; removing
  `#lib.square()` left every component at the site's radius; a mixin call outside
  a ruleset emitted bare declarations — now rejected by `npm run check`
  ("declaration outside a ruleset"); disabling the exception left the avatar at
  0px.
* Both shipped ports now call the module (x.com `#lib.square()`; reddit.com
  `#lib.square-tokens(0px; radius-5, radius-md, radius-full)` + `#lib.square-hard()`)
  and pass `npm run check` with the four logical corner longhands declared as
  documented additions.

## Limitations

* An id-selector `!important` radius rule and a site's `revert !important` on a
  more specific selector cannot be beaten by an author reset; they are documented
  exceptions (measured and pinned by the gate).
* Canvas/SVG/closed-shadow-root geometry is out of reach, as the audit already
  records for Reddit's async loader.
* `::backdrop` and `::marker` are not targeted (no radius on them in the export);
  Firefox-only control pseudos are covered statically, not in the browser run.
* The browser probe runs Chromium only.
