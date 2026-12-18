# Catpuccin-Stylus

Catppuccin UserCSS collection for the [Stylus](https://github.com/openstyles/stylus)
browser extension: all four official flavors (Latte, Frappé, Macchiato, Mocha —
Mocha by default), zero border radius, and Maple Mono NF CN on code and
form-value text surfaces, for the four websites listed below.

`src/` is the single source of truth; every installable file in `dist/` is
generated from it (`npm run build`). Do not edit `dist/` by hand.

## Native Linux candidate

A separate native Firefox channel provides terminal theme selection and browser chrome
configuration without replacing Stylus. Native version **0.2.0** is signed through
Mozilla's **unlisted** AMO channel and published from tag `native-v0.2.0` (GitHub Release);
signed permanent installation is verified on Firefox 162.0.1 and 128.0esr. The add-on is
not publicly listed on AMO and signed upgrade is not verified yet.
See [native installation, upgrade and rollback](docs/native/release.md) for archive
verification, prerequisites, the initial Firefox restart, permissions, diagnostics and
compatibility limits. Linux arm64 cross-compilation is not runtime verification;
authenticated surfaces remain NOT VERIFIED. Use one theme engine per domain when
assessing native behavior.

## Requirements

* **Stylus** — the extension that hosts the styles. The browser gates run it from
  a pinned release (2.4.19, checksum in `tools/verify-install.mjs`).
* **Maple Mono NF CN**, installed locally, if the typography switch is to paint
  anything: the font is **not** bundled and nothing is fetched at runtime. Install
  instructions per platform are in [docs/design/typography.md](docs/design/typography.md)
  §9. Without it the stack falls back to a system monospace.
* **Chromium on `PATH`** (or set `CHROME`) for browser gates. The Linux
  `verify:typography` and `test:validate` gates require Fontconfig, Maple Mono NF CN
  Regular, Bold and Italic and fallback fonts. See [test setup](docs/design/typography.md#8-validation).
  Live and installation gates also need network access.
* **Node 22 or newer** to develop: the build and every gate are Node ESM
  (`package.json`), and the browser tools drive Chrome over CDP with the global
  `WebSocket` (`tools/lib/cdp.mjs`). `less` and `postcss` are the only
  dependencies.

## Install

Paste the URL of an artifact into the address bar, or open it as a link; Stylus
shows its install page. The unified artifact supersedes the per-site ones: for a
given website, install one or the other, never both.

```
# one UserCSS for every supported website
https://raw.githubusercontent.com/88kbleirad/Catpuccin-Stylus/main/dist/catppuccin.user.css

# one per website, <slug>.user.less — every row of "Supported websites" names its file
https://raw.githubusercontent.com/88kbleirad/Catpuccin-Stylus/main/dist/x.com.user.less
https://raw.githubusercontent.com/88kbleirad/Catpuccin-Stylus/main/dist/reddit.com.user.less
https://raw.githubusercontent.com/88kbleirad/Catpuccin-Stylus/main/dist/senglish.net.user.less
https://raw.githubusercontent.com/88kbleirad/Catpuccin-Stylus/main/dist/tiktok.com.user.less
https://raw.githubusercontent.com/88kbleirad/Catpuccin-Stylus/main/dist/news.ycombinator.com.user.less
https://raw.githubusercontent.com/88kbleirad/Catpuccin-Stylus/main/dist/dictionary.cambridge.org.user.less
https://raw.githubusercontent.com/88kbleirad/Catpuccin-Stylus/main/dist/github.com.user.less
https://raw.githubusercontent.com/88kbleirad/Catpuccin-Stylus/main/dist/gemini.google.com.user.less
https://raw.githubusercontent.com/88kbleirad/Catpuccin-Stylus/main/dist/web.telegram.org.user.less
https://raw.githubusercontent.com/88kbleirad/Catpuccin-Stylus/main/dist/vietnamlinuxfamily.net.user.less
https://raw.githubusercontent.com/88kbleirad/Catpuccin-Stylus/main/dist/youtube.com.user.less

# the whole collection as a Stylus export: import once from the manager
https://raw.githubusercontent.com/88kbleirad/Catpuccin-Stylus/main/dist/stylus-backup.json
```

The `experimental` adapters (`chatgpt.com`, `claude.ai`, `facebook.com`,
`mail.google.com`, `chat.google.com`, `meet.google.com`) are built but not
published: `npm run build` writes them to `experimental/` and nothing else, so a
reader who wants one builds the repository and installs
`experimental/<slug>.user.less` (or `experimental/catppuccin-experimental.user.css`
for all six). They carry `experimental/…` update URLs and the gate
`npm run verify:install --experimental` verifies that channel
([docs/design/decisions/0013-experimental-distribution.md](docs/design/decisions/0013-experimental-distribution.md)).

`dist/stylus-backup.json` is a Stylus export, so the manager's **Import** button
restores every style and its settings in one step (format and provenance:
[docs/distribution.md](docs/distribution.md)). The unified artifact installs as
**Catppuccin for the Web** (`@namespace github.com/88kbleirad/Catpuccin-Stylus`).

After installing, the style themes its website with the defaults in the table
below. Open the style's **Configure** dialog in the Stylus manager (the gear
button next to the style) to change the flavor, the accent and the switches.

## Configuration

| option | values | default | applies to |
| --- | --- | --- | --- |
| `flavor` | latte, frappe, macchiato, mocha | mocha | every artifact |
| `accentColor` | the 15 Catppuccin accents (rosewater … subtext0) | blue, except x.com: mauve | every artifact |
| `squareUI` | on / off | on | every artifact |
| `typography` | on / off | on | every artifact |
| `minimalLayout` / `hideOverlays` | on / off | off | `dist/reddit.com.user.less` |
| `redditMinimalLayout` / `redditHideOverlays` | on / off | off | `dist/catppuccin.user.css` |

* `squareUI` zeroes the radius of the site's own radius tokens and of the
  components it can reach; `typography` sets the font on `code`, `pre`, `kbd`,
  `samp` and form-value surfaces. Both are described in
  [docs/design/square-ui.md](docs/design/square-ui.md) and
  [docs/design/typography.md](docs/design/typography.md).
* The unified artifact carries one metadata block for all four websites, so an
  adapter's own switches are namespaced with its site (`minimalLayout` →
  `redditMinimalLayout`; `build/distribution.mjs`).
