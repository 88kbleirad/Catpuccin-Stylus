# Production coverage and the permission model

Phase 20. What the extension is allowed to touch, which websites it therefore covers, and
what has actually been measured. Every number here is asserted by
`node tools/native/verify-coverage.mjs` (the matrix, the classification counts and the
permission equivalence) or by a live gate named in the last section.

## 1. What "covered" means

The extension has no list of websites of its own: the native host compiles the routing table
into one payload and the extension decides per tab, in this order
(`native/extension/background.js`, `codeFor`):

| # | Tab | Decision | Rule |
| - | --- | -------- | ---- |
| 1 | not `https:` (`http:`, `about:`, `file:`, `view-source:`, `moz-extension:`, `chrome:`, `data:`) | nothing | unsupported protocols are skipped before any permission question |
| 2 | the extension holds no host permission for the host | nothing, with the reason recorded | a declared pattern is an intent; the profile decides (see §2) |
| 3 | the domain is excluded (`catpuccin-stylus exclude <domain>`, subdomains included) | nothing | the exclusion wins over both a dedicated adapter and the fallback |
| 4 | a dedicated adapter matches the host, and the policy serves it | that adapter's sheet | dedicated CSS only; the fallback never applies where an adapter exists |
| 5 | a dedicated adapter matches but the policy keeps it out (`experimentalAdapters: deny`) | nothing | preserving the covered-domain policy: a domain with an adapter does not fall through to the fallback |
| 6 | no adapter matches, the host is not claimed by the routing table, `genericFallback` is allowed, and the host matches the generic sheet's own domains | the generic sheet | unknown eligible websites |
| 7 | anything else | nothing, with the reason recorded | — |

The "claimed by the routing table" set is every domain in `native/shared/routing.json`,
whatever the policy did with the adapter, so an experimental adapter that is denied still
protects its domain from the fallback.

## 2. The permission model

`native/extension/manifest.json`, and the reasoning:

- **`permissions`**: `theme` (the browser chrome), `nativeMessaging` (the host), `storage`
  (the last flavour and the exclusions), `scripting` (insert/remove the sheet). `tabs` is
  deliberately **not** requested: without it Firefox withholds `tab.url` for tabs the
  extension has no host permission for, which is exactly the information a theming
  extension should not have.
- **`host_permissions`**: 23 patterns, the minimum antichain over the 27 domains the routing
  table names plus the 2 the generic sheet declares. `https://*.<domain>/*` covers the domain
  and its subdomains, which is the same rule the adapter matcher implements
  (`domain("x")` in the Stylus metadata), so `*.www.reddit.com` and `*.old.reddit.com` are
  never second entries. Only `https:` is granted: the collection's adapters are `https:`
  surfaces, and a plain-`http:` page is reported as an unpermitted tab rather than themed.
- **`optional_host_permissions`**: `https://*/*` — the breadth the generic fallback needs for
  a website no adapter names. It is never granted implicitly: the status page
  (`catpuccin-stylus` action → status) shows how many patterns are granted and offers the
  request as a user gesture, and the background re-decides every tab when
  `permissions.onAdded`/`onRemoved` fires.
- **Untouched**: `dist/` and `experimental/` remain the Stylus distribution; the extension
  never reads a `.user.css` and never asks for the `userScripts`-style APIs.

`generic.json` is where the fallback's own domains come from
(`native/release/config.json` → `experimental/generic.meta.json` → `native/generated/*/generic.css`).
The domain list is release data: a tree that already has the generated sidecar keeps using
it, and a clean checkout (CI, an operator packaging a clone) gets the same list from the
release contract, so no native gate depends on a git-ignored file that another build had to
produce first. The domains are included in the static set because the sheet's selectors were
authored and measured against them (docs/design/generic-fallback.md), and a fallback that
could not run anywhere would not be testable at all.

## 3. The classification

17 adapters: **8 supported**, **3 partial**, **6 experimental**. The classification is the
collection's own (`src/sites/<slug>/meta.json`, `status` and `statusNote`) and
`routing.json` carries it; the gate fails if the two ever disagree.

`partial` and `experimental` are statements about *measured coverage*, not about whether the
sheet is applied: the policy decides application, and by default (`config.Default()`)
**experimental adapters are denied** — a machine with no `config.json` never paints those six
domains without the user asking. `experimentalAdapters: "allow"` in
`$XDG_CONFIG_HOME/catpuccin-stylus/config.json` is the explicit opt-in
(docs/native/state-management.md §policy).

## 4. The matrix

