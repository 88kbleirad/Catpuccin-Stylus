# 0001 — The native bridge is a WebExtension plus a native messaging host

Status: accepted (Phase 13 proof of concept; `native/`, verified by
`native/poc/verify-css.mjs` and `native/poc/verify-theme.mjs` —
[feasibility.md](../feasibility.md)).

## Context

The collection is a Stylus UserCSS set: Stylus owns the install, the configuration
dialog and the injection. Phase 13 asks for a Linux-native Firefox front end that
themes the browser chrome *and* the websites from the terminal, in one command, with
no Stylus, no page reload and no browser restart, while reusing the existing
adapters.

Constraints inherited from the collection: one source of truth for the palette
(`src/lib/palette.less`) and for the adapters (`src/sites/<slug>/`); no runtime
network fetch by the style (decision
[0006](../../design/decisions/0006-shared-configuration.md)); nothing may restate a
colour.

## Decision

Split the work three ways:

1. **The WebExtension** (`native/extension/`) owns everything the browser can do:
   `theme.update()` for the chrome and `tabs.insertCSS`/`removeCSS` for the tabs, one
   per-tab record of the code string it inserted, and `storage.local` for the flavour,
   the accent and the exclusions. *Phase 17 superseded the API halves of this line*: the
   extension is Manifest V3, so the tabs are painted with `scripting.insertCSS` and the
   inserted sheet carries its own identity in the page
   ([decision 0005](0005-extension-mv3.md)).
2. **The native messaging host** (`native/host/`) is started by Firefox through
   `runtime.connectNative`, holds one port to the extension, owns a `0600` Unix
   socket in `$XDG_RUNTIME_DIR`, and validates every request before it reaches the
   browser.
3. **The CLI** (`native/cli/catpuccin-stylus.mjs`) speaks newline JSON to that
   socket, and compiles the adapters through `build/` and `tools/lib/adapter.mjs` —
   the same compiler Stylus would run.

Injected CSS uses `cssOrigin: "user"`, so a page's own `!important` declaration
cannot outrank the theme; the adapters already mark every declaration `!important`,
which is what a user-origin sheet needs.

## Alternatives rejected

* **`userChrome.css`/`userContent.css` written by the CLI** (option B of
  [architecture-options.md](../architecture-options.md)) — static CSS cannot follow a
  flavour chosen at runtime, and every switch would need a restart. Rejected for the
  live-switch requirements; kept as the only route to the chrome's own radii and
  fonts, which this phase did not build.
* **Keeping Stylus as the website engine** (option C) — Stylus cannot touch the
  browser chrome, and the brief asks for no Stylus.
* **Author-origin injection** — equal-origin declarations lose to a page's own
  `!important` rule and to any stylesheet the page inserts later; measured
  (`feasibility.md` §2.4), a page rule with `!important` does not move the canvas
  under the user origin and would have moved it under the author origin.
* **A `systemd --user` unit owning the socket** — the host must be spawned by
  Firefox to hold a native-messaging port, so a unit cannot reach the extension while
  the browser is closed; it would only be needed to queue a request for a browser
  that is not running.

## Consequences

* One command moves the chrome and the open tabs together, and the flavour survives a
  browser restart through `storage.local`.
* The bridge dies with the browser: the socket appears when Firefox starts and is
  gone when it quits. Terminals see connection failures rather than a queue.
* The browser's own read-back (`theme.getCurrent()`) is empty in Firefox 162.0 here,
  so the extension cannot confirm the applied theme through the API; the pixel gates
  in `native/poc/` are the evidence instead (`feasibility.md` §2.3).
* Page script cannot see the injected sheet, so "one sheet per tab" is proved by
  removing the current sheet and observing the page return to its own paint
  (`feasibility.md` §2.5), not by counting `document.styleSheets`.
* `squareUI` and `typography` reach the websites through those same sheets — measured
  on github.com: 205 rounded elements to 0 and machine text onto the Maple stack, with
  the page height unchanged — while the browser chrome's own radii and text need a
  static `userChrome.css`, which this decision does not cover.
* Distribution is unsolved in this phase: the PoC runs as a temporary add-on through
  `web-ext run`, and a permanent install needs a signed XPI plus the host manifest
  path decision.
