# 0022 — Evidence privacy: no credential may be capturable

Status: accepted (pre-push remediation of phase 10.1).

## Claim

A screenshot is evidence, evidence is published, and a machine-readable code in a
screenshot can carry a credential. Four committed screenshots of Telegram Web's
login screen encoded `tg://login` QR codes, and every `page.screenshot()` a gate
takes now passes through redaction before the file can be committed, with
`npm run verify:evidence-privacy` as the check that the mechanism held. Payloads
are never written down: the record keeps a class, a byte count and a SHA-256
prefix.

## Evidence

* **The defect**: `zbarimg --raw` decoded a QR code in four files —
  `docs/evidence/web.telegram.org/live-rendered-{a,k}-{latte,mocha}-mauve-sw1.png`
  — carrying `tg://login?token=…` payloads (63 bytes each; the two `/k` files
  share one, they are the same page load).
* **Review of the rest**: all 117 screenshots were read back with OCR
  (tesseract), barcode decoding (zbar) and PNG metadata inspection: no other
  credential payload, no e-mail address, no phone number and no account handle in
  any of them. One screenshot is a uniform blank capture
  (`docs/evidence/install/experimental/facebook.com-before.png`, one colour).
  Three files carry a QR code that resolves to `https://x.com/download?ct=x-lite-qr-code`
  — a public marketing link, classified `link` and left as captured.
* **Provenance**: every gate spawns Chromium with a temporary profile
  (`tools/lib/cdp.mjs`), and the install gate with a profile it creates itself, so
  no screenshot was taken inside an authenticated session; the Telegram tokens
  belonged to a browser that no longer existed and expire by design. That is why
  this is a privacy defect rather than an account compromise — and why it is
  still not something to publish.
* **Why nothing caught it**: the evidence was collected, the payload was never
  text (`git grep` for `tg://login` in the text artifacts returns nothing), and no
  gate looked at pixels.

## Mechanism

* **`tools/lib/png.mjs`** — a dependency-free PNG reader/writer (8-bit greyscale,
  RGB, RGBA, non-interlaced; ancillary chunks carried through), enough to paint a
  rectangle without an image library.
* **`tools/lib/redact.mjs`** — reads the symbols with `zbarimg --xml`, classifies
  each payload (`credential:telegram-login-qr`, `credential:otp-qr`,
  `credential:jwt`, `credential:bearer`, `credential:parameter`, `credential:api-key`,
  `credential:github-token`, else `link`/`text`), and for a credential replaces the
  symbol's region with **opaque pixels** in the colour of its surroundings —
  no blur, no reversible transform. It re-decodes after writing and grows the
  region until nothing is readable (measured: the code's 258×258 area becomes a
  266×266 fill).
* **Capture path**: `sessionOf().screenshot()` in `tools/lib/cdp.mjs` calls
  `redactCaptured(path)` before returning, so every gate — live, rendered,
  install, generic — redacts as it captures. Without `zbarimg` a capture
  **fails** with the install instructions; `CATPPUCCIN_ALLOW_UNREDACTED=1` is the
  documented escape hatch for local debugging only.
* **The record**: `docs/evidence/redactions.json` lists file, date, class, symbol
  type, method, payload digest, byte count and region — never the payload.
* **`tools/verify-evidence-privacy.mjs`** reads every screenshot in the repository
  (tracked and untracked), fails on any credential-shaped payload or PNG text
  chunk, reports public links as notes, and fails if a file recorded as redacted
  decodes its payload again. `--redact` repairs in place through the same code
  path.

## Alternatives considered

* **Blur or pixelate the region.** Rejected: a blur is a reversible transform for
  this content class (the QR's modules are recoverable from a mild blur) and it
  leaves the payload visually present. Opaque replacement is the only honest one.
* **Crop the screenshot or drop it.** Rejected: it removes the evidence that the
  page was themed at all; the surrounding frame and the fill keep it.
* **Stop screenshotting pages that ask for a login.** Rejected: the login screens
  are exactly where a theme's readability matters, and the rule has to hold for
  pages nobody has classified yet.
* **Record the payload "for verification".** Rejected: the record is published.
  A digest proves identity without publishing anything.
* **Only document the four files.** Rejected: they were captured by a gate that
  will run again.

## Verification

* **Before**: `npm run verify:evidence-privacy` failed with the four files named
  by class and digest. **After** `--redact`: `zbarimg --raw` returns nothing for
  all four, and the gate passes over 117 screenshots with three `link` notes.
* **Surrounding evidence preserved**: comparing each redacted file with the
  original, the pixel difference is confined to the recorded region (verified with
  PIL over the full 1280×1000 frame — every pixel outside the region is
  identical), and the painted region is a single uniform colour.
* **Capture path, end to end**: a headless Chromium session loaded the *original*
  screenshot (which still carries a decodable QR in a scratch copy) and called
  `page.screenshot()`: the hook redacted the region during capture and the
  resulting file decodes **0** symbols.
* **Sidecar**: contains only digests, classes, regions and byte counts — `grep -c 'tg://\|token=\|AQI' docs/evidence/redactions.json` is 0.

## Limitations

* Redaction needs `zbarimg` (Debian/Ubuntu `zbar-tools`, macOS `zbar`); the CI
  static job installs it, and a capture without it fails rather than publishing.
* The gate classifies **machine-readable** content: symbol payloads and PNG text
  chunks. It cannot see a credential rendered as plain text inside an image —
  that was covered once by an OCR review (this record's evidence section), not by
  a reproducible gate, because OCR output is not stable enough to assert on.
* Photographic content (thumbnails, video frames, avatars) is not semantically
  reviewed; every capture here is of a logged-out page in a temporary profile.
* A payload redacted in the working tree still exists in git objects created
  before the remediation. The checkpoint that carried them was amended before the
  first push and its objects pruned, so neither the branch nor the local object
  store holds an unredacted copy; a clone made *before* the amend would still have
  one, and the token was single-use and bound to a browser profile that no longer
  exists.
