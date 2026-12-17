# Firefox chrome compatibility and rendered typography

Measured on Linux x86-64 on 2026-12-16 with the real, temporarily loaded extension, Go daemon and Native Messaging host. All browser profiles, HOME/XDG directories, font files, display and sockets were isolated under `/var/tmp/catp20-compat-OETaeT`; display `:122`, Marionette port `2922`. The runner compiled all 17 adapters into each isolated data directory. This check used the development runner and does not establish the installed systemd chain.

| Browser | Executable | Final chrome gate | Actual tab font |
| --- | --- | --- | --- |
| Firefox 162.0 | `/var/tmp/catp16/firefox/firefox` | PASS, 125 assertions | Maple Mono NF CN Regular |
| Firefox 128.0esr, manifest minimum 128.0 | `/var/tmp/catp20/ff128/firefox/firefox` | PASS, 124 assertions | Maple Mono NF CN Regular |

Both versions were available locally. The browser's own `Services.appinfo.version` returned `162.0` and `128.0`. The assertion count differs because Firefox 128 does not declare `--badge-border-radius`; every circle token present in the baseline must retain its original value. A surface already square before installation must still exist and remain square afterward.

## Timing defect and fix

The old verifier called `openPopup`, read styles and `menu.state`, and immediately hid the popup in the same synchronous script. It asserted the transitional `showing` state. Final measurements on both browser versions directly observed `openingState: showing` immediately after `openPopup` and `state: open` after `popupshown`. Thus the old measurement had no completed-popup boundary. A Marionette session also does not establish that Firefox's delayed startup and chrome font/layout work have completed.

The verifier now waits for `browser-delayed-startup-finished` when needed, `document.fonts.ready`, two animation frames, and the actual `popupshown`/`popuphidden` events. Script evaluation is asynchronous and bounded. Theme convergence requires the toolbar, selected tab and sidebar colors to agree together; previously only the toolbar determined readiness. There is no retry of a failed measurement, no repeated whole gate to turn a failure into a pass, and the old unconditional 400 ms inter-browser sleep was removed. Polling only observes an expected state change and has a deadline.

The shared Marionette client counts UTF-8 bytes, matches replies by command ID, rejects pending requests on socket closure and bounds connection, greeting, session and command waits. The previous client counted JavaScript characters and silently discarded a reply when no positional waiter was present. A scoped local protocol exercise passed split UTF-8 frames containing `Maple 中文 🌙`, replies delivered in reverse command order, connection-close rejection and a 30 ms command deadline. These checks exercise the helper; they are separate from the real-browser results.

## Minimum-version stylesheet defect and fix

The first repaired Firefox 128 measurement found real unsupported sheet behavior:

- `--arrowpanel-border-radius` remained `8px`.
- `--arrowpanel-menuitem-border-radius` remained `4px`.
- `--urlbar-icon-border-radius` became `calc(0 - 1px)` after the root URL bar token was squared.
- Even after squaring these root tokens, an open menu item still measured `4px`.

Inspection of Firefox 128's shipped `global/popup.css` and `global/menu-shared.css` identified the last cause: `menupopup` declares its own `--panel-border-radius: 8px` on Linux, while menu items use `calc(var(--panel-border-radius) / 2)`. A declaration on a component overrides an inherited root value irrespective of the inherited declaration's priority. The sheet now names the older tokens and sets `--panel-border-radius: 0 !important` on `menupopup` and `panel` themselves. No color or geometry rules were added.

Final embedded and repository sheet SHA-256:

```text
818b6bec403b2879531027f0ed8b591a4f0315511c762ac53cd428cc7e5e7ef8
```

| Measured property | Firefox 128 baseline → installed | Firefox 162 baseline → installed |
| --- | --- | --- |
| Radius inventory size | 17 → 44 | 36 → 45 |
| Non-circle nonzero tokens, baseline / stripped-priority control / installed | 8 / 8 / 0 | 26 / 26 / 0 |
| Tab, back icon, new-tab icon, URL bar background/input radii | 4px → 0px | 24px → 0px |
| Sidebar radius | 0px → 0px | 0px 12px 0px 0px → 0px |
| Open menu-item radius | 4px → 0px | 4px → 0px |
| Window-control radius | 0px → 0px | 0px → 0px |
| Text clipping | none → none | none → none |

