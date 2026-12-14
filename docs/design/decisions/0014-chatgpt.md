# 0014 — chatgpt.com migrated (implementation coverage, phase 9.4)

Status: accepted (phase 9.4). Adapter state: `experimental` (decision 0013).
Superseded in **mechanism** by [0020](0020-chatgpt-recovery.md) (phase 10.1), which
replaced the transcription of id 57's token block with a colour layer over the live
build's stable hooks once the shell became measurable; this record's evidence, its
`experimental` state and its "no selector is invented" rule stand.

## Claim

Baseline id 57 ("chatgpt.com", enabled, 24 KiB, 251 unique declarations, 59
selector groups, 213 declared custom properties, 323 `!important`) becomes one
adapter that carries the whole style — the theme-shell token block, the
`--app-color-*` / `--color-surface-*` / `--color-token-*` families and the
"ADD-ON PATCH" of newer widget rules — with every colour a shared token, the
accent family following `@accent`, geometry and `color-scheme` delegated to the
engines, and its own fixture. It is **implementation coverage only**: the public
build the adapter targets no longer exists in the form id 57 was written for, so
the adapter is a declaration-level transcription with a fixture, not a measured
theme. It therefore ships `experimental` and never in the release set.

## Evidence

* Baseline 57, read out of `stylus-2026-12-11-12-58.json`; its live page measured
  in `docs/evidence/chatgpt.com/{access.json,live-probe.json}`.
* The page is reachable logged out (no auth wall) but serves a **StyleX build**
  (`unauth-mweb/assets/stylex-initial-modern-*.css`, atomic `x…` classes). The
  probe, over the real origin with a desktop agent:
  * **0 of the baseline's 213 custom properties** are declared by the page's 724
    rules (`tokenStats.declared = 213`, `live = 0`, `dead = 213`);
  * only **14 of the baseline's 159 selector parts** match anything on the page
    (`selectorStats.parts = 159`, `live = 14`);
  * the page declares 38 custom properties of its own, none of them a baseline
    name — the vocabulary was replaced, not re-valued.
  This is the blocking class the `statusNote` records: not a login wall (the page
  renders) and not a client-rendered shell (the DOM is in the page), but a token
  vocabulary the baseline no longer speaks. The chat surface behind an account —
  sidebar/conversation history, conversation content, composer, markdown and code
  blocks, model selector, menus and dialogs — is unmeasured on top of that.
* `npm run check` (compiled artifact against id 57), measured: of the **251**
  unique declarations of id 57, **223** appear verbatim in the compiled artifact
  (a palette token compiles back to the baseline's own colour, so the comparison is
  value-exact) and **26** are the `--ctp-*` palette copies the check exempts by
  design (the shared palette replaces them); **2** match a `baseline.dropped` entry
  and **0** is unaccounted for. The port adds one declaration type through
  `baseline.added` (the logical corner longhands) plus the collection's own
  `font-family`/`color-scheme` additions.
* Fixture: `src/sites/chatgpt.com/tests/{fixture.html,expect.json}`, **50
  checks** (25 per flavor, mocha and latte) over the structures the port's
  selectors name: the token host, the sidebar/history nav, a user-message article,
  an assistant article with `.markdown.prose`, `pre`/`[data-testid="code-block"]`,
  the composer (`#prompt-textarea`), form controls, a dialog/menu/popper family,
  an avatar `img` and a settings field. `npm run test:adapter -- chatgpt.com`
  green; the same fixture also passes with all four flavors
  (`--flavor latte,frappe,macchiato,mocha`, 100 checks).

## Mechanism

* **Palette copy dropped.** The `--ctp-*` block (26 colours plus the non-palette
  `--ctp-elevated: #252537`) goes with the family: colours become
  `src/lib/palette.less` steps and `#lib.semantics()` roles, `--ctp-elevated`
  becomes the Less variable `@elevated` because no mix of two steps reproduces it
  (`baseline.dropped`).
