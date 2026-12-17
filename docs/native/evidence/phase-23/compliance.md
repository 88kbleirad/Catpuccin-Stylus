# Phase 23 — final compliance verification against the production XPI

**Nothing was submitted.** No AMO credentials were available or used, and no submission,
upload, signing or publication was attempted. This section audits the artifact and the
published rules, which is the part that does not need an account.

| Artifact under audit | `catpuccin-stylus-native-0.2.0-unsigned.xpi` |
| --- | --- |
| Bytes | 13,225 |
| SHA-256 | `04964b5040e1e69e32e7b3de80e6c1a8beaa567caccf06c27062a58aa5653b1a` |
| Contents | six files: `manifest.json`, `background.js`, `flavors.js`, `theme-map.js`, `status.html`, `status.js` |
| Manifest | `manifest_version` 3, `version` 0.2.0, `gecko.id` `catpuccin-stylus@local`, `strict_min_version` 128.0, `data_collection_permissions.required` `["none"]`, permissions `theme`, `nativeMessaging`, `storage`, `scripting` |
| Provenance | reproducible build of commit `1fe009a`, `reproducible: true` (Phase 22 report) |

## 1. Rules consulted (primary sources, read 2026-12-17)

- **MDN, `browser_specific_settings`.** `data_collection_permissions` is mandatory "for new
  extension submitted to addons.mozilla.org from November 3, 2025"; it describes "the
  optional and required data types that the extension collects and transmits **for storage
  and processing outside the extension**"; `required` "Must contain the value `none`, or one
  or more of `authenticationInfo`, `bookmarksInfo`, `browsingActivity`,
  `financialAndPaymentInfo`, `healthInfo`, `locationInfo`, `personalCommunications`,
  `personallyIdentifyingInfo`, `searchTerms`, `websiteActivity`, or `websiteContent`";
  `technicalAndInteraction` appears only in the `optional` list.
- **Extension Workshop, [Firefox built-in consent](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/)**
  (last updated Oct 18, 2026). Taxonomy with `technicalAndInteraction` = "Device and browser
  info, extension usage and settings data, crash and error reports"; "Personal data
  permissions can be required or optional, except for `technicalAndInteraction`, which
  cannot be required"; "If your extension only collects optional data, it must declare
  `required: ["none"]`, to explicitly state that nothing is collected without consent"; and
  the older-version section: "**If your extension collects data** and a user installs it on
  Firefox for desktop 139 or earlier, or Firefox for Android 141 or earlier, it must
  display a custom data collection experience", with three remedies (raise
  `strict_min_version`, turn the collection off on old versions, or implement the custom
  experience).
- **Add-on Policies §6, Data Collection and Transmission Disclosure and Control.**
  "Add-ons must limit data transmission to what is necessary for functionality… data
  transmission refers to any data that is collected, used, transferred, shared, or handled
  outside of the add-on or the local browser"; and — the clause this phase had to satisfy —
  "**If the add-on uses native messaging, the Add-on Policies (including those related to
  user consent and control) apply to any data sent to the native application as well.**"
  §6.2.1 (Firefox 140 or later with the built-in experience): the manifest "must accurately
  state the data collection practices… including when it does not collect data". §6.2.2
  (compatible with Firefox 139 and earlier **or** no built-in experience): "The user must be
  provided with a clear way to control the add-on's **data transmission** immediately after
  installation".
