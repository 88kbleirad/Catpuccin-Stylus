# Compatibility states

Every adapter declares exactly one state in `src/sites/<slug>/meta.json`
(`status`, plus a `statusNote` whenever it is not `supported`). The states are
defined in [`tools/lib/compatibility.mjs`](../../tools/lib/compatibility.mjs); the
table in §2 is generated from the tree and checked, so the documentation and the
adapters cannot disagree.

```sh
npm run verify:compatibility            # the table below matches meta.json
npm run verify:compatibility -- --write # refresh it after changing a status
npm run verify:compatibility -- --markdown
```

A state is a promise about **what has been verified**, not a quality judgement.
`supported` does not mean "every page of this website is themed"; it means the
pages the port names were measured live and the adapter's own test is green.
Nothing in this repository has been verified on an authenticated page — that is
[R-11](../audit/risk-register.md), and it applies to every state.

## 1. The four states

| state | what must be true | what a user can expect |
| --- | --- | --- |
| **supported** | the adapter is in `dist/`, `npm run test:adapter -- <slug>` is green, and at least one public page of the site was measured live by `npm run verify:live` or `npm run verify:live:rendered` with the evidence committed under `docs/evidence/<slug>/` | the flavor, accent and both switches apply to the pages the port names; a bug report can be reproduced against committed evidence |
| **partial** | the adapter is in `dist/` and its test is green, and live evidence exists for the part of the site that is reachable, but a documented gap changes what a user sees — an unreachable token layer, an HTTP 403, or a whole page family the port carries without measuring | the theme applies where it was measured, and the port is a declaration-level transcription elsewhere: report anything that looks wrong, the gap is already documented |
| **experimental** | the adapter is in `experimental/` (not in the release set — `npm run build` routes it there, [decision 0013](../design/decisions/0013-experimental-distribution.md)) and its test is green, but its selectors were not measured on the live site (or only on one page, with the rest guessed) | expect misses and over-reach; selectors in this state may change in any release, including a patch, and the adapter is opt-in: build `experimental/` and install the file |
| **unsupported** | there is no adapter. A website may still be covered by the optional generic fallback ([generic fallback](../design/generic-fallback.md)), which is experimental and off by default | nothing is themed for that domain by this project |

Two consequences worth stating explicitly:

* a **`supported` adapter can still be wrong on a page nobody measured** — that
  is what the issue templates and the sanitized-DOM workflow are for
  ([dom-evidence.md](dom-evidence.md));
* **`experimental` is the state every new port starts in** (`npm run new-site`
  writes it), and it is the only state where selectors may change without a
  minor version bump.

## 2. Current state

