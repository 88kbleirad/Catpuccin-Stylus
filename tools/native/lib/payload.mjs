// Payload equality between the reproducible unsigned candidate and the AMO-signed artifact.
//
// AMO's signing service re-serializes `manifest.json` while signing: the JSON it carries is
// identical (same keys, same values, same order after canonicalization) but the bytes are
// not, so `diff -r` reports a difference that is not a payload change. Every other payload
// file must be byte-identical, and the manifest must be canonically equal; `META-INF/` is
// the signature block itself and never part of the payload.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const MANIFEST = "manifest.json";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Stable JSON: object keys sorted, arrays in order — `jq -S` semantics.
const canonical = (value) =>
  value === null || typeof value !== "object"
    ? JSON.stringify(value)
    : Array.isArray(value)
      ? `[${value.map(canonical).join(",")}]`
      : `{${Object.keys(value)
          .sort()
          .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
          .join(",")}}`;

function walk(dir, base = dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, base, out);
    else if (statSync(path).isFile()) out.push(relative(base, path));
  }
  return out;
}

export function comparePayload(candidateDir, signedDir) {
  const candidate = walk(candidateDir).sort();
  const signed = walk(signedDir)
    .filter((name) => !name.startsWith("META-INF/"))
    .sort();
  const problems = [];
  for (const name of signed) if (!candidate.includes(name)) problems.push(`not in the candidate: ${name}`);
  let manifest = null;
  for (const name of candidate) {
    if (!signed.includes(name)) {
      problems.push(`missing from the signed artifact: ${name}`);
      continue;
    }
    const candidateBytes = readFileSync(join(candidateDir, name));
    const signedBytes = readFileSync(join(signedDir, name));
    if (name === MANIFEST) {
      const equal = canonical(JSON.parse(candidateBytes)) === canonical(JSON.parse(signedBytes));
      manifest = {
        candidateSha256: sha256(candidateBytes),
        signedSha256: sha256(signedBytes),
        canonicalEqual: equal,
        reserializedByAMO: !candidateBytes.equals(signedBytes),
      };
      if (!equal) problems.push(`manifest content differs from the candidate (canonical JSON)`);
      continue;
    }
    if (!candidateBytes.equals(signedBytes)) problems.push(`payload differs: ${name}`);
  }
  return { ok: problems.length === 0, problems, manifest, files: candidate.length };
}
