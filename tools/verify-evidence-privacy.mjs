// Evidence privacy gate: nothing intended for publication may carry a credential
// in a form a machine can read back.
//
//   node tools/verify-evidence-privacy.mjs            # verify (fails on a credential)
//   node tools/verify-evidence-privacy.mjs --redact   # repair in place, then verify
//
// What it reads:
//
//   1. every PNG under `docs/evidence/` — barcode and QR symbols are decoded with
//      zbarimg and classified; a credential-shaped payload fails the gate, a
//      public link or plain text is reported as a note. The surrounding visual
//      evidence is not touched: only the symbol's own region is replaced when it
//      fails (tools/lib/redact.mjs).
//   2. the PNG text chunks (tEXt/iTXt/zTXt) — the same classification, because
//      metadata travels with the image.
//   3. `docs/evidence/redactions.json` — every redaction on record must still
//      describe a file whose credential payload is gone. A restored, unredacted
//      copy of a redacted screenshot fails here.
//
// Payloads are never printed: a class, a byte count and a SHA-256 prefix identify
// them (docs/design/decisions/0022-evidence-privacy.md).
//
// Everything a gate captures goes through the same code path at capture time
// (`redactCaptured` in tools/lib/cdp.mjs), so this gate normally has nothing to
// repair — it is the check that the mechanism held.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { classify, digest, redactFile, recordRedactions, scanCodes, sensitiveMetadata, SIDECAR, zbarAvailable } from "./lib/redact.mjs";

const ROOT = join(import.meta.dirname, "..");
const REDACT = process.argv.includes("--redact");

const failures = [];
const fail = (scope, message) => failures.push(`${scope}: ${message}`);
const notes = [];

if (!zbarAvailable()) {
  console.error("evidence privacy gate FAILED (1)");
  console.error("  - zbarimg is required to read machine-readable codes (Debian/Ubuntu: `apt-get install zbar-tools`, macOS: `brew install zbar`)");
  process.exit(1);
}

// Every screenshot in the repository, not only the ones under docs/evidence/:
// they are all published, and one captured before this gate existed is how the
// Telegram QR reached the checkpoint. Untracked captures are included so a fresh
// one is checked before it can be staged.
const screenshots = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "*.png"], { cwd: ROOT, encoding: "utf8" })
  .split("\n")
  .filter(Boolean)
  .sort();

let symbols = 0;
const repaired = [];
for (const file of screenshots) {
  const path = join(ROOT, file);
  for (const entry of sensitiveMetadata(path)) {
    fail("metadata", `${file}: ${entry.type} carries a credential-shaped string (${entry.class}, sha256 ${entry.payloadSha256}…, ${entry.bytes} bytes)`);
  }
  let codes = scanCodes(path);
  symbols += codes.length;
  const credentials = codes.filter((code) => classify(code.payload).startsWith("credential"));
  if (!credentials.length) {
    for (const code of codes) {
      notes.push(`${file}: readable ${code.type} carrying ${classify(code.payload)} (sha256 ${digest(code.payload)}…, ${code.payload.length} bytes), left as captured`);
    }
    continue;
  }
  if (!REDACT) {
    for (const code of credentials) {
      fail("screenshot", `${file}: readable ${code.type} carrying ${classify(code.payload)} (sha256 ${digest(code.payload)}…, ${code.payload.length} bytes) — run \`npm run verify:evidence-privacy -- --redact\``);
    }
    continue;
  }
  const { redacted } = redactFile(path);
  recordRedactions(redacted);
  repaired.push(...redacted);
  codes = scanCodes(path);
  for (const code of codes.filter((entry) => classify(entry.payload).startsWith("credential"))) {
    fail("screenshot", `${file}: a credential (${classify(code.payload)}) is still readable after redaction`);
  }
}

if (repaired.length) {
  for (const entry of repaired) console.log(`  redacted ${entry.class} in ${entry.file.replace(`${ROOT}/`, "")} (payload sha256 ${entry.payloadSha256}…, ${entry.bytes} bytes, region ${entry.region.width}x${entry.region.height})`);
}

// The record must stay true: a file listed as redacted cannot decode a credential any more.
if (!REDACT) {
  const sidecar = existsSync(SIDECAR) ? JSON.parse(readFileSync(SIDECAR, "utf8")) : { entries: [] };
  for (const entry of sidecar.entries) {
    const path = join(ROOT, entry.file);
    const stillThere = scanCodes(path).some((code) => digest(code.payload) === entry.payloadSha256);
    if (stillThere) fail("sidecar", `${entry.file} is recorded as redacted (${entry.class}, sha256 ${entry.payloadSha256}…) but that payload is readable again`);
  }
  if (!sidecar.entries.length) notes.push("docs/evidence/redactions.json lists no redaction (nothing to repair)");
}

if (failures.length) {
  console.error(`evidence privacy gate FAILED (${failures.length})`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
for (const note of notes) console.log(`  note: ${note}`);
console.log(
  `verify-evidence-privacy OK — ${screenshots.length} screenshot(s) and their metadata read back; ${symbols} machine-readable symbol(s) inspected, none carrying a credential${REDACT ? `; ${repaired.length} region(s) repaired` : ""}`,
);