* One accent can be preselected only, and the ports disagree: the baselines for
  reddit.com, senglish.net and tiktok.com hardcode blue, x.com hardcodes mauve.
  The unified artifact therefore preselects **blue**, while
  `dist/x.com.user.less` preselects **mauve** (`src/sites/x.com/meta.json`).
* Stylus keeps configuration per installed style and has no cross-style
  mechanism, so a flavor change is one dialog per style, not a global setting
  (decision [0006](docs/design/decisions/0006-shared-configuration.md)).

## Update, uninstall and rollback

* **Update** — every artifact carries `@updateURL` and `@downloadURL` pointing at
  its own raw file, so the manager's update check finds new versions. It polls on
  the interval in its own options — 24 hours in the extension's recorded
  preferences, `updateInterval` in
  [docs/evidence/install/stylus-export.json](docs/evidence/install/stylus-export.json)
  — and offers a manual check in the manager.
* **Uninstall** — delete the style in the Stylus manager. Deleting a backup
  import means deleting the styles it created, one by one.
* **Rollback** — re-import an older `dist/stylus-backup.json` (or the older
  single artifact) from the [releases](https://github.com/88kbleirad/Catpuccin-Stylus/releases)
  page. A style's identity is its `@name` + `@namespace`, which `build/check.mjs`
  keeps unique across artifacts; if the manager ends up holding both an old and a
  new copy, delete the one you do not want.
* **Do not enable both** the unified artifact and a per-site artifact for the
  same website: they are the same theme, and the second one wins wherever both
  declare a property.

## Supported websites

Each website also carries a compatibility state — what has actually been verified
— defined and listed in
[docs/maintenance/compatibility.md](docs/maintenance/compatibility.md):

| website | domains | artifact | switches | state | verification |
| --- | --- | --- | --- | --- | --- |
| dictionary.cambridge.org | `dictionary.cambridge.org` | `dist/dictionary.cambridge.org.user.less` | — | supported | **live-verified** by `npm run verify:live`: [docs/evidence/dictionary.cambridge.org/live-report.json](docs/evidence/dictionary.cambridge.org/live-report.json) — 51 → 0 rounded elements, height 4712 → 4712 px, both flavors |
| github.com | `github.com` | `dist/github.com.user.less` | — | supported | **live-verified** by `npm run verify:live`: [docs/evidence/github.com/live-report.json](docs/evidence/github.com/live-report.json) — 152 → 0 rounded elements, height 13135 → 13187 px, both flavors |
| vietnamlinuxfamily.net | `vietnamlinuxfamily.net` | `dist/vietnamlinuxfamily.net.user.less` | — | supported | **live-verified** by `npm run verify:live`: [docs/evidence/vietnamlinuxfamily.net/live-report.json](docs/evidence/vietnamlinuxfamily.net/live-report.json) — 246 → 0 rounded elements, height unchanged, both flavors |
| news.ycombinator.com | `news.ycombinator.com` | `dist/news.ycombinator.com.user.less` | — | supported | **live-verified** by `npm run verify:live`: [docs/evidence/news.ycombinator.com/live-report.json](docs/evidence/news.ycombinator.com/live-report.json) — page height 1465 → 1468 px, mocha and latte; the port has no baseline in the migration export, so `npm run check` compares it against nothing ([compatibility](docs/maintenance/compatibility.md)) |
| x.com | `x.com`, `twitter.com` | `dist/x.com.user.less` | — | supported | **live-verified** by `npm run verify:live:rendered`: [docs/evidence/x.com/live-rendered.json](docs/evidence/x.com/live-rendered.json) — the logged-out landing page and the login flow: 92/92 custom properties the page defines take over, 13/12 rounded elements go to 0 (12 stay 12 with the switches off), mocha and latte paint the canvas and ink, height unchanged. The signed-in surfaces are unmeasured; the gate needs `--user-agent` because x.com answers the headless Chromium agent with HTTP 403 ([docs/design/decisions/0012-x-consolidation.md](docs/design/decisions/0012-x-consolidation.md)) |
| reddit.com | `reddit.com`, `www.reddit.com`, `old.reddit.com` | `dist/reddit.com.user.less` | `minimalLayout`, `hideOverlays` | partial | **not live-verified** — reddit.com answers HTTP 403 to `curl` and headless Chromium here; port of baseline ids 33/75/82 ([docs/design/decisions/0002-reddit.md](docs/design/decisions/0002-reddit.md)) |
| gemini.google.com | `gemini.google.com` | `dist/gemini.google.com.user.less` | — | partial | **partly live-verified** by `npm run verify:live:rendered`: [docs/evidence/gemini.google.com/live-rendered.json](docs/evidence/gemini.google.com/live-rendered.json) — the logged-out app shell: 459/459 custom properties the page itself defines take over, 67 (mocha) and 97 (latte) rounded elements go to 0, height unchanged; the conversation surfaces need an account and are unmeasured ([docs/design/decisions/0016-gemini.md](docs/design/decisions/0016-gemini.md)) |
| web.telegram.org | `web.telegram.org` | `dist/web.telegram.org.user.less` | — | partial | **partly live-verified** by `npm run verify:live:rendered`: [docs/evidence/web.telegram.org/live-rendered.json](docs/evidence/web.telegram.org/live-rendered.json) — `/a` 69/69 custom properties the page itself defines take over, 4 rounded elements → 0; `/k` and `/z` use an independent token family the port does not carry, so only the engine rules apply there; the chat surfaces need an account ([docs/design/decisions/0017-telegram.md](docs/design/decisions/0017-telegram.md)) |
| chatgpt.com | `chatgpt.com` | `experimental/chatgpt.com.user.less` | — | experimental | **the reachable shell is live-verified, the app is not** — [docs/evidence/chatgpt.com/live-rendered.json](docs/evidence/chatgpt.com/live-rendered.json): on the logged-out home in mocha and latte the flavor's canvas and ink paint `html`/`body`, the 83–84 rounded elements go to 0 and the height is unchanged, while baseline id 57's vocabulary is measurably gone (0 of 213 token names; 122 of its 136 selector parts match nothing — [docs/evidence/chatgpt.com/live-probe.json](docs/evidence/chatgpt.com/live-probe.json)), so the port paints the live build's stable hooks and stays outside the release set until the authenticated app can be measured ([docs/design/decisions/0020-chatgpt-recovery.md](docs/design/decisions/0020-chatgpt-recovery.md)) |
| claude.ai | `claude.ai`, `claude.com` | `experimental/claude.ai.user.less` | — | experimental | **implementation coverage only** — claude.ai answers HTTP 403 with a Cloudflare challenge and claude.com declares none of the baseline's 748 token names; `npm run check` accounts for every declaration and the fixture proves the rules ([docs/design/decisions/0015-claude.md](docs/design/decisions/0015-claude.md)) |
| facebook.com | `facebook.com`, `www.facebook.com`, `messenger.com` | `experimental/facebook.com.user.less` | — | experimental | **implementation coverage only** — the log-in pages render but declare 3 and 0 custom properties, none of the baselines' 548/538 names (`curl` answers HTTP 400); `npm run check` accounts for every declaration of ids 30 (winner) and 69 and the consolidation report dispositions each of the 1909 declarations ([docs/design/decisions/0018-facebook.md](docs/design/decisions/0018-facebook.md)) |
| mail.google.com | `mail.google.com`, `gmail.google.com` | `experimental/mail.google.com.user.less` | — | experimental | **implementation coverage only** — redirects to the Google sign-in, whose page declares 10 `--mdc-linear-progress-*` properties and none of the baselines' 192 names; carries id 76 (winner) plus the mail-scoped declarations of 63 and 87 ([docs/design/decisions/0019-gmail.md](docs/design/decisions/0019-gmail.md)) |
| chat.google.com | `chat.google.com` | `experimental/chat.google.com.user.less` | — | experimental | **implementation coverage only** — redirects to the Workspace marketing page (21 `--gws-*` properties, none of the baselines' 192 names); carries the chat-scoped declarations of 63 and 87 ([docs/design/decisions/0019-gmail.md](docs/design/decisions/0019-gmail.md)) |
| meet.google.com | `meet.google.com` | `experimental/meet.google.com.user.less` | — | experimental | **implementation coverage only** — redirects to the Workspace marketing page (none of the baseline's 123 names); carries the meet-scoped declarations of 87 ([docs/design/decisions/0019-gmail.md](docs/design/decisions/0019-gmail.md)) |
| senglish.net | `senglish.net`, `www.senglish.net` | `dist/senglish.net.user.less` | — | supported | **live-verified** by `npm run verify:live`: [docs/evidence/senglish.net/live-report.json](docs/evidence/senglish.net/live-report.json) — 99 → 0 rounded elements, page height 13637 → 13637 px, both flavors ([docs/design/decisions/0010-senglish.md](docs/design/decisions/0010-senglish.md)) |
| tiktok.com | `tiktok.com`, `www.tiktok.com` | `dist/tiktok.com.user.less` | — | supported | **live-verified** by `npm run verify:live:rendered`: [docs/evidence/tiktok.com/live-rendered.json](docs/evidence/tiktok.com/live-rendered.json) — 8 variants: 36 elements with a radius go to 0 with the switches on and back to 52–53 with them off, and all 174 custom properties the artifact declares take over the site's own values ([docs/design/decisions/0003-tiktok-scoping.md](docs/design/decisions/0003-tiktok-scoping.md)) |
| youtube.com | `youtube.com`, `www.youtube.com` | `dist/youtube.com.user.less` | — | supported | **live-verified** by `npm run verify:live:rendered`: [docs/evidence/youtube.com/live-rendered.json](docs/evidence/youtube.com/live-rendered.json) — home, results and watch pages in mocha and latte: 190/190 declared custom properties take over YouTube's own values and 188/640/648 rounded elements go to 0; the live-chat and Shorts surfaces were not measured ([docs/design/decisions/0011-youtube.md](docs/design/decisions/0011-youtube.md)) |

The unified artifact `dist/catppuccin.user.css` ships every `supported` and
`partial` adapter with exactly these scopes — one `@-moz-document` block per
adapter; `experimental/catppuccin-experimental.user.css` is the same file for the
`experimental` ones, which the release artifact never carries
([docs/design/decisions/0013-experimental-distribution.md](docs/design/decisions/0013-experimental-distribution.md)).

## Screenshots

All from real browser runs recorded in `docs/evidence/`.

| screenshot | what it shows |
| --- | --- |
| [tiktok.com, switches on](docs/evidence/tiktok.com/live-rendered-mocha-blue-sw1.png) | `npm run verify:live:rendered` on `https://www.tiktok.com/`, mocha/blue, square and typography switches on |
| [tiktok.com, switches off](docs/evidence/tiktok.com/live-rendered-mocha-blue-sw0.png) | the same run and flavor with both switches off: the site's own radii return |
| [tiktok.com, latte](docs/evidence/tiktok.com/live-rendered-latte-blue-sw1.png) | the same gate with flavor latte, switches on |
| [youtube.com after, mocha](docs/evidence/youtube.com/live-rendered-home-mocha-blue-sw1.png) | `npm run verify:live:rendered` on `https://www.youtube.com/`, mocha |
| [youtube.com after, latte](docs/evidence/youtube.com/live-rendered-home-latte-blue-sw1.png) | the same gate on the home page, latte |
| [youtube.com watch page, mocha](docs/evidence/youtube.com/live-rendered-watch-mocha-blue-sw1.png) | the same gate on `https://www.youtube.com/watch?v=dQw4w9WgXcQ`, mocha |
| [youtube.com results page, mocha](docs/evidence/youtube.com/live-rendered-results-mocha-blue-sw1.png) | the same gate on `https://www.youtube.com/results?search_query=catppuccin`, mocha |
| [x.com landing page, mocha](docs/evidence/x.com/live-rendered-root-mocha-mauve-sw1.png) | `npm run verify:live:rendered` on `https://x.com/`, mocha |
| [x.com landing page, latte](docs/evidence/x.com/live-rendered-root-latte-mauve-sw1.png) | the same gate, flavor latte |
| [x.com login flow, mocha](docs/evidence/x.com/live-rendered-login-mocha-mauve-sw1.png) | the same gate on `https://x.com/i/flow/login`, mocha |
| [x.com login flow, switches off](docs/evidence/x.com/live-rendered-login-switches-off-mocha-mauve-sw0.png) | the same page with `squareUI` and `typography` off: X's own radii and font return |
| [chatgpt.com home, mocha](docs/evidence/chatgpt.com/live-rendered-home-mocha-mauve-sw1.png) | `npm run verify:live:rendered` on `https://chatgpt.com/` (the logged-out shell), mocha/mauve |
| [chatgpt.com home, latte](docs/evidence/chatgpt.com/live-rendered-home-latte-mauve-sw1.png) | the same gate, flavor latte |
| [senglish.net before](docs/evidence/senglish.net/senglish.net-before.png) | `npm run verify:live`, `https://senglish.net/` with no style injected |
| [senglish.net after, mocha](docs/evidence/senglish.net/senglish.net-after-mocha.png) | the same gate with the compiled artifact, flavor mocha |
| [senglish.net after, latte](docs/evidence/senglish.net/senglish.net-after-latte.png) | the same gate, flavor latte |
| [news.ycombinator.com before](docs/evidence/news.ycombinator.com/news.ycombinator.com-before.png) | `npm run verify:live`, `https://news.ycombinator.com/` with no style injected |
| [news.ycombinator.com after, mocha](docs/evidence/news.ycombinator.com/news.ycombinator.com-after-mocha.png) | the same gate with the compiled artifact, flavor mocha |
| [dictionary.cambridge.org after, mocha](docs/evidence/dictionary.cambridge.org/dictionary.cambridge.org-after-mocha.png) | `npm run verify:live`, `https://dictionary.cambridge.org/`, flavor mocha |
| [github.com after, mocha](docs/evidence/github.com/github.com-after-mocha.png) | the same gate on `https://github.com/`, flavor mocha |
| [vietnamlinuxfamily.net after, mocha](docs/evidence/vietnamlinuxfamily.net/vietnamlinuxfamily.net-after-mocha.png) | the same gate on `https://vietnamlinuxfamily.net/`, flavor mocha |
| [Stylus install page](docs/evidence/install/url/installer-page.png) | `npm run verify:install`: the pinned Stylus build offering to install `dist/catppuccin.user.css` |
| [Stylus manager](docs/evidence/install/url/manager.png) | the same gate after the install: the style in the manager |
| [Configure dialog](docs/evidence/install/url/configure-latte.png) | the same gate: flavor set to Latte in the style's Configure dialog |
| [update offered](docs/evidence/install/url/update-available.png) | the same gate: the manager offering the update from `@updateURL` |

The install gate's measurements, its remaining screenshots and the outcome of
that run are in [docs/evidence/install/url-report.json](docs/evidence/install/url-report.json);
the 8 rendered variants with their token tables are in
[docs/evidence/tiktok.com/live-rendered.json](docs/evidence/tiktok.com/live-rendered.json).

## Known limitations

* **reddit.com is not live-verified here.** The reddit port is a declaration-level
  transcription of baselines measured against the logged-out Shreddit DOM
  elsewhere (reddit.com answers HTTP 403 to `curl` and headless Chromium in this
  environment —
  [docs/design/decisions/0002-reddit.md](docs/design/decisions/0002-reddit.md)).
  x.com was in the same position until batch 3 traced its HTTP 403 to the browser's
  user agent: with a desktop agent the adapter is measured live, the port now
  declares all four of its baseline styles and `npm run check` accounts for every
  declaration of each
  ([docs/design/decisions/0012-x-consolidation.md](docs/design/decisions/0012-x-consolidation.md)).
* **Six adapters ship outside the release set.** `chatgpt.com` is the one whose
  reachable shell *is* measured (canvas and ink, 83–84 → 0 rounded elements, height
  unchanged in mocha and latte) but whose signed-in app is not, so the element and
  role hooks it paints there are unverified and the adapter stays `experimental`
  ([docs/design/decisions/0020-chatgpt-recovery.md](docs/design/decisions/0020-chatgpt-recovery.md));
  the other five are implementation coverage only — `claude.ai` (HTTP 403 with a challenge;
  the `claude.com` marketing site declares none of the baseline's 748 names),
  `facebook.com`/`messenger.com` (0 of 548/538 names on the log-in pages),
  `mail.google.com` (0 of 192, behind the Google sign-in) and `chat.google.com` /
  `meet.google.com` (0 of 192/123, redirected to the marketing pages) are built
  into `experimental/` and never into `dist/`, so nothing unverified reaches a
  reader who installs the release artifact
  ([0013](docs/design/decisions/0013-experimental-distribution.md),
  [0014](docs/design/decisions/0014-chatgpt.md),
  [0020](docs/design/decisions/0020-chatgpt-recovery.md),
  [0015](docs/design/decisions/0015-claude.md),
  [0018](docs/design/decisions/0018-facebook.md),
  [0019](docs/design/decisions/0019-gmail.md)).
* **gemini.google.com drops the site's icon-font declarations.** The baseline's
  Material Symbols `@import` and its five `font-family` stacks are not carried (an
  installed style never fetches a URL at runtime, and the typography engine owns
  fonts), so a ligature icon whose family Gemini's own bundle does not name renders
  its glyph text
  ([0016](docs/design/decisions/0016-gemini.md)).
* **No authenticated page was inspected for any website** (R-11). Reddit and
  TikTok measurements are the logged-out pages, so logged-in surfaces (mod tools,
  upload, inbox, profile editing) may use selectors the ports do not name
  ([docs/design/decisions/0002-reddit.md](docs/design/decisions/0002-reddit.md),
  [0003](docs/design/decisions/0003-tiktok-scoping.md)); senglish.net was verified
  on its public landing page only ([0010](docs/design/decisions/0010-senglish.md));
  x.com on the landing page and the login flow, with the timeline, composer, DMs
  and notifications named as unmeasured
  ([0012](docs/design/decisions/0012-x-consolidation.md)).
* **tiktok.com's hand-mixed tints do not follow the accent.** Only the four role
  tokens the baseline painted blue are wired to `accentColor`; 42 alpha hexes,
  five primary shades and the Semi layer's `rgba()` tints stay blue-tinted when
  mauve is selected ([0003](docs/design/decisions/0003-tiktok-scoping.md)).
* **tiktok.com carries declarations written against an earlier DOM revision**
  (ids 32/72's folded rules); the live run only proves they do not break the
  current feed ([0003](docs/design/decisions/0003-tiktok-scoping.md)).
* **`squareUI` cannot reach everything**: an id-selector `!important` radius rule
  wins, and geometry painted inside a canvas, an SVG sprite or a closed shadow
  root is untouched; `::backdrop`/`::marker` and the Firefox-only pseudo-elements
  are out of scope. Circular *identity imagery* is the documented exception
  ([docs/design/square-ui.md](docs/design/square-ui.md) §5), though the
  `reddit.com` and `tiktok.com` adapters square avatars deliberately and record
  the `border-radius: 50%` rule as a dropped declaration
  ([src/sites/reddit.com/meta.json](src/sites/reddit.com/meta.json),
  [src/sites/tiktok.com/meta.json](src/sites/tiktok.com/meta.json)); the pinned
  limits are listed in §9 of the same document.
* **`typography` reaches text surfaces only**: prose, `select`, rich-text editors
  and icon fonts keep the site's own font; a site rule with `!important` on a text
  surface wins. Maple Mono has no Hangul and no emoji, so those are painted by the
  operating system's fallback, and an undeclared `line-height: normal` follows the
  font's taller metrics ([docs/design/typography.md](docs/design/typography.md)
  §5, §10).
* **`themeMode: "auto"` adapters cannot join the unified artifact**, which carries
  one flavor variable; such a site would need its own style with
  `lightFlavor`/`darkFlavor` (`build/distribution.mjs`,
  [0006](docs/design/decisions/0006-shared-configuration.md)). No shipped adapter
  uses that mode yet.
* **Configuration is per installed style**: Stylus has no cross-style mechanism,
  so a flavor change is one Configure dialog per style, not a global setting
  ([0006](docs/design/decisions/0006-shared-configuration.md)).
* **Some secondary and status colours miss WCAG AA in the light flavors** (for
  example `success` text on a raised surface, 2.17:1 in Latte). They are recorded,
  not adjusted: the mission requires the official palette values
  ([docs/testing/validation-report.md](docs/testing/validation-report.md) §4).
* **The Stylus validation matrix uses Chromium for computed values, geometry and
  contrast** ([docs/testing/validation-report.md](docs/testing/validation-report.md) §1).
  The separate native channel has scoped real-Firefox evidence documented in its
  [compatibility and installation guide](docs/native/release.md).

## Maintenance

| document | what it covers |
| --- | --- |
| [docs/design/adding-a-website.md](docs/design/adding-a-website.md) | the adapter workflow end to end: metadata, tokens, fixture and expectations, live evidence, state, distribution |
| [docs/maintenance/compatibility.md](docs/maintenance/compatibility.md) | what `supported`, `partial`, `experimental` and `unsupported` mean, and the current state of every website |
| [docs/maintenance/upstream.md](docs/maintenance/upstream.md) | how a change to a live website is detected (snapshot + audit + weekly workflow) and how to act on a finding |
| [docs/maintenance/dom-evidence.md](docs/maintenance/dom-evidence.md) | how to report a bug on an authenticated page with a sanitized DOM snippet |
| [docs/design/generic-fallback.md](docs/design/generic-fallback.md) | the evaluated (and rejected as a default) generic fallback for domains without an adapter |
| [docs/release-checklist.md](docs/release-checklist.md) | the ordered release procedure |

## License and attribution

* This project: MIT ([LICENSE](LICENSE)).
* Palette values: [catppuccin/catppuccin](https://github.com/catppuccin/catppuccin),
  MIT.
* Font: [Maple Mono](https://github.com/subframe7536/maple-font) (subframe7536),
  OFL-1.1 — not bundled and not redistributed here; install it yourself
  ([docs/design/typography.md](docs/design/typography.md) §9).
* [Stylus](https://github.com/openstyles/stylus) itself is GPL-3.0 and is used
  only as the host of the styles and of the install acceptance gate; nothing from
  it is redistributed in `dist/`.
* The ports derive from the user's own Stylus export, `stylus-2026-12-11-12-58.json`
  (the migration baseline; see [docs/roadmap.md](docs/roadmap.md)).

## Development

```sh
npm ci
npm run build
npm run check
```

| gate | proves |
| --- | --- |
| `npm run lint` | the Node sources parse, every JSON file parses, each `meta.json` satisfies the adapter contract, and every relative link in `docs/` resolves |
| `npm run build` | regenerates `dist/` (the release set: per-site artifacts, the unified UserCSS, the Stylus backup and `dist/SHA256SUMS`) and `experimental/` (the same three files for the `experimental` adapters; `dist/` never carries one) |
| `npm run check` | metadata and `@var` validity, a 4-flavor × 2-accent × 2-switch-state compile matrix, no declaration lost from the baseline ports, each artifact directory matching its adapter set, a deterministic rebuild |
| `npm run verify:architecture` | one scope block per artifact equal to its `match`, no shared scope token, no cross-adapter rules, and one flavor/accent selection reaching every adapter |
| `npm run verify:palette` | 4 flavors × 15 accents resolve every semantic role to the palette value, per `color-scheme` |
| `npm run verify:square` | flipping `squareUI` changes radius declarations only, the components are square in Chromium with identical geometry and hit-testing, and the documented exceptions still hold |
| `npm run verify:typography` | flipping `typography` changes `font-family` only, the stack's families and fallbacks are in order, and functional surfaces are untouched — with the font installed *and* hidden |
| `npm run verify:live -- <slug> <url>` | a real static page measured before and after injection: tokens, radius, typography, height, screenshots (`senglish.net`) |
| `npm run verify:live:rendered -- <slug> <url>` | the same measurements over CDP on a JavaScript-rendered site, on the same page load it compares against (`x.com`, `youtube.com`, `tiktok.com`); `--user-agent` for a site that refuses the headless agent, `--dismiss` for a consent wall, `--min-elements` for a legitimately sparse page |
| `npm run test:adapters` (`test:adapter -- <slug>`) | one adapter at a time: its own fixture (`src/sites/<slug>/tests/`) in Chromium for every flavor, plus the static rule that an adapter never restates a palette value and never sets `font-family` |
| `npm run verify:compatibility` | the compatibility table in `docs/maintenance/compatibility.md` matches every adapter's declared state |
| `npm run verify:repo-identity` | every published URL names the repository that git (or `GITHUB_REPOSITORY` in CI) says this is: the constants of `build/repo.mjs`, the sources, the documentation and each artifact's `@namespace`/`@homepageURL`/`@supportURL`/`@updateURL`/`@downloadURL` — `--online` also probes the endpoints and separates the paths that are reachable today from the ones a push publishes ([0021](docs/design/decisions/0021-repository-identity.md)) |
| `npm run verify:evidence-privacy` | every screenshot in the repository and its PNG metadata, read back with zbar: no machine-readable payload may carry a credential, and a file recorded in `docs/evidence/redactions.json` must not decode its payload again ([0022](docs/design/decisions/0022-evidence-privacy.md)) |
| `npm run upstream:snapshot` / `upstream:audit` | fetch each live page and its stylesheets, then compare the adapters with the committed snapshot: obsolete tokens (hard), markers no longer present (soft) — [docs/maintenance/upstream.md](docs/maintenance/upstream.md) |
| `npm run verify:generic` | the experimental generic fallback: it refuses every domain an adapter covers, sets no layout or radius property, and is measured live on two domains without an adapter |
| `npm run sanitize-dom -- <file.html>` | strips and redacts a DOM snippet for an issue about an authenticated page — [docs/maintenance/dom-evidence.md](docs/maintenance/dom-evidence.md) |
| `npm run verify:install` | the acceptance gate: the pinned Stylus build in a clean profile installs `dist/catppuccin.user.css`, themes live pages, changes the flavor in the Configure dialog, and survives a restart (or imports `dist/stylus-backup.json` with `--backup`) |
| `npm run release:check` | the pre-release gate: artifact set, metadata contract, backup schema, `dist/SHA256SUMS`, a byte-for-byte reproducible rebuild, the version in `CHANGELOG.md`, licence and attribution, the screenshots the docs link, and the install evidence (`docs/distribution.md` §6) |
| `npm run test:validate` | the phase-6 fixture matrix: 4 flavors, both switches, font installed and hidden, viewports, zoom, dynamic DOM and SPA navigation, cross-adapter isolation |
| `npm run test:bench` | stylesheet injection and recalculation cost |
| `npm run audit:gate` | every style of the migration baseline is accounted for in `docs/audit/`, and every declaration of x.com's four styles has a disposition (`docs/audit/x-consolidation.json`) |
| `npm run audit:x-consolidation` | `--write` refreshes the per-declaration disposition of ids 34/62/74/81; without it, the file must be current |
| `npm run audit:consolidation` | the declaration-level consolidation report of every group (x.com, youtube.com, gmail.google.com, facebook.com): each member declaration's relation to the winner, its class and what the shipped adapters did with it (carried, resolved by the merge, dropped with a reason, replaced by the palette, or not required) — `docs/audit/<group>-consolidation.json` |
| `npm run migration:report` | the disposition of all 32 baseline styles and the consolidation diff of every group — `docs/audit/migration-coverage.md` |
| `npm run port:baseline -- <id> --slug <slug>` | transcribes a baseline style into a first-pass adapter with the palette mapped to tokens |
| `npm run build:lock` | the only sanctioned way to adopt a different migration baseline |
| `npm run new-site -- <slug> "<Name>" <domain…>` | scaffolds a new website adapter from the template |

Repository layout:

```
src/lib/                palette, semantics, square, typography (mixins only)
src/sites/<slug>/       meta.json (name, match, defaults, switches, status, baseline) + style.less
src/sites/<slug>/tests/ fixture.html + expect.json, read by npm run test:adapter
build/build.mjs         generates dist/<slug>.user.less
build/distribution.mjs  generates dist/catppuccin.user.css, dist/stylus-backup.json, dist/SHA256SUMS
build/check.mjs         the verification harness (npm run check)
tools/                  the gates, the benchmark, the audit and the scaffold
docs/distribution.md    how a release is built, versioned and shipped
docs/release-checklist.md  the ordered release procedure
docs/design/            architecture, palette, square UI, typography, decision records
docs/maintenance/       compatibility states, upstream change detection, DOM evidence
docs/testing/           phase-6 validation matrix and its results
docs/audit/             phase-0 baseline audit (inventory, risks, compatibility)
docs/evidence/          live and install runs: JSON reports and screenshots
stylus-2026-12-11-12-58.json  the migration baseline (immutable input)
```

Contributions and ports: [AGENTS.md](AGENTS.md) fixes the evidence requirements and
[docs/design/architecture.md](docs/design/architecture.md) §10 the adding-a-website
procedure.