* **Accent.** `defaultAccent: "mauve"` reproduces the baseline byte for byte —
  every brand/primary/focus/ring/caret/selection token of id 57 is Mocha's mauve
  — while `--app-color-background-button-primary*`, `--color-ring`,
  `--color-border-primary-outline`, `--app-color-text-accent` and the caret follow
  `@accent`. Tokens whose *name* is a hue (`--app-color-accent-purple`,
  `--color-chart-purple/-blue`) keep their palette step; the same rule the x.com
  port applies to its state ramps.
* **Engines.** `#lib.scheme()` replaces the hardcoded `color-scheme: dark`, so
  Latte is light; `#lib.square-tokens()` zeroes ChatGPT's own `--radius-*` and
  `--composer*-radius` family and `#lib.square() + #lib.square-hard()` reset the
  component radii, so the collection-wide `squareUI` switch governs the geometry.
  The baseline's `img[alt*="avatar"] { border-radius: 50% !important }` exception
  is dropped — identity imagery is squared like the rest of the interface, the
  same policy x.com and reddit already apply (R-09).
* **Typography.** The baseline declares no font at all (no `font-family`, no
  `@font-face`, no `@import`), so `#lib.typography()` only adds the shared stack on
  the code surfaces (`pre`, `[data-testid="code-block"]`, inline `code`, `kbd`).

## Alternatives considered

* **Ship it `partial` on the strength of the public page rendering.** Rejected:
  `partial` promises that live evidence exists for the theme, and here the page
  renders while *none* of the adapter's token names exists on it — the evidence
  says the port targets a build the site has replaced. That is exactly the
  `experimental` case ("selectors were not measured on the live site").
* **Rewrite the port against the StyleX token vocabulary.** Rejected as
  speculative: the atomic class names (`x…`) are content-hashed build artifacts
  that change per deploy, and the authenticated surface where the vocabulary
  matters is not reachable here. Porting to hashes would be a selector guess, which
  `AGENTS.md` forbids.
* **Drop the style as superseded.** Rejected: it is the only implementation of
  this theme in the export, it is complete and internally consistent, and the
  migration rule is "do not remove declarations solely because live verification
  is unavailable".
* **Map the six eight-digit alpha literals through `fade()`.** Considered and not
  done in this batch: `#cba6f74a`, `#a6e3a126`, `#f38ba826`, `#11111b99`,
  `#11111ba8`, `#11111bb8` are carried as the baseline wrote them, so they stay
  Mocha-tinted in Latte. They are listed as a limitation rather than silently
  converted, because a conversion changes the fidelity diff (each becomes a
  `dropped` + `added` pair) and needs its own review.

## Verification

* `npm run check --only chatgpt.com` — green: no declaration lost from id 57; two
  `baseline.dropped` entries and one `baseline.added` entry, each with a reason.
* `npm run test:adapter -- chatgpt.com` — green: static contract (no palette hex
  in `style.less`/`expect.json`, no `font-family`) and 50 fixture checks.
* `npm run check` (the whole collection) — the adapter is built to
  `experimental/chatgpt.com.user.less`, and the release artifact does not carry it
  (decision 0013).
* Not run: any live measurement of the adapter. There is nothing to measure until
  the site's vocabulary or its authenticated surfaces are reachable.

## Limitations

* No selector of the port was observed applying to the current live page: 0 of 213
  token names and 14 of 159 selector parts match. The fixture encodes the
  *contract* of the port, not the current site.
* Six translucent values are eight-digit hex literals from the baseline and do not
  follow a flavor change (see Alternatives).
* The authenticated app — sidebar and conversation history, conversation content,
  composer, markdown/code/tables/math, model selector, menus, dialogs, tooltips,
  streaming states, attachments, artifact/editor surfaces — is entirely
  unmeasured.
* `themeMode: "fixed"`: the baseline hardcoded a dark palette; ChatGPT's own
  `[data-theme]` light branch is overridden by the port's `!important` token
  block, and a `prefers-color-scheme` follow-up would need `lightFlavor` +
  `darkFlavor` and its own artifact.