| adapter | status | surface actually measured (from `meta.json.statusNote`) |
| --- | --- | --- |
| `dictionary.cambridge.org` | supported | live-verified on the dictionary and home pages (mocha and latte): 51 → 0 rounded elements, page height unchanged |
| `github.com` | supported | live-verified on the logged-out home page (mocha and latte): 152 → 0 rounded elements |
| `news.ycombinator.com` | supported | live-verified on the public front page (mocha and latte) |
| `senglish.net` | supported | live-verified on the public landing page (mocha and latte) |
| `tiktok.com` | supported | live-verified on the logged-out feed and explore pages (8 variants) |
| `vietnamlinuxfamily.net` | supported | live-verified on the public home page (mocha and latte): 246 → 0 rounded elements |
| `x.com` | supported | live-verified on the logged-out landing page and the login flow; signed-in surfaces unmeasured |
| `youtube.com` | supported | live-verified on the logged-out home, results and watch pages (mocha and latte) |
| `gemini.google.com` | partial | the token layer is measured live on the logged-out app shell; the signed-in app is not |
| `reddit.com` | partial | no live verification possible from this environment (HTTP 403) |
| `web.telegram.org` | partial | the token layer is measured live on the logged-out `/a` shell; the `/k` and `/z` clients are not themed |
| `chat.google.com` | experimental | implementation coverage only: the environment is redirected to the Workspace marketing page |
| `chatgpt.com` | experimental | recovery port; the logged-out home is live-verified, the signed-in app is not |
| `claude.ai` | experimental | implementation coverage only: HTTP 403 with a Cloudflare challenge |
| `facebook.com` | experimental | implementation coverage only: no authenticated surface is reachable |
| `mail.google.com` | experimental | implementation coverage only: the sign-in shell is reachable, the mailbox is not |
| `meet.google.com` | experimental | implementation coverage only: redirected to the Workspace marketing page |

Each row's full record — the declaration-by-declaration account, the fixtures and the
decision documents — is `src/sites/<slug>/meta.json` plus `docs/evidence/<slug>/`. Nothing in
this table claims an authenticated surface.

## 5. Restricted surfaces

The routing gate skips `about:*` (including `about:config`, `about:addons`), `file:`,
`view-source:`, `moz-extension:`, `chrome:`, `data:` and `blob:` before CSS insertion.
Live Firefox opened and skipped `view-source:`; it refused extension-initiated opening
of the tested privileged about/file/data/chrome URLs. Those are browser refusals,
not measurements of rendered restricted pages. A host with no granted pattern is
unpermitted and never receives CSS; without `tabs`, Firefox may withhold its URL too.
The live sweep left the error surface empty after successful state reconciliation.

## 6. How each claim is re-verified

| claim | gate |
| --- | --- |
| the permission set is exactly the collection's surface, and nothing broader | `npm run native:coverage` (static, no browser) |
| the classification and the routing table agree, sheets and fixtures exist | `npm run native:coverage` |
| experimental adapters are denied by default | `npm run native:unit` (config), `npm run native:protocol` (the state view carries the policy) |
| the seven decisions of §1, over the policy matrix | `npm run native:routing` (actual event-page handler with modeled browser APIs) and the live assertions in `npm run native:css` |
| a live website receives the theme, and the chrome stays in sync | `native/poc/verify-css.mjs`, `verify-theme.mjs`, `verify-chrome.mjs` |
| the same through an *installed* runtime | `npm run native:installed` |
| the shipped unit carries no directive the platform cannot enforce | `npm run native:systemd` (the template, its markers and the directives inside them), `npm run native:installed` (the installed unit against the record, and against the platform's own user manager, whose answer is measured and recorded — [security.md](security.md) §4) |
| no accumulation, recovery after a suspension, reconnection | `native/poc/verify-rapid-switch.mjs`, `npm run native:profiles` |

Current final integration: [Phase 20.1](evidence/phase-20.1/report.md) records actual
installed-systemd PASS on Firefox 162 and real Firefox optional permission Deny,
Allow and about:addons revocation, with fallback off/on and dedicated routing.

The Phase 20 evidence (browsers, fonts, resource usage, convergence) is
[the phase report](evidence/phase-20/report.md),
[chrome compatibility](evidence/phase-20/compatibility.md) and
[installed lifecycle](evidence/phase-20/installed.md). A static routing pass establishes
policy behavior, never authenticated website coverage. Restricted URLs Firefox refuses
to open through its extension API are recorded as refused, not as a live page measurement.

A broader optional permission does not expand the generic stylesheet's domain list:
this build still limits generic application to `generic.json`. An unknown HTTPS site
outside those configured domains remains untouched even after broad access is granted.

Recovery keeps the current sheet bytes per tab in `storage.session` (tab id and code,
no URL, title or page content), written before insertion and removed on navigation,
exclusion or tab closure. That lets a background restart remove CSS from an earlier
build. A legacy marker with no recoverable bytes is retained in bookkeeping, produces
a visible reload request and prevents another insertion. No automatic page reload occurs.
