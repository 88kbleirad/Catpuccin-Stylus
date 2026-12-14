// Machine-readable codes in evidence screenshots: find them, classify them, and
// replace a credential-bearing one with opaque pixels before the screenshot can
// be committed.
//
// Why: the Telegram Web login screens render a QR code that encodes a
// `tg://login` token. Four committed screenshots carried one (they were
// ephemeral and bound to a browser profile that no longer exists, but a public
// repository is the wrong place for a credential-shaped payload;
// docs/design/decisions/0022-evidence-privacy.md). Every capture a gate takes now
// goes through `redactCaptured()`, and `npm run verify:evidence-privacy` re-reads
// the committed evidence and refuses a payload that is still decodable.
//
// The payload of a redacted code is never logged, printed or written down: the
// sidecar `docs/evidence/redactions.json` records its SHA-256 prefix, its class
// and the repaired region.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fillRect, pixelAt, readPng, textChunks, writePng } from "./png.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
export const SIDECAR = join(ROOT, "docs", "evidence", "redactions.json");

/** Payload classes that must never be published in a screenshot. */
const CREDENTIAL = [
  [/^tg:\/\/login/i, "credential:telegram-login-qr"],
  [/^otpauth:\/\//i, "credential:otp-qr"],
  [/^eyJ[A-Za-z0-9_-]{8,}\./, "credential:jwt"],
  [/^bearer\s/i, "credential:bearer"],
  [/(?:^|[?&#])(token|secret|client_secret|password|passwd|passcode|otp|code|session|authorization|auth|access_token|refresh_token)=/i, "credential:parameter"],
  [/^AIza[0-9A-Za-z_-]{10,}$/, "credential:api-key"],
  [/^gh[pousr]_[A-Za-z0-9]{16,}$/, "credential:github-token"],
];

export function classify(payload) {
  for (const [pattern, label] of CREDENTIAL) if (pattern.test(payload.trim())) return label;
  if (/^https?:\/\//i.test(payload.trim())) return "link";
  return "text";
}

export const digest = (payload) => createHash("sha256").update(payload).digest("hex").slice(0, 16);

function zbar() {
  try {
    execFileSync("zbarimg", ["--version"], { stdio: "ignore" });
    return "zbarimg";
  } catch {
    throw new Error(
      "zbarimg is required to redact machine-readable codes in evidence screenshots (Debian/Ubuntu: `apt-get install zbar-tools`, macOS: `brew install zbar`). " +
        "Set CATPPUCCIN_ALLOW_UNREDACTED=1 only to debug a gate locally — an unredacted credential must never be committed.",
    );
  }
}

export const zbarAvailable = () => {
  try {
    zbar();
    return true;
  } catch {
    return false;
  }
};

/** Every barcode/QR symbol in an image: `{ type, payload, rect }`. */
export function scanCodes(path) {
  let xml = "";
  try {
    xml = execFileSync(zbar(), ["--xml", "-q", path], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  } catch (error) {
    // zbarimg exits 4 when there is nothing to read: no symbols, not a failure.
    if (error.status !== 4) throw error;
    return [];
  }
  const codes = [];
  for (const symbol of xml.matchAll(/<symbol\s+type='([^']*)'[^>]*>([\s\S]*?)<\/symbol>/g)) {
    const [, type, body] = symbol;
    const payload = body.match(/<data>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/data>/)?.[1] ?? "";
    // zbar reports the symbol's corners as one `<polygon points='+x,+y …'/>`
    // (older builds emit `<point x='' y=''/>` children); both spellings are read.
    const points = [];
    for (const polygon of body.matchAll(/<polygon\s+points='([^']*)'/g)) {
      for (const point of polygon[1].trim().split(/\s+/)) {
        const [x, y] = point.split(",");
        if (x !== undefined && y !== undefined) points.push({ x: Number(x), y: Number(y) });
      }
    }
    for (const point of body.matchAll(/<point\s+x='(-?\d+)'\s+y='(-?\d+)'/g)) points.push({ x: Number(point[1]), y: Number(point[2]) });
    if (!points.length) continue;
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    codes.push({
      type,
      payload,
      rect: { left: Math.min(...xs), top: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) },
    });
  }
  return codes;
}

/** The most common colour on the ring just outside `rect`: what the code sat on. */
function surroundColour(image, rect, pad) {
  const counts = new Map();
  const sample = (x, y) => {
    if (x < 0 || y < 0 || x >= image.width || y >= image.height) return;
    const key = pixelAt(image, Math.round(x), Math.round(y)).join(",");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  const step = Math.max(1, Math.round((rect.width + rect.height) / 60));
  for (let x = rect.left - pad; x <= rect.left + rect.width + pad; x += step) {
    sample(x, rect.top - pad);
    sample(x, rect.top + rect.height + pad);
  }
  for (let y = rect.top - pad; y <= rect.top + rect.height + pad; y += step) {
    sample(rect.left - pad, y);
    sample(rect.left + rect.width + pad, y);
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "255,255,255";
  return best.split(",").map(Number);
}

/**
 * Redact every credential-bearing code in `path`, in place, with opaque pixels.
 * Returns `{ redacted, notes }` with no payload in either: a class, a digest and
 * the region only. Expands the covered region until the code no longer decodes.
 */
export function redactFile(path, { pad = 4 } = {}) {
  const redacted = [];
  const notes = [];
  const codes = scanCodes(path);
  let image = codes.length ? readPng(readFileSync(path)) : null;

  for (const code of codes) {
    const label = classify(code.payload);
    if (label === "link" || label === "text") {
      notes.push({ file: path, class: label, type: code.type, payloadSha256: digest(code.payload), bytes: code.payload.length });
      continue;
    }
    let rect = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const grow = pad * 2 ** attempt;
      const colour = surroundColour(image, code.rect, Math.max(grow, 2));
      rect = fillRect(image, { left: code.rect.left - grow, top: code.rect.top - grow, width: code.rect.width + grow * 2, height: code.rect.height + grow * 2 }, colour);
      writeFileSync(path, writePng(image));
      if (!scanCodes(path).some((found) => classify(found.payload) === label || found.payload === code.payload)) break;
      image = readPng(readFileSync(path));
    }
    redacted.push({ file: path, class: label, type: code.type, payloadSha256: digest(code.payload), bytes: code.payload.length, region: rect, method: "opaque-pixel-replacement" });
  }
  return { redacted, notes };
}

/** Text chunks of a PNG that carry a credential-shaped string. */
export function sensitiveMetadata(path) {
  const found = [];
  for (const { type, text } of textChunks(readFileSync(path))) {
    const label = classify(text.trim());
    if (label.startsWith("credential")) found.push({ type, class: label, payloadSha256: digest(text), bytes: text.length });
  }
  return found;
}

const relative = (path) => (path.startsWith(ROOT) ? path.slice(ROOT.length + 1) : path);

/** Append redaction records to the evidence sidecar (never a payload). */
export function recordRedactions(all, at = new Date().toISOString().slice(0, 10)) {
  // Only evidence inside the repository is recorded; a scratch capture in /tmp
  // is redacted the same way but has nothing to document.
  const entries = all.filter((entry) => entry.file.startsWith(`${ROOT}/`));
  if (!entries.length) return;
  const current = existsSync(SIDECAR) ? JSON.parse(readFileSync(SIDECAR, "utf8")) : null;
  const sidecar = current ?? {
    generatedBy: "tools/lib/redact.mjs",
    note: "Screenshots whose machine-readable codes carried a credential: the region is replaced with opaque pixels and the payload is recorded as a SHA-256 prefix only. Nothing here is reversible; see docs/design/decisions/0022-evidence-privacy.md.",
    entries: [],
  };
  for (const entry of entries) {
    const file = relative(entry.file);
    if (sidecar.entries.some((existing) => existing.file === file && existing.payloadSha256 === entry.payloadSha256)) continue;
    sidecar.entries.push({ file, at, class: entry.class, type: entry.type, method: entry.method, payloadSha256: entry.payloadSha256, bytes: entry.bytes, region: entry.region });
  }
  sidecar.entries.sort((a, b) => a.file.localeCompare(b.file));
  writeFileSync(SIDECAR, `${JSON.stringify(sidecar, null, 2)}\n`);
}

/**
 * The capture-path hook: every `page.screenshot()` runs this before the file can
 * be committed. Without zbarimg the gate fails instead of writing an unredacted
 * screenshot (an explicit escape hatch exists for local debugging).
 */
export function redactCaptured(path) {
  const allowUnredacted = process.env.CATPPUCCIN_ALLOW_UNREDACTED === "1";
  if (!zbarAvailable()) {
    if (allowUnredacted) {
      console.warn(`  warning: CATPPUCCIN_ALLOW_UNREDACTED=1 and no zbarimg — ${relative(path)} is NOT redacted`);
      return { redacted: [], notes: [] };
    }
    zbar(); // throws with the install instructions
  }
  const { redacted, notes } = redactFile(path);
  recordRedactions(redacted);
  for (const entry of redacted) {
    console.log(`  redacted ${entry.class} in ${relative(entry.file)} (payload sha256 ${entry.payloadSha256}…, ${entry.bytes} bytes, region ${entry.region.width}x${entry.region.height})`);
  }
  for (const note of notes) {
    console.log(`  note: ${relative(note.file)} carries a readable ${note.type} (${note.class}, payload sha256 ${note.payloadSha256}…, ${note.bytes} bytes) — not a credential, left as captured`);
  }
  return { redacted, notes };
}
