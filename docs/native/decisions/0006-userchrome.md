# 0006 — the browser's own interface is one static `userChrome.css` inside the profile

Status: accepted (Phase 18). Implements [implementation-plan.md](../implementation-plan.md)
§4.3 and the brief's R13 ("a static `userChrome.css` is allowed for the browser's own
interface, with one restart").

## Context

The extension themes pages (`scripting.insertCSS`) and paints the chrome's *colours*
through the `theme` API. Two things are behind neither of them, and both were measured
before this phase started:

* the **radius tokens the chrome declares about itself** — `--tab-border-radius` (24px on
  Firefox 162), `--toolbarbutton-border-radius`, `--panel-border-radius`, the urlbar's own
  tokens, the sidebar's, and the rest of the `*radius*` inventory of the chrome's
  `:root`;
* the **font of the chrome's own text** — the document root's stack, which the chrome's
  text inherits unless a surface declares its own.

Both live in the browser's chrome document. No WebExtension API reaches it: `theme` takes
a colour palette, not styles, and content scripts run in the page, not in the chrome. The
one documented door is a file in the profile — `chrome/userChrome.css`, read at start-up
when the preference `toolkit.legacyUserProfileCustomizations.stylesheets` is true
(`GlobalStyleSheetCache::InitFromProfile`). Mozilla documents the whole mechanism as
**unsupported** ([support.mozilla.org](https://support.mozilla.org/en-US/kb/userchromecss-js-usercontent-unsupported)),
so it is a best-effort surface that must be reversible and must say so.

The brief's R10 (square UI, Maple Mono NF CN) and R14 (one restart allowed) are what this
file exists to satisfy, and R13 is the permission for it.

## Decisions

1. **The sheet carries radii and a font stack, and never a colour.** The palette stays
   with the `theme` API, so the sheet is flavour-agnostic: one file for all four flavours,
   and a flavour chosen at runtime still needs no restart. The gate asserts the property
   three ways — the sheet's own bytes carry no colour literal, the live browser's toolbar,
   selected tab and sidebar are painted by the `theme` API after the sheet is installed,
   and all four flavours switch with no restart while the chrome stays square.

2. **Every declaration carries `!important`, and the reason is measured, not stylistic.**
   The gate's third browser is a control: the shipped sheet with every `!important`
   stripped, the preference set by hand, measured the same way. On Firefox 162 that sheet
   squares nothing — 26 of the 36 radius tokens the chrome declares keep the browser's
   value (`--tab-border-radius` 24px, `.tab-background` 24px, the toolbar icons 24px) —
   and the document root keeps the browser's stack (`Sans`), while the text surfaces the
   sheet names do take the stack on their own. With the priority, the same inventory is 0
   round tokens, the root is Maple. Full numbers:
   [evidence/phase-18/measurements.txt](../evidence/phase-18/measurements.txt), and both
   invariants are asserted again in Go (`sheet_test.go`).

3. **Token redefinition and named surfaces only — never `*`, never a size.** The sheet
   sets the radius *tokens* (which is why one declaration reaches the tab, the toolbar
   buttons, the urlbar, panels, the sidebar and the menu items at once) and a
   `font-family` on the surfaces the chrome draws text in. It sets no width, height,
   padding, min-height, border or colour, and it never names `#browser`, `#appcontent` or
   a page. The consequence is asserted rather than assumed: the gate compares the toolbox,
   tab, tab bar, nav bar and urlbar rectangles before and after (unchanged), the clipped
   text (unchanged), the back/reload icon images (still their own), the focus ring width
   and outline (unchanged), and a window control the sheet must not touch.

4. **The two circles stay circles.** `--border-radius-circle` and `--badge-border-radius`
   are not in the sheet: a status dot is a circle by design, and the gate asserts both are
   still `9999px` after the install. (Measured while designing the sheet: the menupopup's
   own box is already square, and it is the *items* that carry 4px, which is what
   `--menuitem-border-radius` moves — the gate measures the items, not the box.)

5. **The preference goes into a delimited block in `user.js`, not into `prefs.js`.**
   `prefs.js` is a file Firefox rewrites at every shutdown, so a line appended there loses
   its provenance and may not survive; `user.js` is applied on every start and is a file
   the user may have authored themselves. The installer therefore writes
   `// >>> catppuccin-stylus (managed) >>> … user_pref("toolkit.legacy…", true); …` and a
   rollback removes exactly that block — including the `user.js` this tool created when it
   had nothing else in it. Firefox also saves the enabled value into `prefs.js` on shutdown;
   removing `user.js` alone therefore does not disable it. The record keeps the original
   boolean value (or its absence) from `prefs.js`, plus the original `user.js` bytes.
   With Firefox stopped, rollback restores that recorded preference if the current saved
   value is still the managed `true`, preserving other preferences and a later explicit
   `false`. An unchanged original `user.js`, including an empty file, comes back byte for
   byte; unrelated edits made after installation survive removal of the managed block.
   Older schema-1 records without a snapshot can remove the managed saved value but cannot
   distinguish an originally explicit false from an absent preference; both remain
   effectively disabled. A profile whose
   preference is already true (in `user.js` or `prefs.js`) gets no `user.js` at all, and a
   user who set the preference **false** in their own `user.js` is a refusal, not an
   overwrite.

6. **A `userChrome.css` this tool did not write is kept, byte for byte, and the install
   refuses without `--force`.** The gate asserts the refusal leaves the file and the
   absence of `user.js` untouched, that `--force` keeps the previous file under
   `userChrome.css.catppuccin-backup-<timestamp>Z`, that a rollback restores that file
   byte for byte and moves the backup back, and that a sheet which changed after the
   install is a refusal on rollback. The record
   (`chrome/.catppuccin-stylus.json`) carries the schema, the sheet's SHA-256, the
   timestamp, the backup name and what was done to `user.js` — that is what makes
   `chrome status` (and `doctor`) able to say "ours, this version" rather than guess.

7. **The plan comes before the write.** Every command plans first, so `--dry-run` and the
   real run print the same list of changes, and `--json` carries the same list to a
   caller. `chrome install` is idempotent: a profile that already carries this sheet, the
   preference and a record is reported as `already-installed` and rewritten nothing.

8. **Discovery reads `profiles.ini`, and never assumes a directory.** The three Linux
   roots (the documented `~/.mozilla/firefox`, Snap's and Flatpak's) are each tried, an
   `[Install…]` section is not a profile, a profile whose directory is absent is reported
   as such rather than invented, and `--profile DIR` / `--name NAME` / `--home DIR`
   override the search. A directory that is neither empty nor marked as a Firefox profile
   (`prefs.js`, `times.json` or `compatibility.ini`) is refused, so a typo cannot scatter
   a `chrome/userChrome.css` somewhere unrelated.

## Consequences

* One restart, once: the sheet is read at start-up, so `chrome install` (or a rollback)
  needs the browser restarted. Switching flavour still needs nothing, because the sheet
  has no colour.
* Every live gate now runs *with* the sheet present: `native/poc/run-firefox-go.sh`
  installs it into the profile the browser is about to use, so the Phase 13–17 gates
  (105 + 15 + 32 assertions) exercise the sheet's presence and stay green.
* `doctor` reports whether a profile carries the sheet and the preference (warn when it
  does not, fail only when the files cannot be read), which is the answer a bug report
  needs.
* The file is per-profile and per-machine: nothing about it is distributed, and
  `chrome rollback` is the exact inverse of `chrome install`.

## Limits, stated rather than hidden

* **Unsupported by Mozilla.** The mechanism can change between releases. The token
  inventory this sheet redefines is Firefox 162's; a build that renames a token leaves
  that surface round, and the gate's inventory assertion would fail on that build rather
  than silently under-theme it. That is detection, not immunity.
* **Start-up only.** A running browser keeps the sheet it started with; this is the one
  restart the brief allows, and the gate measures the install in a browser that starts
  afterwards.
* **Firefox only.** Chromium-family browsers have no equivalent profile sheet, so this
  surface does not exist there. The sheet is a Firefox file by design, not by omission.
* **A user's own `user.js` is shared.** Deleting the managed block by hand can leave the
  preference enabled in `prefs.js` after Firefox has saved it. Use `chrome rollback` with
  Firefox stopped to restore the effective preference as well as the sheet.
  `chrome status` reports the preference source (`user.js (managed)`, `user.js`,
  `prefs.js`, `default`) so this is visible.
* **Snap and Flatpak roots are read but not exercised here.** The gate drives
  `~/.mozilla/firefox` under a temporary `HOME`; the two relocated roots are covered by
  code and by the same discovery test, not by a live browser.
* **A profile directory with no marker file** (empty except arbitrary files) is refused;
  an *empty* directory is accepted so a profile can be created. A machine with no
  `profiles.ini` at all is a `doctor` warning, not a failure — Firefox creates one the
  first time it runs.

## Alternatives considered

| alternative | why not |
| --- | --- |
| the same declarations without `!important` | measured to lose: 26 of 36 radius tokens unchanged, root font unchanged (this document, §2) |
| a universal `* { border-radius: 0 !important }` | squares by override rather than by token, and takes out the circles, the icons' own radii and every surface the sheet has no business deciding; the token route is also what keeps geometry, clipping and focus rings identical |
| `:root`-only radius tokens plus a font on `#browser` | reaches the page's own content (the extension's job, at a different origin) and would fight the page-level engine |
| appending to `prefs.js` | Firefox rewrites the file at shutdown; the line's provenance and its undo are lost |
| AutoConfig / `policies.json` / a `defaults/pref` file beside the binary | needs files outside the profile and privileges the brief does not ask for; R13 names `userChrome.css` |
| `--force`-less overwrite of any existing sheet | destroys a user's own theme without a copy; the refusal-with-backup path is what makes the tool safe to run on a machine that already has one |
| generating the sheet per flavour at install time | a flavour switch would then need a restart, which is exactly the cost the brief allows once. Colours belong to the `theme` API |

## Verification

`native/poc/verify-chrome.mjs` — **119 assertions**, in four sections: the installer's
lifecycle on a temporary `HOME` (discovery, dry run, refusal, byte-identical backup,
idempotency, status, rollback, second rollback, an already-enabled preference, a
non-profile directory), the sheet's ownership (its font stack is the one
`src/lib/typography.less` declares, the binary embeds the file the repository ships, no
colour), the before/after measurement in Firefox 162 with the `!important` control, and
the live browser with all four flavours switching while the `theme` API paints and the
chrome stays square.

Outputs, as captured: `docs/native/evidence/phase-18/` — `verify-chrome.txt` (this gate),
`measurements.txt` (the control profile's numbers), `verify-css.txt`, `verify-theme.txt`,
`verify-rapid-switch.txt`, `verify-profiles.txt`, `native-check.txt`, `leak-check.txt`.
