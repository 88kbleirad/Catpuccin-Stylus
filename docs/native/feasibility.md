# Native bridge — feasibility

Scope of Phase 13: can the existing collection drive a Firefox WebExtension that
themes **both** the browser chrome and the websites, from the terminal, on Linux,
without Stylus and without reloading a page or restarting the browser?

**Verdict: yes for the demonstrated flow.** One run of the two gates below, against
Mozilla Firefox 162.0 (Mozilla's own release tarball) under Xvfb 21.1.16 on Linux
6.18, moved the browser chrome and three already-open website tabs through all four
flavours from the terminal, with no page reload and no browser restart: 90
stylesheet assertions and 15 painted-surface assertions, all green
(`native/poc/verify-css.mjs`, `native/poc/verify-theme.mjs`). What is *not* built or
not verified is listed in §3.

## 1. How it runs

```
export POC_ROOT=/tmp/catpuccin-poc FIREFOX=/path/to/firefox   # any scratch dir of your choice
native/poc/run-firefox-go.sh &         # Xvfb, temporary HOME, host manifest, CSS, temporary add-on
source "$POC_ROOT/env.sh"              # DISPLAY, HOME, XDG_RUNTIME_DIR, socket path
node native/poc/verify-css.mjs         # websites: four flavours, generic fallback, exclusion
node native/poc/verify-theme.mjs       # chrome: frame, toolbar, selected tab, sidebar, two windows
catpuccin-stylus set latte             # the terminal command itself (native/cli/)
```

Needs `Xvfb`, `scrot`, `xdotool`, `python3` with Pillow, `web-ext` (through `npx`),
a Firefox release build and network access for the live tabs. Nothing needs root,
and nothing outside `$POC_ROOT` is written.

## 2. Findings

### 2.1 Native messaging host and Unix socket

*Claim.* Firefox can host the bridge process, and a terminal can reach it without a
network listener. *Evidence.* Firefox started
`native/host/catpuccin-stylus-host.mjs`, which logged `listening on
$XDG_RUNTIME_DIR/bridge.sock (mode 0600)`; the socket directory is `0700` and the
socket `0600`; every gate reached the extension through it. *Mechanism.* Firefox
spawns the host named in `$HOME/.mozilla/native-messaging-hosts/catpuccin_stylus.json`
when the extension calls `runtime.connectNative`; the host exchanges
uint32-length-prefixed JSON frames with the extension on stdin/stdout and
newline-delimited JSON with the terminal on the socket. *Alternative rejected.* a
TCP listener (or a `systemd` unit owning one) — it would need a port, a policy and a
lifetime story for no gain; see §3. *Limitation.* the host's lifetime is the
browser's: Firefox closes the port, the host exits, and the socket disappears.

### 2.2 The Theme API repaints the real window, live

*Claim.* `browser.theme.update()` moves the browser UI without a restart.
*Evidence.* `native/poc/verify-theme.mjs` sampled the dominant colour of four flat
chrome surfaces per flavour from screenshots and compared them with
`src/lib/palette.less` — 15 assertions, including two windows:

| flavour | frame | toolbar | selected tab |
| --- | --- | --- | --- |
| latte | `#dce0e8` (crust) | `#eff1f5` (base) | `#ccd0da` (surface0) |
| frappe | `#232634` (crust) | `#303446` (base) | `#414559` (surface0) |
| macchiato | `#181926` (crust) | `#24273a` (base) | `#363a4f` (surface0) |
| mocha | `#11111b` (crust) | `#1e1e2e` (base) | `#313244` (surface0) |

The sidebar painted `#181825` (mocha `mantle`), and a second window painted the
frappe frame (`#232634`) while the first did. *Mechanism.* one `theme.update` call
per switch, from the extension's persistent background page. *Limitation.* the
browser's own read-back is empty in this build — §2.3.

### 2.3 `theme.getCurrent()` reports nothing here

*Claim.* the extension cannot confirm the applied theme through the API, so the
pixels are the evidence. *Evidence.* three calls returned an empty object: at
start-up, immediately after `theme.update({colors:{frame,toolbar,tab_selected,
toolbar_field}})` with explicit hex values, and after focusing each window with
`xdotool windowfocus`. The CLI therefore prints `frame null` for every command.
*Mechanism.* not established. MDN states the promise is fulfilled with the
extension-supplied theme, "if no extension-supplied theme has been applied to the
given window, it is fulfilled with an empty object", and Mozilla's own browser test
`browser_ext_themes_dynamic_getCurrent.js` asserts the dynamic colours *are*
returned after `theme.update()` — so this is a deviation from both, observed
repeatedly in Firefox 162.0 under Xvfb, not a documented behaviour.
*Consequence.* no assertion in either gate depends on the read-back; `set-theme`
still acknowledges the flavour, the accent and the window count.

### 2.4 Injected CSS: the user origin, and what the page can see

*Claim.* the collection's adapters reach already-open tabs and cannot be outranked
by the page's own `!important` rules. *Evidence.* `native/poc/verify-css.mjs` (90
assertions): each flavour painted `github.com`, `example.com` (the generic fallback)
and `senglish.net` with the flavour's `base` — `#eff1f5` / `#303446` / `#24273a` /
`#1e1e2e` — and `github.com`'s own `--bgColor-default` token held the same value;
adding a page rule `body{background-color: rgb(255,0,0) !important}` left the canvas
at `#1e1e2e`. *Mechanism.* `tabs.insertCSS(tabId, {code, cssOrigin: "user"})`; a
user-origin declaration beats an author-origin one at the same importance, and
user-origin `!important` beats author-origin `!important` — which is why the
adapters' existing `!important` declarations are the right input for it.
*Alternatives rejected.* author origin (the page's own `!important` and later
insertions would win where Stylus' author injection loses today); a `<style>` element
through `executeScript` (page script could then remove or read the theme).
*Limitation.* because the sheet is user-origin, page script cannot enumerate it:
`document.styleSheets.length` stayed at 25 (github.com), 2 (example.com) and 3
(senglish.net) across every switch, while a page-authored `<style>` moved the same
counter 2 → 3 → 2. Counting sheets is therefore not a usable signal — which shapes
§2.5.

### 2.5 A switch replaces; it never accumulates

*Claim.* four flavour switches over the same tabs leave exactly one sheet behind.
*Evidence.* after the four flavours, excluding each domain returned every tab to its
own paint — `github.com` `rgb(255, 255, 255)`, `example.com` `rgba(0, 0, 0, 0)`,
`senglish.net` `rgb(18, 8, 13)` — and the extension reported 0 injected records for
those tabs; re-inclusion themed all three again. *Mechanism.* the background page
keeps `tabId → {slug, code}` and calls `tabs.removeCSS` with the *identical* code
string before inserting the next one. *Why this is the check.* every flavour writes
the same properties, so a leaked earlier sheet is invisible in the paint until the
current one is removed — the exclusion is what makes a leak visible. *Limitation.*
the extension's record is bookkeeping, not browser truth; the exclusion step is the
browser-visible part of the proof.

### 2.6 Routing: dedicated adapter, generic fallback, exclusion

*Claim.* the native side reuses the collection's own routing and fallback.
*Evidence.* `native/build/build-css.mjs` derived 17 adapters / 27 domains from
`src/sites/*/meta.json`; the gate asserted github.com → `github.com`, senglish.net →
`senglish.net`, example.com → `generic` (from `experimental/generic.meta.json`), and
that excluding `senglish.net` returned that one tab to `rgb(18, 8, 13)` while the
other two kept the theme. *Mechanism.* host and page decision by hostname suffix,
compiled per flavour by `build/` + `tools/lib/adapter.mjs`, so an adapter change
reaches the bridge through the compiler Stylus would run. *Limitation.* two adapters
are compiled in the PoC; the other fifteen are in the routing table but were not
injected anywhere.

### 2.7 A tab opened later receives the current flavour

*Claim.* new tabs are themed without a new command. *Evidence.* a tab opened after
the frappe push painted `rgb(48, 52, 70)` (frappe `base`) with no terminal request.
*Mechanism.* `tabs.onUpdated` on `status === "complete"` re-runs the per-tab
decision against the last pushed stylesheet.

### 2.8 Reconnect and host restart

*Claim.* a dead bridge heals without a browser restart. *Evidence.* `kill`ing the
host produced a new host process, a recreated socket and a working `get-state`
within ~1–2 s; moving the host manifest away made `connectNative` fail for 8 s (no
host, no socket), and restoring it reconnected after 7 s with the stored flavour
(`mocha`). *Mechanism.* `port.onDisconnect` → reconnect with a 1 s backoff capped at
15 s; a *failed* `connectNative` retries on the same schedule (added in this phase —
the first version gave up permanently until a browser restart). *Limitation.* the
backoff means the bridge can be down for up to 15 s after a long outage.

### 2.9 Security posture

Verified: the socket directory is `0700` and the socket `0600`; requests are
validated in the host before they reach the browser (unknown type, non-flavour
value and non-domain string are refused: `catpuccin-stylus set bogus` exits 1 with
`unknown flavor bogus; expected one of latte, frappe, macchiato, mocha`, an unknown
command exits 2); the host manifest allows exactly one extension id; the extension
requests `theme`, `nativeMessaging`, `storage`, `tabs` and six origins, and nothing
else; there is no TCP listener, no root step, and no style, page text, credential or
history is read or stored. `about:` tabs have no host permission and receive no
record (`codeFor` refuses a non-`http(s)` tab). *Limitation.* any local process
running as the same user may write to the socket — the PoC does not authenticate the
client beyond the socket's mode.

### 2.10 `squareUI` and `typography` reach a website; the chrome needs `userChrome.css`

*Claim.* both switches work through the bridge on a live page, and squaring boxes
does not move layout. *Evidence.* `verify-css.mjs` measures the `github.com` tab twice,
with the extension's sheet excluded and with it applied: **205 → 0** elements with a
non-zero `border-radius`, the machine-text surface's first family **`ui-monospace` →
`Maple Mono NF CN`** (the first family of `src/lib/typography.less`, which the gate
reads instead of restating), and the document height **8538 → 8538 px**. *Mechanism.*
both engines are compiled into every pushed sheet by `native/build/build-css.mjs`, so
the sheet the bridge injects is the one Stylus would install. *Limitation.* the
*browser chrome*'s own radii and text cannot be reached by `tabs.insertCSS`; they were
not squared or refonted in this phase, and **Phase 18** does exactly that with the static
`userChrome.css` §3 below names as missing (`decisions/0006-userchrome.md`,
`evidence/phase-18/`). The
gate asserts the *declared* stack, not the painted face; Maple Mono NF CN is installed
in this environment (three faces in `fc-list`), and the collection ships no webfont
(decision [0006](../design/decisions/0006-shared-configuration.md)).

## 3. Not built in Phase 13 — and what became of each

Each entry states the Phase 13 position and, where it changed, the phase that changed it.

* **`userChrome.css` (R13)** — built in **Phase 18**:
  `catpuccin-stylus chrome install` writes the sheet and the preference, `rollback`
  restores a `userChrome.css` it replaced — byte for byte — or removes the one it wrote,
  and `verify-chrome.mjs` measures the lifecycle and the chrome before and after the
  install on Firefox 162. The sheet cannot follow a flavour chosen at runtime, which is
  why it carries no colour: the Theme API keeps painting the chrome and a flavour switch
  needs no restart at all (`decisions/0006-userchrome.md`,
  `evidence/phase-18/measurements.txt`).
* **`systemd --user` unit (R6)** — not built here, and this phase concluded it adds
  nothing to the demonstrated flow: the host must be started by Firefox to hold a
  native-messaging port, so a unit could own the socket but could not reach the
  extension while the browser was closed. **Phase 14 corrects that conclusion**: a unit
  cannot reach the *extension*, but a daemon behind the unit can own the state and
  serve the terminal while no browser runs — which is the requirement, not the port
  ([architecture.md](architecture.md), [decisions/0002](decisions/0002-native-architecture.md)).
* **Signing and permanent installation** — the PoC uses `web-ext run`'s temporary
  add-on, which needs no signature. A permanent install on a release Firefox needs a
  signed XPI, and the native host manifest path plus `allowed_extensions` are a
  distribution decision that was not exercised here.
* **Permanent `theme.getCurrent()` read-back** — §2.3; the gates do not rely on it.
* **The other fifteen adapters** — routed, not injected (§2.6).
* **Authenticated surfaces** — not needed by this phase: the bridge never reads page
  content, so no authenticated DOM is involved. The live tabs are the logged-out
  pages of three public sites.
* **Other platforms and browsers** — Firefox 162 on Linux only; no Chromium path
  exists under `native/`.

## 4. Recommended architecture

Option A of [architecture-options.md](architecture-options.md), as built: a
WebExtension that owns the Theme API and the per-tab stylesheet decision, a native
messaging host that owns the socket and validates the terminal's requests, and a
terminal CLI that compiles the collection's adapters with the repository's own build.
The decision record is
[decisions/0001-native-bridge.md](decisions/0001-native-bridge.md).

**Superseded for production by Phase 14** ([architecture.md](architecture.md),
[decisions/0002](decisions/0002-native-architecture.md)): the browser-side mechanics
above stay exactly as verified, and the socket and the state move behind a
`systemd --user` socket unit and a per-user daemon, so the terminal can read and change
the theme while the browser is closed and several profiles agree on one revision. The
plan that gets there is [implementation-plan.md](implementation-plan.md). Next steps, in
order of what they unblock: a signed XPI and a real installer; the `userChrome.css`
experiment behind a backup/rollback switch; square/typography pixel assertions on a
live website; the remaining fifteen adapters behind the same routing table.