<!-- compatibility-table:start -->
| adapter | domains | artifact | status | note |
| --- | --- | --- | --- | --- |
| `chat.google.com` | chat.google.com | `experimental/chat.google.com.user.less` | **experimental** | implementation coverage only: https://chat.google.com/ answers this environment with a redirect to the Google Workspace marketing page (docs/evidence/chat.google.com/access-chat.google.com.json: 5358 elements, 21 --gws-* custom properties, 0 of the baseline's 192 custom-property names), so no authenticated surface — conversation list, message bubbles, composer, search, dialogs — was inspected. The port is declaration-complete against baseline ids 63 and 87 (`npm run check` compares it declaration by declaration; every Gmail-only declaration of both ids is listed in baseline.dropped with the mail.google.com adapter as the reason) and the fixture proves each rule does what it declares, but no surface of the app is measured (docs/design/decisions/0019-gmail.md) |
| `chatgpt.com` | chatgpt.com | `experimental/chatgpt.com.user.less` | **experimental** | recovery port over the build the site serves today (phase 10.1): the adapter paints the live build's stable hooks — element and role selectors — because none of baseline id 57's 213 custom-property names is declared by the 863 custom properties of the two bundles the browser loads (758 KB of CSS text scanned with postcss) nor by the 1,144 of the legacy bundles the server's HTML references, and 122 of the baseline's 136 selector parts match nothing on the page. Live-verified on the logged-out home in mocha and latte (npm run verify:live:rendered, docs/evidence/chatgpt.com/live-rendered.json): the flavor's canvas and ink paint html and body, the 83-84 elements with a radius go to 0 (the site's own count moves by one between loads), the textarea takes the Maple stack and the page height does not change. Unmeasured: the authenticated app (conversation history and content, markdown/code/tables, streaming, artifacts, settings) and the popovers' hover/focus states (their menus are closed while the gate looks at the page), and the token-takeover assertion is vacuous here (0/0 — the port declares no hex-valued custom property the page also defines). The gate needs --user-agent: without it the headless agent is served a Cloudflare interstitial ("Just a moment...", 24 elements) instead of the page. Still experimental: the reachable shell is measured, but the port's broad hooks (form, dialog, pre, a) were not measured against the signed-in app, so nothing unverified reaches the release set (docs/design/decisions/0020-chatgpt-recovery.md, docs/design/decisions/0013-experimental-distribution.md). |
| `claude.ai` | claude.ai, claude.com | `experimental/claude.ai.user.less` | **experimental** | implementation coverage only: claude.ai answers HTTP 403 with a Cloudflare Turnstile challenge, which this environment does not bypass, so the chat surface this port themes was never inspected (docs/evidence/claude.ai/access.json). claude.com (the baseline's second domain) renders the marketing site, but 0 of the baseline's 748 custom properties is declared by its stylesheets and 14 of the baseline's 137 selector parts match there (docs/evidence/claude.ai/live-probe-claude.com.json). The port's rule set, its primitive ramp and its value mapping are accounted for declaration by declaration (`npm run check`) and the fixture proves the rules do what they declare, but no surface of the app is measured (docs/design/decisions/0015-claude.md) |
| `dictionary.cambridge.org` | dictionary.cambridge.org | `dist/dictionary.cambridge.org.user.less` | **supported** | live-verified on the dictionary and home pages (mocha and latte): 51 -> 0 rounded elements, page height unchanged; the authenticated/learner-specific views were not inspected |
| `facebook.com` | facebook.com, www.facebook.com, messenger.com | `experimental/facebook.com.user.less` | **experimental** | implementation coverage only: no authenticated Facebook surface is reachable from this environment. The log-in pages the audit fetched declare 3 (facebook.com) and 0 (messenger.com) custom properties, and none of them is a name the two baselines set (docs/evidence/facebook.com/access-facebook.com.json, docs/evidence/facebook.com/access-messenger.com.json), so the token map, the 82-token radius vocabulary and the component rules are accounted for declaration by declaration (`npm run check`) and exercised by the fixture, but no surface of the app is measured — the feed, the post cards, the search field, the conversation list, the message bubbles and the composer, and the dialog/menu/tooltip family are all unverified (docs/design/decisions/0018-facebook.md) |
| `gemini.google.com` | gemini.google.com | `dist/gemini.google.com.user.less` | **partial** | the token layer is measured live on the logged-out app shell (npm run verify:live:rendered, docs/evidence/gemini.google.com/live-rendered.json): on https://gemini.google.com/app every one of the 459 custom properties the page itself defines and the artifact also declares takes the port's value after injection, in mocha and latte, the 67 (mocha) and 97 (latte) elements with a radius go to 0, and the page does not resize. The shell needs no account; docs/evidence/gemini.google.com/live-probe.json additionally finds 585 of the baseline's 745 custom-property names declared by its stylesheets — the compiled artifact declares all 745 of them — and 101 of the baseline's 382 selector parts matching: the app frame (chat-app, bard-sidenav, bard-sidenav-content, mat-icon, button, .mdc-list-item, .mdc-icon-button, .mdc-dialog__surface, .cdk-overlay-container), the composer shell and the progress spinner. Unmeasured: every surface the conversation owns, which the logged-out shell does not render — the conversation list, the user query bubble, message content, markdown and code blocks, the model selector, the chip and mention panels (.mat-mdc-standard-chip, .at-mentions-v2-panel), the tool menus (.gem-menu, .mat-mdc-menu-panel) and the composer textarea; the composer that does render is a rich-text editor, which the typography policy leaves alone, so the shared font stack is unverified on this site. Also unmeasured: the icon font, whose five ligature stacks the port drops under the collection's font policy (an adapter may not declare font-family; the ligature declarations stay). Disposition: docs/design/decisions/0016-gemini.md |
| `github.com` | github.com | `dist/github.com.user.less` | **supported** | live-verified on github.com's logged-out home page (mocha and latte): 152 -> 0 rounded elements, page height 13135 -> 13187 px; repository, settings and notification pages were not measured separately |
| `mail.google.com` | mail.google.com, gmail.google.com | `experimental/mail.google.com.user.less` | **experimental** | implementation coverage only: https://mail.google.com/ redirects to accounts.google.com/v3/signin, and the reachable page (Gmail's sign-in shell, 602 elements, 33 of them rounded) declares ten custom properties, all `--mdc-linear-progress-*` — none of the baseline's 192 custom-property names is among them (docs/evidence/mail.google.com/access-mail.google.com.json); the mailbox itself needs an authenticated session this environment does not have. The Gmail family's three ids (76 the winner, 63 and 87 disabled) are accounted for declaration by declaration (`npm run check`) and the fixture proves the rules do what they declare, but no mailbox surface, no authenticated DOM and no computed style is measured (docs/design/decisions/0019-gmail.md) |
| `meet.google.com` | meet.google.com | `experimental/meet.google.com.user.less` | **experimental** | implementation coverage only: https://meet.google.com/ answers this environment with a redirect to the Google Workspace marketing page (docs/evidence/meet.google.com/access-meet.google.com.json: 5037 elements, 0 of the baseline's 123 custom-property names), so the meeting room, the control bar, the participant tiles and the in-call chat panel were never inspected. The port is declaration-complete against baseline id 87's Meet sections (`npm run check` compares it declaration by declaration; every mail.google.com- and chat.google.com-scoped declaration is listed in baseline.dropped with those adapters as the reason) and the fixture proves each rule does what it declares, but no surface of the app is measured. The in-call chat panel reusing the Chat message/composer component is an inference from the component-level selectors (div[data-message-id], [role=log], [contenteditable]) and from 14.2's own .aeF:not(:has(.zA)):not(:has(.a3s)) guards, not a measurement (docs/design/decisions/0019-gmail.md) |
| `news.ycombinator.com` | news.ycombinator.com | `dist/news.ycombinator.com.user.less` | **supported** | live-verified on the public front page (mocha and latte); comments and forms are themed from the same markup, not measured separately |
| `reddit.com` | reddit.com, www.reddit.com, old.reddit.com | `dist/reddit.com.user.less` | **partial** | no live verification possible from this environment (HTTP 403, docs/audit/risk-register.md R-11 — authenticated surfaces never inspected); the port is a declaration-level transcription of the baselines |
| `senglish.net` | senglish.net, www.senglish.net | `dist/senglish.net.user.less` | **supported** | live-verified on the public landing page (mocha and latte); the authenticated course pages were never inspected |
| `tiktok.com` | tiktok.com, www.tiktok.com | `dist/tiktok.com.user.less` | **supported** | live-verified on the logged-out feed and explore pages (8 variants); the logged-in surfaces were never inspected |
| `vietnamlinuxfamily.net` | vietnamlinuxfamily.net | `dist/vietnamlinuxfamily.net.user.less` | **supported** | live-verified on the public home page (mocha and latte): 246 -> 0 rounded elements, page height unchanged; the client-rendered app and its login page were measured only where the public shell renders |
| `web.telegram.org` | web.telegram.org | `dist/web.telegram.org.user.less` | **partial** | the token layer is measured live on the logged-out shells of web.telegram.org/a and /k (npm run verify:live:rendered, docs/evidence/web.telegram.org/live-rendered.json): on /a all 69 custom properties the page itself defines and the artifact also declares take the port's value after injection, in mocha and latte, the 4 elements with a radius go to 0 and the page does not resize; /k (and /z) define an independent token family the baseline never named, so 0 of the artifact's custom properties meet a page value there and only the engine rules apply (12 radiused elements → 0) — the K and Z clients are NOT themed. Unmeasured: everything behind an account (chat list, message bubbles, composer, reply/forwarded messages, reactions, emoji/stickers, media viewers, dialogs and the scroll containers) and the --color-peer-* family (21 name colours × 3 forms, its 14 gradients and the 4 Apple/reaction variants), which Telegram only defines once a chat list exists (docs/design/decisions/0017-telegram.md) |
| `x.com` | x.com, twitter.com | `dist/x.com.user.less` | **supported** | live-verified on the logged-out landing page and the login flow (docs/evidence/x.com/live-rendered.json): 92/92 custom properties the page itself defines take over, 13/12 rounded elements go to 0 (and stay 12 with the switches off), mocha and latte paint the canvas and ink of the flavor, page height unchanged. The signed-in surfaces (timeline, composer, DMs, notifications, search results) and the subdomains are unmeasured; the live gate needs --user-agent because x.com answers the headless Chromium agent with HTTP 403 (docs/design/decisions/0012-x-consolidation.md) |
| `youtube.com` | youtube.com, www.youtube.com | `dist/youtube.com.user.less` | **supported** | live-verified on the logged-out home, results and watch pages (mocha and latte): 190/190 declared custom properties take over YouTube's own values and 188/640/648 rounded elements go to 0; the live-chat and Shorts selector groups are carried from the baseline and were never measured live (they need an active stream and a signed-in feed), see docs/design/decisions/0011-youtube.md |
<!-- compatibility-table:end -->

`dist/catppuccin.user.css` and `dist/stylus-backup.json` carry the adapters whose
state is `supported` or `partial`; `experimental/` holds the
`experimental` state's counterparts (`catppuccin-experimental.user.css`,
`stylus-backup.json`, `SHA256SUMS`), so a state decides *which artifact a reader
installs* and not only what this table says ([decision
0013](../design/decisions/0013-experimental-distribution.md)). An adapter appears in
exactly one of the two sets, and `npm run check` and `npm run release:check` fail
when a set carries a style of the other one.