Before/after geometry was equal within each version, in CSS pixels:

| Surface | Firefox 128 width × height | Firefox 162 width × height |
| --- | --- | --- |
| Toolbox | 1152 × 85 | 1152 × 84 |
| Tab | 225 × 44 | 225 × 44 |
| Tab bar | 1070 × 44 | 1086 × 44 |
| Navigation bar | 1152 × 40 | 1152 × 40 |
| URL bar | 727 × 32 | 723 × 32 |

Back/reload icon images and focus-ring measurements also stayed equal within each version. The stripped-`!important` control continued to retain the baseline tab radius and root font on both builds.

## Actual rendered font

Ran the repository's `tools/install-typography-fonts.sh` with an isolated HOME and XDG_DATA_HOME. Its official v7.9 archive SHA-256 check passed (`af913b6322905348b3f50e4397fedc35b3a880db5effcce7969003051dcd3e94`), the SIL Open Font License check passed, and `fc-scan` identified the required Regular, Bold and Italic faces. A private Fontconfig file added only that isolated font directory; `fc-match` returned `Maple Mono NF CN|Regular|MapleMono-NF-CN-Regular`.

`InspectorUtils.getUsedFontFaces` on a DOM Range covering the real Firefox tab label returned the baseline face `DejaVu Sans`, then the installed face:

```json
[{"name":"Maple Mono NF CN Regular","family":"Maple Mono NF CN"}]
```

This was checked in each installed measurement browser and in the live extension browser for all four flavors. It proves the font actually rendered text rather than merely appearing in `font-family`. Menu items have XUL label content without a usable DOM text range: the menu font claim is limited to computed style, while the actual-rendered-font assertion covers the visible tab label. Root, tab, URL bar, navigation bar, status panel, bookmarks bar and open menu item all used the declared Maple stack.

## Live theme convergence

Each sample starts immediately after the CLI acknowledges `set`, ends when all three measured chrome surfaces have the desired palette, and includes Marionette and animation-frame observation overhead. These are four single observations per browser, not a latency distribution or a resource benchmark.

| Flavor | Firefox 128 | Firefox 162 |
| --- | --- | --- |
| Latte | 370.7 ms | 381.3 ms |
| Frappé | 369.2 ms | 464.4 ms |
| Macchiato | 368.9 ms | 370.9 ms |
| Mocha | 367.7 ms | 370.7 ms |

Every observation retained square tab/button/URL bar/sidebar chrome, the Maple stack and an actually rendered Maple tab face, without browser restart. Toolbar/tab/sidebar colors respectively matched each flavor's `base`/`surface0`/`mantle` values.

## Reproduction and limits

Install the font with the repository script into temporary HOME/XDG directories, provide a private `FONTCONFIG_FILE` containing that font directory, then run:

```sh
FONTCONFIG_FILE="$font_config" POC_ROOT="$isolated_run" \
  POC_DISPLAY=:122 POC_MARIONETTE_PORT=2922 FIREFOX="$browser" \
  bash native/poc/run-firefox-go.sh
# In another shell with the same private Fontconfig environment:
source "$isolated_run/env.sh"
node native/poc/verify-chrome.mjs
```

Final raw logs for this run are `/var/tmp/catp20-compat-OETaeT/chrome128-final.log`, `chrome162-final.log`, `font-install.log`, and the corresponding `runner128-final.log`/`runner162-final.log`. They contain isolated paths and synthetic browser chrome measurements, no authenticated pages or browsing-history collection. The verifier creates and removes its own measurement profiles. All five compatibility runner services were stopped after use; a targeted process check found no remaining process with this workspace path or Xvfb `:122`, and port `2922` had no listener.

This compatibility slice does not establish website support breadth, multi-profile recovery, production installed-unit activation or whole-application resource usage; those require their own Phase 20 evidence. No compatibility environment blocker remained for these two browser builds. No signing, publishing, tagging, pushing, merging or changes to an actual user profile/persistent user manager were performed.
