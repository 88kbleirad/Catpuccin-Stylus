# 0017 — web.telegram.org migrated (phase 9.4)

Status: accepted (phase 9.4). Adapter state: `partial`.

## Claim

Baseline id 65 ("Telegram Web — Catppuccin Mocha", enabled, 11 KiB, 175
declarations — 170 distinct `--color-*` properties — on two theme scopes plus
`.participant-menu`, scope `domain("web.telegram.org")`) is not a selector port but
a **token remap**: Telegram Web A resolves its whole interface from `--color-*`
custom properties it declares on `html.theme-dark` / `.component-theme-dark`, and
it needs `R, G, B` companions for several of them. The adapter carries that layer
with palette tokens, derives the baseline's hand-mixed values from `@accent` and the
flavor, delegates geometry, scheme and fonts to the engines, and is **measured live
on the logged-out shell of the A client**: every custom property the page itself
defines and the artifact also declares takes the port's value in both flavors. It
ships `partial`, because the surfaces behind an account and the `--color-peer-*`
family are unmeasured — and because the host also serves two clients this token
layer does not reach.

## Evidence

* Baseline 65, read out of `stylus-2026-12-11-12-58.json`.
* **The screenshots are redacted.** That logged-out page renders a login QR code,
  and four committed screenshots carried its `tg://login` payload; the symbols'
  regions are replaced with opaque pixels at capture time and recorded by digest in
  `docs/evidence/redactions.json` ([decision 0022](0022-evidence-privacy.md)). The
  rest of each frame — the page, the theme, the measurements — is unchanged.
* `https://web.telegram.org/a/` renders logged out (`docs/evidence/web.telegram.org/
  access.json`): 200, 619 elements, no auth wall, no challenge, no textual form
  control in the shell. `live-probe.json` finds **89 of the baseline's 170
  property names** declared by the shell's own stylesheets.
* **Live verification** (`npm run verify:live:rendered`, mocha and latte,
  `docs/evidence/web.telegram.org/live-rendered.json`):
  * `/a`: **69 / 69** custom properties the page itself defines *and* the artifact
    also declares take the port's value after injection; elements with a non-zero
    radius **4 → 0**; page height **1000 → 1000 px**;
  * `/k`: **0 / 0** — the K client declares a token family the baseline never named
    (`--message-out-background-color` and friends), so none of the artifact's
    properties meets a page value there and only the engine rules apply
    (radius **12 → 0**, height unchanged);
  * the shared font stack is unverified on both shells (no textual control renders
    before sign-in) — the gate reports a note, not a pass.
* `npm run check`, measured against id 65: of the **172** unique declarations,
  **109** appear verbatim in the compiled artifact, **63** match one of four
  `baseline.dropped` entries and **0** is unaccounted for; the port adds 14
  `baseline.added` kinds (the palette-derived hex/fade/RGB forms and the engine's
  corner longhands), each with a reason.
* The baseline's hand-mixed values, re-derived from the palette rather than copied:
  `@tg-primary = mix(@accent, @base, 60.2%)` reproduces `#8670a7` exactly for the
  default accent (mauve), and the whole ladder (primary shade/darker/hover/
  reaction, the own-bubble shades, the reply/item/reaction greys, the error and
  success shades) was searched numerically. Measured on the compiled Mocha
  artifact: five hex-valued tokens differ from the baseline and the largest channel
  delta is **2/255** (`--color-green-darker`: `#88ba84` → `#88b886`).
* Fixture: `src/sites/web.telegram.org/tests/{fixture.html,expect.json}`, **88
  checks** (44 per flavor) over the theme scopes, the token surface, the
  `.participant-menu` override, the peer colours, the squared controls and the code
  surfaces.

## Mechanism

* **Token remap.** The port declares the same names on the same two selectors
  (`html.theme-dark`, `.component-theme-dark`) plus `.participant-menu`, so the
  site's own components inherit the theme without a selector list. Message bodies a
  user formats themselves are not touched: text colour, links and code inside a
  message keep the site's handling.