## 3. Changing a state

* **experimental → supported**: run the live gate for the site and commit its
  evidence (`npm run verify:live -- <slug> <url> --flavor mocha,latte`, or
  `npm run verify:live:rendered` for a JavaScript-rendered site), keep
  `npm run test:adapter -- <slug>` green, then set `status` and rewrite
  `statusNote` (or drop it), and refresh the table:
  `npm run verify:compatibility -- --write`. The next `npm run build` moves the
  adapter's artifact from `experimental/` into `dist/` (decision 0013);
  `npm run release:check` fails while it sits in the wrong set.
* **experimental → partial**: the same, minus the live evidence — write down in
  `statusNote` exactly what could not be measured and why.
* **supported/partial → experimental** (a downgrade): allowed when the site was
  reworked and the port is known to be behind; say so in `statusNote` and in
  `CHANGELOG.md` under `### Changed`.
* **→ unsupported**: the adapter is removed from `src/sites/`, or the entry is
  deleted from this table if it was never shipped. Removing a website from the
  collection is a **major** version bump (`docs/distribution.md` §5).

Every state change is a `### Changed` entry in `CHANGELOG.md`; only
`experimental` permits selector changes without a version bump.

## 4. Evidence per adapter

| adapter | evidence |
| --- | --- |
| `chat.google.com` | no live evidence — a redirect to the Google Workspace marketing page, 0 of the baseline's 192 token names (`docs/evidence/chat.google.com/access-chat.google.com.json`), `docs/audit/gmail.google.com-consolidation.json`, `docs/design/decisions/0019-gmail.md` |
| `chatgpt.com` | `docs/evidence/chatgpt.com/live-rendered.json` (the logged-out home, mocha and latte: the flavor's canvas and ink, 83–84 → 0 radiused elements, height unchanged, 0/0 tokens — the port declares no hex-valued custom property the page also defines), `…/live-architecture.json` (the served bundles: 0 of the baseline's 213 names), `…/live-paint-map.json`, `…/live-probe.json` (122 of its 136 selector parts dead), `docs/design/decisions/0020-chatgpt-recovery.md` |
| `claude.ai` | no live evidence — HTTP 403 with a Cloudflare challenge on `claude.ai`, and 0 of 748 token names on `claude.com` (`docs/evidence/claude.ai/`), `docs/design/decisions/0015-claude.md` |
| `dictionary.cambridge.org` | `docs/evidence/dictionary.cambridge.org/live-report.json`, before/after screenshots |
| `facebook.com` | no live evidence — the log-in pages declare 3 and 0 custom properties, none of them a baseline name (`docs/evidence/facebook.com/`), `docs/audit/facebook.com-consolidation.json`, `docs/design/decisions/0018-facebook.md` |
| `gemini.google.com` | `docs/evidence/gemini.google.com/live-rendered.json` (the logged-out shell, mocha and latte, 459/459 tokens), `…/live-probe.json`, `docs/design/decisions/0016-gemini.md` |
| `github.com` | `docs/evidence/github.com/live-report.json`, before/after screenshots |
| `mail.google.com` | no live evidence — a redirect to the Google sign-in, whose ten custom properties are all `--mdc-linear-progress-*` and none of the baseline's 192 names (`docs/evidence/mail.google.com/access-mail.google.com.json`), `docs/audit/gmail.google.com-consolidation.json`, `docs/design/decisions/0019-gmail.md` |
| `meet.google.com` | no live evidence — a redirect to the Google Workspace marketing page, none of the baseline's 123 token names (`docs/evidence/meet.google.com/access-meet.google.com.json`), `docs/design/decisions/0019-gmail.md` |
| `news.ycombinator.com` | `docs/evidence/news.ycombinator.com/live-report.json`, before/after screenshots |
| `reddit.com` | `docs/design/decisions/0002-reddit.md` (baselines measured elsewhere); no live evidence — this environment cannot reach the site at all (R-11) |
| `senglish.net` | `docs/evidence/senglish.net/live-report.json`, before/after screenshots |
| `tiktok.com` | `docs/evidence/tiktok.com/live-rendered.json` (8 variants), `docs/design/decisions/0003-tiktok-scoping.md` |
| `vietnamlinuxfamily.net` | `docs/evidence/vietnamlinuxfamily.net/live-report.json`, before/after screenshots |
| `web.telegram.org` | `docs/evidence/web.telegram.org/live-rendered.json` (`/a` 69/69 tokens, `/k` 0/0 and 12 → 0 radii), `…/live-probe.json`, `docs/design/decisions/0017-telegram.md` |
| `x.com` | `docs/evidence/x.com/live-rendered.json` (landing page, login flow, switches off), `docs/design/decisions/0012-x-consolidation.md` |
| `youtube.com` | `docs/evidence/youtube.com/live-rendered.json` (home, results, watch, music), `docs/design/decisions/0011-youtube.md` |

The install acceptance gate (`npm run verify:install`) additionally proves that
the shipped artifacts install and apply in a clean browser profile
(`docs/evidence/install/`).
