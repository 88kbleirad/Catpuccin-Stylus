# 0011 — youtube.com migrated (consolidation batch 2)

Status: accepted (phase 9, batch 2). Supersedes the `youtube.com` rows of
`docs/audit/migration-coverage.md` for the pages it was measured on.

## Claim

The three YouTube styles of the export are one theme in three lineages: 80 and 79
agree on 1099 of 1101 `(selector, property)` keys, and 70 is an older copy whose
selectors predate YouTube's 2026 markup. One adapter carries 80 (the winner) and
79, drops nothing but two deliberate live-chat declarations, and is verified
against the live DOM on the home, results and watch pages in two flavors. Id 70 is
disposed as **superseded**, with its 722 absent keys measured, not merged.

## Evidence

* Baseline: ids **80** (enabled, 66 KiB, 92 rules, `@-moz-document
  regexp(...)`) and **79** (enabled, 57 KiB, 80 rules, `url-prefix`), the port
  declaring `baseline.ids = [80, 79]`, winner 80. Id **70** (disabled, 27 KiB,
  72 rules, no scope) stays out of `baseline.ids`; its disposition and the
  measured 722 keys absent from 80 are in
  `docs/audit/migration-inventory.json` under `groups["youtube.com"]`.
* `(selector, property)` diff against the winner (same analysis as decision 0003):
  79 — 1099 identical, 7 conflicts, **2 keys absent**:
  `yt-live-chat-paid-message-renderer|background-color` and
  `yt-live-chat-membership-item-renderer|background-color`, both
  `var(--ctp-base)`.
  70 — 124 identical, 28 conflicts, **722 absent** (874 keys). Its absent
  selectors are the classic vocabulary (`ytd-masthead #container`,
  `ytd-searchbox input#search`, `#search-icon-legacy`, `ytd-compact-video-renderer`,
  `ytd-commentbox #contenteditable-root`, `.yt-spec-button-shape-next*`, …), the
  set id 80's own header lists as dead after the markup change and replaces with
  `yt-searchbox`/`.ytSearchboxComponentInputBox`, `yt-lockup-view-model` and
  `button[class*="ytSpecButtonShapeNext"]`.
* What the theme has to override — read out of the live page, not assumed: the
  baseline's `--yt-spec-*` / `--ytd-searchbox-*` families no longer exist
  (0 of 907 custom properties across 17 stylesheets). YouTube paints through the
  three layers the port reproduces: `--yt-sys-color-baseline--*` (206 variables,
  light/dark), the hashed `--t<hex>` layer (136 variables), and
  `--yt-lightsource-*`, which JavaScript writes inline from the thumbnail palette.
* Live verification, `node tools/verify-live-rendered.mjs youtube.com <url>
  --flavor mocha,latte` over CDP on `https://www.youtube.com/`,
  `…/results?search_query=catppuccin` and `…/watch?v=dQw4w9WgXcQ`:
  * **190 of 190** custom properties the artifact declares with a readable value
    take over YouTube's own value on all three pages;
  * elements with a non-zero computed radius: home **188 → 0**, results
    **640 → 0**, watch **648 → 0**;
  * canvas `rgb(30, 30, 46)` (mocha) and `rgb(239, 241, 245)` (latte),
    `color-scheme` `dark`/`light`, body ink `rgb(205, 214, 244)` /
    `rgb(76, 79, 105)`;
  * a textual form control resolves to the shared stack in both flavors;
  * no collapse — visible elements 372 → 373 (home), 1388 → 2076 (results),
    866 → 3781 (watch), the last two because the page lazy-loads more content on
    the second render;
  * six screenshots and the per-variant token tables in
    `docs/evidence/youtube.com/live-rendered.json`.
* Fidelity: `npm run check` reports the port against ids 80 and 79 with one
  `baseline.dropped` entry (below) and four declared additions (the logical corner
  longhands `#lib.square-hard()` emits). Every other declaration of both styles is
  present in the compiled artifact, including 79's namespaced `:root` overrides.

## Mechanism

* **Tokens, not copies.** The baseline carried all 26 palette colours as
  `--ctp-*` custom properties. The port drops them; every value is a step from
  `src/lib/palette.less` (`@base`, `@surface0`, …), and the primary, link, chip,
  caret and selection colours follow `@accent` with `defaultAccent: "blue"` — the
  value the baseline hardcoded — so the default output is byte-identical and the
  accent switch changes the site.