- **addons-linter 10.17.0**, the pinned toolchain, rule
  `KEY_FIREFOX_UNSUPPORTED_BY_MIN_VERSION`: message "Manifest key not supported by the
  specified minimum Firefox version", description `"strict_min_version" requires Firefox
  %(minVersion)s, which was released before version %(versionAdded)s introduced support for
  "%(key)s"` (and the Android twin for `gecko_android`).

## 2. Every outbound frame, read from the artifact

Mechanism: `tools/native/verify-production-extension.mjs` unpacks this exact XPI, runs its
three production scripts in a VM with a modeled `browser`, records **every**
`port.postMessage`, and asserts each frame's key set and value;
`tools/native/verify-routing.mjs` does the same against `native/extension/background.js`
alone, without the test assembly. The frames below are the asserted set, not a reading of
the source.

| # | When | Frame | Enforcing assertion |
| --- | --- | --- | --- |
| 1 | Native port connects (background page start, reconnect) | `{"type":"hello"}` | "hello carries only its type" |
| 2 | Any recognized request with the host's id | `{"type":"ack","request":<host id>}` | "an acknowledgement carries the request id alone" |
| 3 | `set-theme` whose flavour is not one of the four | `{"type":"error","request":<host id>,"reason":"unknown flavor"}` | "a refusal carries the category unknown flavor alone" |
| 4 | A request whose type the extension does not implement | `{"type":"error","request":<host id>,"reason":"unknown message type"}` | "…the category unknown message type alone" |
| 5 | A handler threw | `{"type":"error","request":<host id>,"reason":"the message failed"}` | "…the category the message failed alone" |

Three further facts the same gate pins down:

- **`reason` is one of three literals.** A loop asserts that every recorded `error` frame's
  `reason` is in `{unknown message type, unknown flavor, the message failed}` and that an
  `ack` has exactly `type` and `request`. The handler's own non-object guard
  (`message must be an object`) is **not** in the port's vocabulary: the port listener
  ignores anything without the host's request id, and the in-browser runtime listener
  answers only a status request — asserted by sending `null`, a string and a request-less
  object and requiring no frame.
- **Nothing echoes an input.** The refusal probes are driven with inputs carrying
  `https://example.com/secret`, a flavour name and a marker; the gate asserts the frame's
  JSON contains none of `secret`, `example.com`, `mocha`, `latte`, `frappe`, `macchiato`.
- **The request id is the host's own counter**, minted in `native/go/internal/host/host.go`
  (`h.requestSeq.Add(1)`, line 365) and echoed back. It carries no tab, no site and no
  setting, and answers only "which call is this".
- **No other transport exists.** Every packaged `.js` is asserted to contain no
  `fetch(`, `XMLHttpRequest`, `WebSocket`, `sendBeacon`, `EventSource` or `importScripts`;
  the manifest declares no `externally_connectable` and no network-providing permission.

The `hello` is a notification with no fields. It tells the host that a background page is
listening, which the host already observes from its own port state; a repeated `hello` says
a background page restarted. The host→extension direction is deliberately not minimized the
same way: it carries the daemon's compiled CSS, its exclusion list, its policy and its
diagnostic text. Those frames travel *into* the browser from the local application and are
not data the add-on collects or transmits.

## 3. Why `required: ["none"]` is justified

The taxonomy asks what the add-on "collects and transmits for storage and processing outside
the extension", and §6 adds the native-messaging clause. The add-on's entire outbound set is
section 2: two literal keys, one opaque counter and three literal categories. Mapping each
category to what would have to cross the port:

| Category | What would trigger it | Crosses? |
| --- | --- | --- |
| `authenticationInfo`, `financialAndPaymentInfo`, `healthInfo`, `personalCommunications`, `personallyIdentifyingInfo` | any credential, message, payment or identity data | no — no such value exists in the add-on, and no frame carries a free-text field |
| `browsingActivity`, `websiteActivity`, `websiteContent` | a URL, domain, page content, search term | no — Phase 22 removed `css-for`, the last frame that named a tab's flavour and domain; the gates assert no frame contains `http` or a domain, and the per-tab decision (which includes the host name) never leaves the browser |
| `locationInfo` | geolocation or an inferred location | no — the API is not used and no permission is declared |
| `bookmarksInfo`, `searchTerms` | bookmarks, search queries | no — no such API is used |
| `technicalAndInteraction` | device/browser info, **extension usage and settings data**, crash or error reports | no — the selected flavour, the exclusion list and the per-tab report stay in browser storage and the status page; the host's exclusion list is *received*, not transmitted; the refusal `reason` is a fixed category, not an error report; the badge's detail text never crosses the port |

