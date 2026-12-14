# Architecture — a maintainable multi-site UserCSS collection

Status: phase 1 deliverable. Decisions behind it are in `docs/design/decisions/`
(0004 distribution model, 0005 adapter contract, 0006 shared configuration,
0007 palette engine, 0008 square UI, 0009 typography); the
numbers about the baseline come from `docs/audit/`.

## 1. What the architecture has to satisfy

From AGENTS.md and the collected requirements:

1. All four flavors, Mocha default, switchable **at runtime** in Stylus.
2. Square UI (zero border radius) and the Maple Mono font policy.
3. One style per website, applied only to that site, without breaking the site's
   layout, interaction states or icon/media rendering.
4. Centralized configuration where the platform allows it, with a single source
   of truth for the palette and for the generated artifacts.
5. The Stylus export of 2026-12-11 (`build/baseline.lock.json`) is an immutable
   migration reference: ports are checked against it, never edited into it.
6. Adding a website is a documented, repeatable procedure with a gate that fails
   when the port loses a declaration or escapes its scope.

## 2. Stylus capabilities this design builds on

| capability | reference | consequence here |
| --- | --- | --- |
| UserCSS metadata block with `@var` entries, rendered as a per-style Configure dialog | [Writing UserCSS](https://github.com/openstyles/stylus/wiki/Writing-UserCSS) | the collection's runtime configuration: `select flavor`, `select accentColor`, per-site `checkbox` switches |
| `@preprocessor less` + `@var` injected as Less variables (`@myBorder`) | same page | adapters are Less, the library is Less, the build compiles exactly the way the extension will |
| `@preprocessor stylus` cannot use `@import`, `@require`, `@font-face` | same page | the shared library is **inlined** into every artifact instead of imported |
| scope declared by `@-moz-document` functions `url`, `url-prefix`, `domain` (domain *or subdomain*), `regexp`; native only in Firefox | [MDN @document](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@document) | one `@-moz-document` block per artifact, generated from `meta.json > match`; Stylus performs the matching in other engines |
| configuration is **per style**; there is no cross-style configuration or dependency mechanism | the same wiki page ("Configuring" renders one dialog per UserCSS style) | "centralized" means *one source* for the configuration contract in this repository, still one dialog per installed style (0006) |
| `@updateURL` drives the update check, otherwise the install URL | same page | every artifact points at its own raw `dist/<slug>.user.less` |

Consequences that shape the whole design: artifacts must be **self-contained**
(no runtime `@import`), each artifact owns **exactly one scope**, and anything
shared has to be shared at **build time**.

## 3. Distribution models

| criterion | A. one bundled UserCSS for all sites | B. independent hand-written styles | C. generated hybrid (chosen) |
| --- | --- | --- | --- |
| isolation | one scope list for everything; one failure affects every site | perfect, manual | perfect, per adapter, checked |
| palette/config single source | yes (one file) | no — this is the baseline's failure mode: 27 local styles, 0 shared tokens, 256 KiB of duplicated palette and rules | yes (`src/lib/`, `meta.json` schema) |
| user configuration | one dialog for all sites; a per-site choice is impossible | none (0 baseline styles had `@var`) | flavor+accent shared, per-site switches in the same dialog |
| payload per page | every site's CSS on every matching page | minimal | minimal |
| update blast radius | everything at once | per style | per style, regenerated from one source |
| build complexity | none | none | one 162-line build script, four gates |
| duplicate work per site | none | palette, square policy, typography, scoping, metadata repeated | adapters only carry the site's own rules |

Decision: **C**, with the baseline as the migration reference. A was rejected by
the isolation requirement (a single scope cannot express "reddit.com only" and
"x.com only" without leaking one site's rules to the other), B by the audit's
duplication evidence (R-01) and by the configuration gap.

## 4. Centralized configuration

The configuration contract lives in one schema (`src/sites/<slug>/meta.json`) and
is rendered by one generator (`build/build.mjs`):

```
meta.themeMode "fixed"  ->  @var select flavor      ["latte:Latte", … "mocha:Mocha*"]
meta.themeMode "auto"   ->  @var select lightFlavor ["…"], @var select darkFlavor ["…"]
meta.defaultAccent      ->  @var select accentColor ["rosewater:Rosewater", …]
meta.vars[]             ->  @var checkbox <name> "<label>" <0|1>
```

* The palette, the flavor list, the accent list, the `@font-stack` and the
  square-corner policy exist once, in `src/lib/`.
* An adapter cannot restate a palette value without the architecture gate
  noticing (a shared-config guarantee is checked per adapter: each flavor's
  canvas colour must appear in that flavor's compile).
* What is *not* shared, and cannot be: Stylus keeps configuration per installed
  style. Changing flavor means changing it in each installed style's dialog.
  `docs/design/decisions/0006-shared-configuration.md` states that limitation
  explicitly rather than pretending a cross-style mechanism exists.

## 5. Module design (shared) and adapter design (per site)

```
#lib.palette()      binds the 26 flavor colours + @accent          src/lib/palette.less
#lib.semantics()    33 roles (background/surface/text/border/accent/focus/hover/
                    disabled/success/warning/error/info) + an `-rgb` companion
                    for every solid role                           src/lib/semantics.less
#lib.scheme()       color-scheme from the flavor: latte -> light    src/lib/semantics.less
#lib.square()       zero radius for the light DOM, the four logical corner
                    longhands and the control pseudos; switchable  src/lib/square.less
#lib.square-hard()  the same reset on :root:root-escalated selectors
#lib.square-tokens(0px; @names…)  zero a site's own radius tokens
#lib.typography()   Maple Mono NF CN on code and form-value surfaces, with a
                    per-script fallback stack; switchable         src/lib/typography.less
```

Roles, their RGB companions, the alpha conventions and the per-flavor tables are
documented in [`palette.md`](palette.md); the square UI routes, the exceptions and
the measured cascade are in [`square-ui.md`](square-ui.md); the font families, the
fallback stack and the measurements are in [`typography.md`](typography.md). All
three are generated from compiled output or measured in a browser.

Rules the modules follow:

* A module defines mixins and data only — it emits **no rule of its own**, so
  inlining it into an artifact cannot leak CSS by itself.
* An adapter may name palette steps directly when it is a verbatim transcription
  of a baseline style (`@base`, `@surface0`); new adapters style
  `#lib.semantics()` roles instead. Both work because the roles are aliases.
* Site-specific data (a site's own radius tokens, a site's class names) stays in
  the adapter, never in the library.

An adapter is two files:

* `meta.json` — `name`, `namespace`, `version`, `description`, `homepageURL`,
  `supportURL`, `author`, `license`, `themeMode`, `defaultFlavor`,
  `defaultAccent`, `match[]`, optional `vars[]`, optional `baseline`
  (`{file, id | ids[], winner, profiles, dropped[], added[]}`).
* `style.less` — the site's rules, written against the shared tokens, with a
  header that states the baseline id, the mechanism inherited from the baseline,
  every deliberate change, and what has *not* been verified.

## 6. Isolation invariants

1. One artifact has exactly one top-level node: the `@-moz-document` block whose
   parameters are that adapter's `match` list. Nothing else is emitted at the top
   level, so CSS cannot escape the scope. (Checked by
   `npm run verify:architecture`, negative-tested with a stray `}`.)
2. No two adapters claim the same scope token. (Checked the same way; a fixture
   that adds `domain("x.com")` to another adapter fails.)
3. An adapter's compiled CSS never mentions another adapter's scope tokens.
4. `dist/` contains exactly one artifact per `src/sites/<slug>/` whose state is not
   `experimental`, and `experimental/` exactly one per adapter whose state is;
   a removed adapter leaves no stale artifact in either. An `experimental` adapter
   is therefore opt-in and never part of the release artifact
   ([decision 0013](decisions/0013-experimental-distribution.md)); the ports that
   rely on it are [0014](decisions/0014-chatgpt.md) and
   [0015](decisions/0015-claude.md). (Checked by `npm run check` and
   `npm run release:check`.)
5. Everything an artifact needs is inlined; no URL is fetched at runtime.

## 7. Build pipeline

```mermaid
flowchart LR
  lib["src/lib/*.less<br/>palette · semantics · square · typography"]
  sites["src/sites/&lt;slug&gt;/<br/>meta.json · style.less"]
  build["build/build.mjs<br/>metadata + library + scope wrapper"]
  dist["dist/&lt;slug&gt;.user.less<br/>installable, committed"]
  stylus["Stylus<br/>compiles Less, injects @var"]
  page["site page"]
  lib --> build
  sites --> build
  build --> dist --> stylus --> page
```

Artifact anatomy (the order is fixed, comments trimmed):

```less
/* ==UserStyle==                        ← generated from meta.json
   @name … @updateURL … @preprocessor less
   @var select flavor …  @var select accentColor …  @var checkbox …   */
… inlined src/lib/*.less …               ← mixin definitions only, no rules
@-moz-document domain("…"), domain("…") {
  #catppuccin(@flavor);                  ← themeMode: fixed; "auto" emits a
  #catppuccin(@flavor) {                 ← prefers-color-scheme pair instead
    #lib.palette();
    … the adapter's style.less …
  }
}
```

The build is deterministic: no timestamps, no environment reads, stable file
order — `npm run check` rebuilds into a temporary directory and fails if a second
build differs.

## 8. Validation gates

| gate | command | proves |
| --- | --- | --- |
| metadata + compile matrix + baseline fidelity | `npm run check` | every `@var` parses, 4 flavors × 2 accents × both switch states compile with no unresolved Less variable, no declaration of a baseline style was lost, every addition is documented, `dist/` matches `src/sites/`, the build is deterministic, the baseline file matches its lock |
| typography | `npm run verify:typography` | flipping `typography` changes `font-family` only; the stack's verified families and fallbacks are in order; nine text surfaces use it and six functional surfaces (prose, selects, rich editors, icon fonts, SVG, emoji) do not; weight/style/size/line-height are preserved; and the same page is measured both with the font installed and with it hidden |
| square UI | `npm run verify:square` | flipping `squareUI` changes radius declarations only, the fixture's components (buttons, inputs, cards, dialogs, menus, bubbles, scrollbars, pseudo-elements) are square in headless Chromium with identical geometry, hit-testing and handlers, and the documented exceptions and pinned limitations still hold |
| palette | `npm run verify:palette` | all 4 flavors × 15 accents resolve every role to the palette value of `src/lib/palette.less`, `color-scheme` matches the flavor, the shipped adapters follow the flavor without edits, and no shared module but the palette carries a colour literal |
| architecture | `npm run verify:architecture` | one scope block per artifact with exactly `meta.match`, shared flavor/accent configuration reaches every adapter, no scope token is shared, no cross-adapter mention |
| repository identity | `npm run verify:repo-identity` | the coordinates in `build/repo.mjs` match the git remote (or `GITHUB_REPOSITORY` in CI), no file spells another repository of this owner, every artifact's metadata names the canonical slug and its own channel — checked from outside the constants, so a typo cannot agree with itself (decision 0021) |
| evidence privacy | `npm run verify:evidence-privacy` | no screenshot and no PNG text chunk in the repository carries a credential-shaped machine-readable payload; captures are redacted at capture time (`tools/lib/redact.mjs`) and the record in `docs/evidence/redactions.json` must still hold (decision 0022) |
| baseline inventory (phase 0) | `npm run audit:gate` | every style of the export is accounted for in `docs/audit/` |
| baseline immutability | `npm run check`, `npm run build:lock` | `stylus-2026-12-11-12-58.json` still hashes to `build/baseline.lock.json`; adopting a new export is a deliberate, reviewed act |

## 9. Immutable migration reference

`stylus-2026-12-11-12-58.json` (sha256 `b8b75bad…`, 32 styles) is read-only
input. `build/baseline.lock.json` records its hash and style count;
`npm run check` fails if either changes, and `npm run build:lock` is the only
sanctioned way to adopt a different export. Ports refer to it by style id
(`baseline.id` / `baseline.ids`), and never copy it into `src/`.

## 10. Conventions for adding a website

1. `npm run new-site -- example.com "Example Catppuccin" example.com www.example.com`
   — creates `src/sites/example.com/{meta.json,style.less}` from the template
   (refuses to overwrite an existing adapter).
2. Find the matching style in the export (`npm run audit:inventory`, then the
   `docs/audit/style-inventory.json` entry) and note its id, enabled state and
   scope.
3. Decide the scope: `meta.match` must list every host the style applies to
   (`domain()` matches subdomains, but list `www.` and the bare host explicitly —
   the x.com and reddit.com adapters do). No two adapters may share a token.
4. Port the rules verbatim; replace every palette hex with the token of the same
   name; keep site-specific radius tokens and hashed class selectors as they are.
5. Record the `baseline` pointer. Every deliberate change becomes either a
   `BASELINE_NORMALIZE` entry in `build/check.mjs` (a value rename that applies to
   every port, e.g. a hand-mixed grey) or a `baseline.dropped` entry with a reason
   in the adapter's `meta.json`.
6. Add the site's own switches under `meta.vars` only when the baseline had a
   behaviour the user should be able to turn off; default them to the baseline's
   actual behaviour (the reddit adapter defaults to "Reddit layout untouched").
7. Verify: `npm run build && npm run check && npm run verify:architecture`. Then
   verify the *surface*: a synthetic page for the shape of the rules, and, when
   the site is reachable without a session, a real page in headless Chromium.
8. Document the outcome as a decision record
   (`docs/design/decisions/NNNN-<site>.md`) with claim, evidence, mechanism,
   alternatives, verification and limitations; update `docs/roadmap.md`.

## 11. Acceptance criteria for this phase

* `npm run verify:architecture` passes for the shipped adapters (x.com,
  reddit.com, senglish.net, tiktok.com) **and** the proof-of-concept fixture
  (`docs/design/poc/example.test`),
  which demonstrates that one flavor/accent selection reaches every adapter in the
  set, whose scopes do not overlap, and that no adapter's CSS leaves its own scope.
* `npm run verify:palette` passes: switching flavor updates every shared semantic
  token and the shipped adapters' canvas token without editing an adapter.
* `npm run verify:square` passes: the interface squares only where radius is
  involved, with the exceptions documented.
* `npm run verify:typography` passes: Maple Mono NF CN is used when installed,
  the fallback stack paints when it is not, and no functional surface changes.
* `npm run check` and `npm run audit:gate` stay green.
* The scaffold produces an adapter that passes both gates unchanged.

Reproduce:

```sh
npm run build
npm run check
npm run verify:architecture
npm run verify:palette
npm run verify:square
npm run verify:typography
npm run audit:gate
```

## 12. Limitations and open questions

* Configuration is per installed style (Stylus has no cross-style mechanism), so
  "centralized" means one source here, N dialogs in the browser (0006).
* The architecture guarantees *scope* isolation, not *DOM* isolation: an adapter
  is still hand-ported CSS, and the audit's fragility findings (R-04) apply to
  whatever the adapter contains.
* Verification of a port against a live page is manual and site-dependent; the
  gates prove metadata, fidelity, isolation and determinism, not visual
  correctness (R-11 lists the authenticated sites this environment cannot reach).
* `themeMode: "auto"` is implemented in the build and exercised by the check
  matrix, but no shipped adapter uses it yet.
* The proof-of-concept fixture is not installable by design (it targets
  `example.test`); the installable artifacts are the shipped adapters.