* **Values.** Opaque colours become palette steps; the baseline's eight-digit alpha
  hexes become `fade()` of the step at the same alpha (`#1e1e2edd` →
  `fade(@base, 86.67%)`, `#11111b66` → `fade(@crust, 40%)`); the eight `R, G, B`
  companions are `red()`/`green()`/`blue()` of the same step (so
  `--color-primary-shade-rgb` carries fractional channels where the baseline
  rounded); the peer family is 21 name colours with their 10.2 %/16.86 % washes.
* **Accent.** Telegram's own accent tokens (`--color-primary`, its shade ladder,
  `--color-active`, the own-message bubble, the reaction states) follow `@accent`
  through the `@tg-*` mixes above; `defaultAccent: "mauve"` reproduces the
  baseline. `--color-links` keeps Blue and the status colours keep their palette
  hue, as the baseline had them.
* **Engines.** `#lib.scheme()` (the baseline hardcoded `dark`), `#lib.square-hard()`
  plus `#lib.square-tokens()` for Telegram's own radius variables (`--border-*`,
  `--custom-emoji-border-radius`, `--spoiler-morph-radius`), and
  `#lib.typography()` on the code surfaces. The canvas is stated explicitly
  (`background-color`/`color` on `html`), because Telegram paints it from its own
  reset, so a light-scheme reader sees the theme before the app boots.
* **Two scopes, one style.** `domain("web.telegram.org")` covers `/a`, `/k` and
  `/z`; the port themes the A client's vocabulary, and the K/Z clients are named as
  not themed in the `statusNote` (they are independent implementations with their
  own token names — measured, 0 takeover on `/k`).

## Alternatives considered

* **Narrow the match to `/a`** (`url-prefix https://web.telegram.org/a/`). Rejected:
  Telegram redirects and deep-links between the clients, and a prefix match would
  silently un-theme a bookmarked `/k` URL instead of leaving it to the site's own
  colours; the `statusNote` names the limitation precisely.
* **Also map the K client's tokens** (`--message-out-background-color`, …).
  Rejected: the baseline never named them, and inventing a second vocabulary for a
  page nobody measured is what `AGENTS.md` forbids. `/k` gets the engine rules only.
* **Drop the 77 `--color-peer*` properties** (they are dead on the logged-out
  shell). Rejected: Telegram defines them once a chat list exists, i.e. in the
  authenticated app the port is *for*; they are carried and named as unmeasured.
* **Keep the baseline's literal mixer colours** (`#8670a7` …). Rejected: they are
  `@accent` mixed toward the canvas, so a literal freezes mauve into all four
  flavors; the derivations are exact to ≤ 2/255 and follow the accent switch.
* **Ship `experimental`.** Rejected: the token layer is measured live in two
  flavors, which is `partial` (live evidence exists, an important gap remains).

## Verification

* `npm run check --only web.telegram.org` — green: 0 unexplained losses, four
  `baseline.dropped` and fourteen `baseline.added` entries, each with a reason.
* `npm run test:adapter -- web.telegram.org` — green: static contract and 88
  fixture checks in both flavors.
* `npm run verify:live:rendered -- web.telegram.org
  https://web.telegram.org/a/ --flavor mocha,latte --label a` — green: 69/69
  tokens taken over, 4 → 0 rounded elements, height unchanged.
* The same command on `https://web.telegram.org/k/ --label k` — green: 0/0 tokens,
  12 → 0 rounded elements, height unchanged; the two runs share the evidence file
  (`runs[]` records each page and each variant names the page it measured).
* `npm run check` (whole collection) — the adapter is in the release set
  (`dist/web.telegram.org.user.less`).

## Limitations

* Everything behind an account is unmeasured: the chat list, message bubbles, the
  composer, reply and forwarded messages, reactions, emoji and stickers, media
  viewers, dialogs and the scroll containers. Their tokens are carried, not
  observed.
* The `--color-peer-*` family (21 × 3 forms, 14 gradients) is unmeasured, as is the
  own-message bubble colour on a real conversation.
* The K and Z clients are not themed; the radius reset and the canvas still apply
  to them (measured on `/k`).
* The font stack is unverified on both shells (no textual control before sign-in).
* The live numbers are a snapshot of 2026-12-13; `npm run upstream:snapshot` /
  `upstream:audit` is the mechanism that reports when Telegram's token layer moves.