Because no category is required, `none` is the accurate required declaration, and because
nothing is transmitted, §6.2.2's "clear way to control the add-on's data transmission" has
no subject and the older-Firefox custom-consent obligation ("if your extension collects
data…") does not attach. On Firefox 140 and later the declaration is what produces
Firefox's own "doesn't collect data" install text, which is §6.2.1's requirement to state
accurately "including when it does not collect data".

## 4. The two whitelisted linter warnings

`web-ext`/addons-linter 10.17.0 against the packaged manifest reports `0` errors, `0`
notices and exactly two warnings:

```
KEY_FIREFOX_UNSUPPORTED_BY_MIN_VERSION
  "strict_min_version" requires Firefox 128, which was released before version 140
  introduced support for "browser_specific_settings.gecko.data_collection_permissions".
KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION
  "strict_min_version" requires Firefox for Android 128, which was released before
  version 142 introduced support for "browser_specific_settings.gecko.data_collection_permissions".
```

Both are version-mismatch notices about the *declared minimum*, and both are expected here:

- The declaration is mandatory for a new AMO submission (MDN), so it must be present.
- Firefox 128 and 139 predate it, which is exactly what the warning says. The artifact
  installs and runs there: the **archive installed gate passed on Firefox 128.0esr with the
  key present** (391 assertions, full chain, cleanup), so an unknown property under `gecko`
  is not fatal on the declared minimum.
- The Android twin names a platform this artifact does not target: without a `gecko_android`
  sub-key the add-on is desktop-only (MDN), so Android's 142 is not part of the support
  contract.

`tools/native/package-extension.mjs` allows exactly these two codes and fails the build on
any other warning or error, so a new diagnostic cannot be mistaken for an accepted one. The
toolchain was moved from web-ext 8.9.0 to the exact pin 10.10.0 for this reason: addons-linter
7.x rejected the key as `DATA_COLLECTION_PERMISSIONS_PROP_RESERVED`, i.e. the older linter
did not know the declaration and would have blocked it (Phase 22 report).

## 5. Verification

| Step | Result |
| --- | --- |
| `verify-production-extension.mjs` on the artifact above | PASS — six files, ID/version, canonical ZIP, `none` declaration, no network transport, eleven `debug-*` requests refused, exact refusal categories that echo nothing, minimized frame set |
| `verify-routing.mjs` against the production file alone | PASS — 985 assertions including the frame-set section |
| `verify-host.mjs` (host refuses a sheet-by-name request; the port has no such request) | PASS — 70 assertions |
| `web-ext lint` on the packaged manifest | 0 errors, 0 notices, 2 documented warnings |
| Archive installed gate, Firefox 128.0esr with the declaration present | PASS — 391 assertions, full chain, cleanup |

## 6. Limitations and residual risk

- **No reviewer contact.** This is our reading of the published text at 2026-12-17; a
  Mozilla reviewer may still request a written data-flow statement. Section 2 is that
  statement, and it is enforced by gates rather than asserted here.
- **The `request` counter is still transmitted.** It is a host-minted ordinal with no
  content. A stricter reading of "handled outside the add-on" cannot be satisfied by any
  protocol that answers a request, because the id is what makes an answer an answer.
- **Message timing is observable.** The host can tell when a background page connected, a
  fact it observes from its own socket. No browsing behaviour is derivable from it.
- **Future changes must revisit this.** Any new field in a frame, any new transport or any
  new permission invalidates the declaration; the release contract
  (`native/release/config.json`) and the two frame gates are what make that impossible to do
  silently.
- **`message must be an object` is unreachable from the port.** It guards the handler's own
  boundary and is exercised only where the handler is called directly. Recorded here so a
  reviewer comparing the code with this document is not surprised.
