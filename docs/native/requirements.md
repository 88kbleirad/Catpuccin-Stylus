# Linux-native Firefox theme manager — requirements

Scope of Phase 13: decide whether the existing collection can drive a Firefox WebExtension
that themes **both** the browser chrome and the websites, from the terminal, on Linux only,
without Stylus and without reloading pages or restarting the browser.

## Confirmed requirements (from the phase brief)

| # | Requirement | Status in the proof of concept |
|---|---|---|
| R1 | Linux only | verified on Debian 13, Firefox 162 release build, headless and under Xvfb |
| R2 | Firefox only | no Chromium code path exists in `native/` |
| R3 | Independent WebExtension, no Stylus | `native/extension/` uses `theme`, `nativeMessaging`, `storage`, `tabs` |
| R4 | Terminal command `catpuccin-stylus` | `native/cli/catpuccin-stylus.mjs` |
| R5 | Interactive choice of Latte, Frappé, Macchiato, Mocha | `catpuccin-stylus` with no argument |
| R6 | systemd user service | not built in Phase 13; **Phase 14 supersedes the conclusion** — the host must still be launched by Firefox, but a `systemd --user` *socket* unit can own the socket and a daemon behind it can serve the terminal while the browser is closed (`architecture.md`, `decisions/0002-native-architecture.md`) |
| R7 | Persistent theme state | `browser.storage.local`, re-applied on every browser start |
| R8 | Live switching, no reload, no restart | verified: four flavours switched while pages stayed open |
| R9 | Browser UI and website colours in sync | verified: one command drives `theme.update` and the injected stylesheets; the browser's own read-back is empty in Firefox 162.0 here, so the evidence is screenshot pixels (`feasibility.md` §2.2, §2.3) |
| R10 | Square UI and Maple Mono NF CN | verified on a live page: `github.com` goes from 205 rounded elements to 0 with `squareUI`, machine text from `ui-monospace` to `Maple Mono NF CN` with `typography`, page height unchanged; the browser chrome's own radii and text need `userChrome.css`, built in Phase 18 (`feasibility.md` §2.10, `decisions/0006-userchrome.md`) |
| R11 | Dedicated adapters with a generic fallback | verified: dedicated adapter, generic fallback, per-domain exclusion |
| R12 | Per-domain exclusions | `storage.local`, applied live |
| R13 | `userChrome.css` allowed for static chrome | built in Phase 18: `catpuccin-stylus chrome install` writes the sheet and the preference, `rollback` undoes it exactly, and the sheet is flavour-agnostic so a flavour switch still needs no restart (`decisions/0006-userchrome.md`, `evidence/phase-18/`) |
| R14 | One initial restart allowed | used once, by `chrome install`: Firefox reads `userChrome.css` at start-up, and a `chrome rollback` needs one to take effect. No flavour switch needs one (`evidence/phase-18/measurements.txt`) |

## Non-goals for this phase

- Migrating all 17 adapters: the proof of concept compiles two.
- Removing the Stylus distribution: `dist/` and `experimental/` are untouched.
- A production installer, auto-update or AMO submission.
- Windows or macOS support.

## Constraints inherited from the collection

- The palette has one source of truth (`src/lib/palette.less`); nothing in `native/` may
  restate a colour.
- The adapters have one source of truth (`src/sites/<slug>/`); the native side only
  compiles them through `build/` and `tools/lib/adapter.mjs`.
- No runtime network fetch by the style (decision 0006): the native bridge ships compiled
  CSS over a local socket instead of loading a webfont or a remote sheet.
- No root privileges, no listening TCP port, no credential or history collection.