* **The three YouTube colour layers**, each set on `html` with `!important`:
  the semantic `--yt-sys-color-baseline--*`/`--yt-ref-*`/`--yt-live-chat-*`
  families, the hashed `--t<hex>` family (inert, not broken, if YouTube rotates a
  hash), and the eight `--yt-lightsource-*` variables on `[use-custom-colors]`,
  which is what defeats the thumbnail-derived theme without touching a thumbnail.
* **Geometry and typography** come from the shared engines: the baseline's
  `:root:root` escalated reset becomes `#lib.square-hard()`, so the collection-wide
  `squareUI` switch governs it, and code and form values get `#lib.typography()`.
* **Live chat** is a separate document (`/live_chat`, `/live_chat_replay`) loaded
  in an `<iframe>`; parent-document CSS cannot reach into it, so the chat rules
  only apply because the adapter's scope covers the chat document's URL as well.
* **Scope**: `domain("youtube.com")` + `domain("www.youtube.com")`, which the
  adapter contract and `build/generic.mjs` (`coveredDomains()` reads the quoted
  value of each match token, and the generic fallback's guard refuses any domain an
  adapter covers) both understand.

## Alternatives considered

* **Merge id 70** (+722 keys). Rejected: it is disabled, it targets the classic
  markup id 80 measures as dead, and folding two selector vocabularies would ship
  hundreds of rules that cannot match the current DOM. Measured and recorded as
  `superseded`, the same treatment ids 62/81 got for x.com.
* **Merge 79's two live-chat backgrounds.** Rejected: id 80 keeps YouTube's
  price-tier background on Super Chat and membership items on purpose — that
  background is the information hierarchy — and paints message *rows* transparent
  so one message is not a band. The two declarations are therefore in
  `baseline.dropped` with that reason.
* **A `regexp("^https?://(www[.])?youtube[.]com/(?!embed)")` scope**, which the
  baseline author proposed: it keeps `/embed/` out. Rejected because
  `coveredDomains()` derives the covered set by reading the quoted value of a
  match token, so a `regexp()` scope would silently drop youtube.com from the
  generic-fallback guard. The cost of the accepted scope is stated under
  Limitations.
* **Keeping the baseline's hand-rolled `:root:root` radius reset**, as
  transcribed. Rejected: an unconditional reset makes the collection-wide
  `squareUI` switch inert (measured in decision 0003).
* **Mapping YouTube's own neutrals** (`#0f0f0f`, `#131313`, `#606060`, `#c6c6c6`)
  to palette steps. Rejected for now: they occur inside `rgba()` compositions and
  gradients where a palette step changes the emitted bytes, and the palette's
  nearest steps are not the same colour.

## Verification

```sh
npm run build && npm run check          # 9 sites; ids 80+79 accounted for, 1 drop, 4 additions
npm run test:adapter -- youtube.com     # 17 fixture checks × 2 flavors, static contract
npm run test:adapters                   # 230 checks over 9 adapters
npm run verify:architecture             # youtube.com: 93 rules, 2 scope tokens, 4 flavor outputs
npm run verify:square                   # the reset comes from the engine, the switch governs it
npm run verify:typography               # font-family is the only difference between the switch states
npm run verify:compatibility -- --write # the documented table follows meta.json
npm run verify:live:rendered -- youtube.com https://www.youtube.com/ \
  --flavor mocha,latte --wait ytd-rich-grid-renderer --label home
npm run verify:live:rendered -- youtube.com 'https://www.youtube.com/results?search_query=catppuccin' \
  --flavor mocha,latte --wait ytd-video-renderer --label results
npm run verify:live:rendered -- youtube.com 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' \
  --flavor mocha,latte --wait ytd-watch-metadata --label watch
npm run migration:report -- --write && npm run audit:gate
npm run lint && npm run release:check
```

Two defects surfaced by this port and fixed in the tools rather than worked
around in the adapter:

* `tools/port-baseline.mjs` found palette copies only at the start of a line and
  removed the whole line when it dropped one, so a style that packs several copies
  onto one line lost the siblings and kept 235 references to custom properties it
  no longer defined. The match is now position-independent and removes only the
  declaration (verified: a fresh transcription of id 80 drops all 26 copies and
  leaves no `var(--ctp-*)`).
* `tools/verify-live-rendered.mjs` sampled `input:not([type="hidden"])`, which on
  YouTube is the hidden `<input type="file">` of the search box, and asserted the
  shared font stack on it. The probe now samples textual controls only; that
  control keeps the UA font by policy. The tool also takes `--label <prefix>` and
  records the measured `url` per variant, so one adapter can ship evidence for
  several pages instead of overwriting the same labels.

## Limitations

* **Not measured live**: the live-chat selector group (needs an active stream) and
  the Shorts player surfaces (needs a signed-in feed). Both are carried from the
  baseline's own measurements; the adapter still ships `supported`, the state the
  other adapters carry with their unmeasured surfaces named in a `statusNote`
  (tiktok.com's logged-in surfaces, github.com's signed-in pages).
* **The height assertion is vacuous on YouTube**: the gate measures
  `document.body.scrollHeight`, which is 0 on YouTube (the app scrolls inside
  `ytd-app`, not the body), so "page height moves" cannot fail here. The collapse
  and visible-element counts still ran.
* **The accepted scope is wider than the baseline's**: `domain("youtube.com")`
  also matches `music.`, `studio.` and `m.youtube.com`, and it no longer excludes
  `/embed/` (the baseline's `url-prefix` fix covered `/embed/` too). On those
  hosts only the `html`/`body` canvas rules match, since their component elements
  are not `ytd-*`; the video player itself is untouched on every host.
* **~38 chapter chips** of a search-result excerpt keep the colour JavaScript
  computes inside a closed shadow root; only the inheritable
  `--ytd-macro-markers-list-item-*` variables are reachable.
* **Super Chat / Super Sticker** keep YouTube's price-tier backgrounds on purpose;
  only their text colour is set.
* **Hashed `--t<hex>` variables** whose role the baseline could not name keep the
  literal step the baseline mapped (blue, not the accent); they are inert if
  YouTube rotates a hash.
* The player (`--ytp-*`, `#movie_player`), captions (`--yt-caption-*`), thumbnails,
  avatars, emoji and video pixels are untouched by construction — no rule in the
  adapter names them.

## Follow-up (batch 3): the three validation gaps reviewed

* **Scroll-container measurement — fixed.** The gate read
  `document.body.scrollHeight`, which is 0 on YouTube: the app scrolls in `html`
  (2,847 px on the watch page while `body` reported 0), so the height comparison
  could not fail and never did. It now reads `document.scrollingElement` (with the
  document and body as fallbacks), records which element it measured and the
  deepest inner scroller, and takes the unthemed reading on the *same page load*,
  after the rendered element count stops moving. Re-measured, mocha and latte:
  home 1,000 → 1,000, results 7,612 → 7,612, watch 4,658 → 4,658 px, radii
  188/1,102/1,047 → 0, 190/190 tokens taken over; TikTok (which also reported one
  viewport, 1,000 → 1,000) is re-measured in the same run: radii 78 → 0 with the
  switches on and 58–76 unchanged with them off.
* **Overly broad scope — measured, kept.** `domain("youtube.com")` also covers
  `music.`, `studio.` and `m.youtube.com`. Measured on `https://music.youtube.com/`
  (behind a consent interstitial that the gate now dismisses, and showing YouTube
  Music's own deprecation notice to this browser): the canvas and ink of the flavor
  apply, radii 1 → 0 and the page height does not move, but nothing else matches,
  because YouTube Music's components are `ytmusic-*`, not `ytd-*`. The adapter is
  therefore left on the broad domain scope — narrower `url-prefix` scopes would
  drop the domain from the generic fallback's guard, which reads the quoted value
  of each match token (`build/generic.mjs > coveredDomains`). `studio.youtube.com`
  redirects to a sign-in wall and stays unmeasured.
* **Generic-fallback guard — verified.** `npm run verify:generic` passes: the
  fallback refuses every domain an adapter covers, `youtube.com` among them, so the
  broad scope does not open a second, weaker style on the same host.
