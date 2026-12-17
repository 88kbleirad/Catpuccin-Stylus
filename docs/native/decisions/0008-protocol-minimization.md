# 0008 — The extension→host protocol carries no data

Status: accepted (Phase 22). Supersedes the `css-for` request of
[decision 0005](0005-extension-mv3.md) and the `hello` fields the Phase 13 bridge added.

## Context

The Phase 21 [Mozilla compliance review](../evidence/phase-21/compliance.md) found four
blockers against an AMO submission, and the
[protocol necessity audit](../evidence/phase-21/protocol-necessity.md) reduced them to one
question: which fields the extension sends to the native host, and whether a truthful
`data_collection_permissions` declaration can be made while `strict_min_version` stays
128.0. Its §3 removed the unused per-tab report; §4 recorded three options and recommended
option C — remove the remaining `hello` fields and `css-for` so that the declaration is
`required: ["none"]`, which is a statement about a frame set rather than an argument about
whether a local native application counts.

Two facts from the audit drive the decision:

- `hello {flavor, exclusions}` existed only so the host could log a flavour and seed a
  mirror of the extension's exclusions; the host is not the source of truth for either.
- `css-for {flavor, slug}` existed so a background context that had lost the bytes it
  inserted could remove them by asking the host to recompile the sheet by name. It named
  the domain of a tab the user had visited, which the taxonomy calls browsing activity.

## Decision

1. **`hello` is a notification.** `{type: "hello"}` says the extension is listening; it
   carries no flavour and no exclusion list. The host logs that it arrived and pushes the
   daemon's state.
2. **The exclusion list travels in the push, as a whole list.** `inject-css` gains
   `exclusions: string[]` — the daemon's current list — and the extension replaces its
   local copy with it. The per-domain `set-exclusion`/`remove-exclusion` pushes are gone
   in this direction, which is what preserves exact reconciliation: a domain the daemon
   no longer excludes disappears from the browser without the browser ever reporting what
   it held. The host-side command handlers for those two message types remain reachable
   from the debug bridge, so a browser gate can drive a daemon-side change the way a
   terminal does.
3. **`css-for` is removed.** `MessageCSSFor`, `MessageCSS`, `sheetFor`, `sheetName` and
   their tests are deleted. The removal bytes come from the session journal written before
   every insert, which survives a suspension and an extension reload. A record whose
   journal is missing (an adopted marker with no bytes, or an evicted journal) cannot be
   removed exactly: the tab keeps the sheet it has, the badge and the status page ask for
   a reload, and no site name leaves the browser. That is the one behaviour given up, and
   it is the already-implemented, already-verified orphan path.
4. **Refusal frames carry a fixed category.** An extension→host `error` carries
   `{type, request, reason}` where `reason` is a fixed category and never interpolated
   content. The port reaches exactly three of them — `unknown flavor`, `unknown message
   type`, `the message failed` (Phase 23
   [compliance audit](../evidence/phase-23/compliance.md) §2); the handler's fourth literal,
   `message must be an object`, guards its own boundary and is unreachable from the port,
   because a frame without the host's request id is ignored as unsolicited.
   The detail stays in the extension's own badge and status page. The host→extension
   direction still carries the daemon's diagnostic text, because that direction is the
   native application talking to the add-on.
5. **The manifest declares `"required": ["none"]`** and keeps `strict_min_version`
   128.0. Nothing the add-on collects crosses to the native application, so no consent
   category applies and no in-add-on consent experience is required on any version. The
   key is understood from Firefox 140; earlier versions ignore an unknown
   `browser_specific_settings.gecko` property, which the archive installed gate verifies
   on Firefox 128. `native/release/config.json` records the declaration and the minimum
   version as the release contract, and packaging refuses a manifest that differs.

## Consequences

- The frame set the add-on sends is `{type}`, `{type, request}` and
  `{type, request, reason}`. `tools/native/verify-routing.mjs` loads the production event
  page alone and asserts exactly that; `verify-production-extension.mjs` asserts it against
  the packaged artifact.
- `addons-linter` 7.x (through web-ext 8.9.0) validated the manifest against the declared
  minimum Firefox and rejected the key as reserved. web-ext moved to the exact pin 10.10.0
  (addons-linter 10.17.0), which parses the declaration; the two remaining warnings are the
  version-mismatch pair the linter emits for a key newer than `strict_min_version`, and
  `package-extension.mjs` allows those two codes and no other.
- XPI bytes and archive hashes change; they are recorded per candidate in
  [`docs/native/evidence/phase-22/report.md`](../evidence/phase-22/report.md).
- The Firefox 128/139 compatibility contract is unchanged, and so is every product
  pillar: terminal exclusion management, multi-profile synchronisation, live switching
  and persistent configuration are all host→extension pushes or local browser stores.

## Verification

| Gate | Result |
| --- | --- |
| `go test ./...` (host, daemon, install, protocol, state) | PASS |
| `verify-host.mjs` — a sheet-by-name request is refused and reads no file | PASS |
| `verify-routing.mjs` — 985 assertions, including the production frame set | PASS |
| `verify-production-extension.mjs` — declaration, frame set, canonical ZIP | PASS |
| Browser gates on Firefox 162 (css / theme / rapid-switch / coverage / permissions / chrome / profiles) | PASS |
| Archive installed gate, Firefox 162 and 128 | PASS |

## Alternatives

- **Option A** (raise `strict_min_version` to 140, declare `browsingActivity`) was the
  Phase 21 recommendation before the audit: it keeps `css-for` and drops Firefox 128. Not
  chosen because the compatibility contract is a product decision and the minimized
  protocol keeps it.
- **Option C+D2** (`css-for {digest}`) would keep exact removal without naming the site,
  but it is obfuscation: the digest is computed from a slug-specific public stylesheet, so
  a holder of the same table can map it back. Recorded as available, not taken.
- Replacing the exclusion reconciliation with a new protocol message was considered while
  implementing; carrying the whole list in the existing push was smaller and removed code
  in both processes, so it won.
