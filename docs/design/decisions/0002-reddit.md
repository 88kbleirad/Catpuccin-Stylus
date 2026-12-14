# 0002 — reddit.com: one style for the three baseline styles

Status: accepted (first consolidation in `docs/roadmap.md`).

## Claim

The three baseline styles that target Reddit are one theme in three copies:
id 33 (`reddit.com`, disabled, Shreddit rules plus a "Minimal Reddit" layout),
id 75 (`Reddit – Catppuccin Mocha`, disabled) and id 82 (`Reddit – Catppuccin
Mocha 3`, enabled, two sections). Merging them into `src/sites/reddit.com/`:

* loses no declaration that is not either a per-style copy of the shared
  palette, a value the merge resolves to the winner id's value, or one of eight
  reviewed and documented conflicts;
* adds exactly one declaration that no baseline has (the shared font policy);
* keeps id 33's layout preferences as two Stylus switches that are off by
  default, instead of applying them to every reader of the style.

## Evidence

* `node tools/audit-baseline.mjs`: id 33 = 14.5 KiB (disabled), id 75 =
  6.6 KiB (disabled), id 82 = 31.8 KiB (enabled); all three declare no
  configuration (`@var`) and hardcode Mocha values.
* Palette: id 82 names its colours `--rd-*`, id 33 `--ctp-*`, id 75 inlines
  hexes. All 26 values are the shared library's Mocha column. Transcribing id
  82's token layer through a `var(--rd-*)`→`@token`, hex→`@token`,
  `rgba() `→`fade(@token, n%)` map reported **0 unmapped literals**: the layer is
  100% palette-derived.
* Token overlap: of the 380 token names the three styles declare, 369 come from
  id 82; id 75 adds `--color-avatar-gradient`, `--color-global-focus`,
  `--shreddit-color-wordmark`; id 33 adds eight: `--posts-wide-width`,
  `--header-community-width`, `--width-right-sidebar`,
  `--segment-comments-color`, `--count-posts-size`,
  `--shreddit-content-background`, `--shreddit-content-background-selected`
  and `--header-height-factor`.
* Fidelity accounting, `npm run check` (declarations after resolving the palette
  copies, compared as a set):

  | Baseline | Declarations | Identical | Palette copies dropped | Winner's value | Documented drops |
  | --- | --- | --- | --- | --- | --- |
  | id 33 | 108 | 57 | 26 | 14 | 11 |
  | id 75 | 98 | 36 | 0 | 61 | 1 |
  | id 82 | 417 | 390 | 27 | — | 0 |

* The generated style carries 417 declarations. Exactly one of them is not in
  the union of the three baselines:
  `font-family: "Maple Mono NF CN", …` from `#lib.typography()`.
* Real browser, headless Chromium on synthetic Shreddit markup
  (`<shreddit-app>`, `<shreddit-post>`, `<shreddit-comment-tree>`, a nav item, a
  button, an input), with the style compiled and injected the way Stylus does:
  * mocha, accent blue → `html` `#1e1e2e`, `color-scheme: dark`, body
    `#cdd6f4`, `--color-neutral-background` `#1e1e2e`, `--color-primary`
    `#89b4fa` (the baselines' own value), `border-radius: 0px` on the div,
    `shreddit-post` and button, comment tree `#181825`, inputs transparent,
    wordmark `#89b4fa`;
  * accent mauve → `--color-primary` and the wordmark `#cba6f7`, nothing else
    changes;
  * flavor latte → `#eff1f5`, `#4c4f69`, `color-scheme: light`, mantle
    `#e6e9ef`;
  * both switches on → `nav [data-part="primary"]` and `#blocking-modal` become
    `display: none`, palette unchanged.
* Negative tests, `npm run check`: deleting `--color-primarynext-plain` from the
  port fails with `declaration lost from baseline id 82:
  --color-primarynext-plain: #89b4fa !important`; adding an invented
  `--ctp-extra: @base !important` fails with `undeclared declaration added by
  the port`.

## Mechanism

```
src/sites/reddit.com/meta.json   ids [33, 75, 82], winner 82, two @var checkbox,
                                 profiles { 33: both switches on }
src/sites/reddit.com/style.less  10 sections: canvas, colour tokens (id 82's
                                 selector list + the 5 extra tokens), layout
                                 variables, square corners, components, surfaces,
                                 id 75's component details, scrollbars and
                                 markdown, two guarded opt-in blocks, font policy
```

* `baseline.ids` merges several styles for one domain; `baseline.winner` names
  the style whose value wins when they disagree (id 82: enabled, enabled by
  default upstream, and the only one with the full role mapping).
* `baseline.profiles` gives the fidelity pass per-baseline variable settings, so
  id 33's declarations are compared with both switches on — the guarded blocks
  are compiled, not assumed.
* `baseline.dropped` lists the eight conflicts the merge resolves deliberately
  (focus ring, placeholder colour, scrollbar colours, avatars, two selection
  declarations, comment hover, the hand-mixed `--ctp-comment-hover`), each with
  a reason; the check fails on any loss that no rule covers.
* `build/check.mjs` resolves `var(--rd-*|--ctp-*)` on both sides before the
  diff, so the port compares as colours instead of as text; a declaration
  present only in a non-winner style survives when the port carries the winner's
  value for the same selector group and property (or, for a token, for the same
  property anywhere); an addition must be in the baselines' union, the
  documented additions, or the font policy. The selector-scoped rule, added
  while scoping the TikTok merge (0003), now also covers two entries of
  `baseline.dropped` below — `::selection`'s `color: #ffffff` and the `html`
  `scrollbar-color` — which stay listed as documentation.
* The accent is wired to the tokens both baselines used a blue for: the
  primary/link/wordmark family, the logo, the search-bar gradient and the
  selection colour. `defaultAccent` is therefore `blue`, which reproduces the
  baselines' output exactly; mauve (the collection's usual default) is one
  dialog selection away.
* `@var checkbox` values arrive in Less as plain variables, so the two opt-in
  blocks are guarded mixins (`.minimal-layout() when (@minimalLayout = 1)`) —
  see [Writing UserCSS](https://github.com/openstyles/stylus/wiki/Writing-UserCSS).

## Alternatives considered

| Alternative | Why not |
| --- | --- |
| Keep three styles for the domain | The roadmap and the mission: one style per domain; ids 33 and 75 are disabled duplicates. |
| Port id 82 only | Would drop id 33's element-level surface rules (header, sidebars, posts, comments, menus) and id 75's logo, search-bar and carousel details. |
| Port id 33 only | id 82's 369-token role mapping is far broader than id 33's 36 tokens and its element rules. |
| Apply id 33's layout preferences unconditionally | They change Reddit's own layout (hidden nav entries, banner height, full-width feed, suppressed modals); the mission says preserve layout. |
| Drop id 33's layout preferences silently | The mission forbids silent removal; they are now switches, off by default. |
| Two styles (`reddit.com`, `old.reddit.com`) | One theme for one domain family; `match` covers `reddit.com`, `www.reddit.com` and `old.reddit.com`, and classic Reddit has no verified selectors to give its own style. |
| Keep the `--rd-*` / `--ctp-*` copies | Contradicts the single-source-of-truth rule the collection exists for. |
| Keep id 33's seven external font `@import`s | Runtime network fetch, and the collection's font policy is Maple Mono NF CN through `#lib.typography()`. |

## Verification

* `npm run build && npm run check` — green, 2 sites (`reddit.com`, `x.com`):
  metadata, checkbox `@var` validation, a 4-flavor × 2-accent × 2-switch-state
  compile matrix with no unresolved Less variable, and the per-baseline fidelity
  accounting above.
* Negative tests A and B (removed declaration, invented declaration) both fail
  as shown.
* Browser evidence above, from a throwaway page and a throwaway compile script
  that were deleted after the run (the committed harness is `build/check.mjs`).

## Limitations

* **No live reddit.com in this environment.** `curl` and headless Chromium both
  get HTTP 403 (`whoa there, pardner!`) for `old.reddit.com`, so no selector was
  re-measured here: the port is a declaration-level transcription of baselines
  that were measured against the logged-out Shreddit DOM in their own sessions.
  Authenticated Reddit (logged-in feed, chat, mod tools) has still not been
  inspected — by the baselines either.
* `old.reddit.com` is in `match`, but gets only what does not depend on
  Shreddit: page background and text colour, the square-corner reset, the
  markdown/table/`hr`/`blockquote` rules, the selection colour, the scrollbar
  colours and the font policy. Classic Reddit does not read Reddit's
  `--color-*` tokens, and id 82's candidate list for it stayed commented out as
  unverified, so no classic rules were invented.
* Fidelity is compared as a set of declarations: a declaration that survives in
  a different selector group is not detected, and neither are dropped at-rules
  (id 33's seven `@import`s, documented in the port header). Selector-level
  coverage is review, not machine-checked.
* The port fixes id 82's unterminated comment (`* /`), which had made the
  browser drop that whole rule. The port is therefore *more* effective than id
  82 there, by the size of one component rule (5 selectors).
* The two switches are exercised by the compile matrix and by the synthetic-page
  test, not against the real site.
* The port carries 497 `!important` declarations (counted in the generated
  artifact), inherited from id 82's
  "site injects styles after load" requirement; phase 4 re-checks them.

## Follow-ups

* Phase 4: `!important` review, square-corner policy per site, `dist/` publish
  and install URLs in `README.md`.
* Re-verify this port against a logged-in reddit.com session when one is
  available, and only then consider classic `old.reddit.com` selectors.
