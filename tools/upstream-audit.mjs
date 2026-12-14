// Reproducible obsolescence audit: reads the committed upstream snapshots
// (tools/upstream-snapshot.mjs) and checks each adapter against them. No network.
//
//   node tools/upstream-audit.mjs [--fail] [--only <slug,…>]
//
// Findings, per adapter:
//   * a custom property the adapter declares or reads that the live snapshot does
//     not contain — a token the site has dropped or renamed (hard finding);
//   * a class, id, data-e2e value or class* fragment the adapter's selectors name
//     that appears in neither the fetched HTML nor the site's selectors (soft: a
//     component can be behind JavaScript, so this is evidence, not a verdict);
//   * a site whose fetched HTML is a client-rendered shell: nothing to compare,
//     and the real DOM is measured by tools/verify-live-rendered.mjs instead.
//
// Writes docs/evidence/upstream/report.md and exits 1 when a hard finding exists
// and --fail is passed (the scheduled workflow uses the exit code).

import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const SITES = join(ROOT, "src", "sites");
const EVIDENCE = join(ROOT, "docs", "evidence", "upstream");
const rest = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = rest.indexOf(name);
  return i === -1 ? fallback : rest[i + 1];
};
const FAIL = rest.includes("--fail");
const ONLY = (arg("--only", "") || "").split(",").map((value) => value.trim()).filter(Boolean);

const readOrNull = (path) => readFile(path, "utf8").then(JSON.parse).catch(() => null);

const markers = (style) => {
  const found = { classes: new Set(), ids: new Set(), attributes: new Set() };
  const selectorText = style
    .replace(/\/\/.*$/gm, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => /[{,]\s*$/.test(line.trim()))
    .join(" ");
  for (const [, value] of selectorText.matchAll(/\[class\*=["']([^"']+)["']\]/g)) found.classes.add(value);
  for (const [, value] of selectorText.matchAll(/\[data-([\w-]+)\s*[*^$~|]?=\s*["']([^"']+)["']\]/g)) found.attributes.add(`data-${value.includes("=") ? value.split("=").slice(0, 1)[0] : value}`);
  for (const [, value] of selectorText.matchAll(/\[data-([\w-]+)(?:[*^$~|]?=|\])/g)) found.attributes.add(`data-${value}`);
  for (const [, value] of selectorText.matchAll(/\.([a-zA-Z][\w-]{2,})/g)) found.classes.add(value);
  for (const [, value] of selectorText.matchAll(/#([a-zA-Z][\w-]{2,})/g)) found.ids.add(value);
  return found;
};

const slugs = (await readdir(SITES, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .filter((slug) => !ONLY.length || ONLY.includes(slug))
  .sort();

const rows = [];
const hardFindings = [];
const softFindings = [];
const notes = [];

for (const slug of slugs) {
  const snapshot = await readOrNull(join(EVIDENCE, slug, "snapshot.json"));
  const inventory = await readOrNull(join(EVIDENCE, slug, "inventory.json"));
  const style = await readFile(join(SITES, slug, "style.less"), "utf8");
  const row = { slug, status: snapshot?.status ?? "no snapshot", tokens: 0, obsoleteTokens: [], missingMarkers: [], bundles: snapshot?.bundles?.length ?? 0 };

  if (!snapshot) {
    row.status = "no snapshot";
    notes.push(`${slug}: no snapshot committed; run npm run upstream:snapshot`);
    rows.push(row);
    continue;
  }
  if (snapshot.status !== "ok") {
    row.status = `unreachable (${snapshot.error ?? snapshot.httpStatus})`;
    notes.push(`${slug}: not reachable from this environment, so nothing is compared (${snapshot.error ?? snapshot.httpStatus})`);
    rows.push(row);
    continue;
  }
  // A page that served no stylesheet is a shell: whatever the adapter targets is
  // built by JavaScript afterwards, so there is nothing here to compare it with
  // (tools/verify-live-rendered.mjs measures those sites instead).
  const shell = !(snapshot.bundles ?? []).filter((bundle) => bundle.sha256).length;
  if (shell) {
    row.status = "client-rendered shell";
    notes.push(`${slug}: the fetched HTML served no stylesheet; the site renders its DOM with JavaScript, so measure it with npm run verify:live:rendered`);
    rows.push(row);
    continue;
  }

  const declared = new Set(inventory.customProperties ?? []);
  // Comments explain conventions; they are not declarations. Only a token the
  // adapter *reads* can be obsolete, and one the adapter declares itself may be
  // its own addition (a token a shadow root has to read, for instance).
  const code = style.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  const own = new Set([...code.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map(([, name]) => name));
  const used = new Set([...code.matchAll(/var\(\s*(--[\w-]+)/g)].map(([, name]) => name).filter((name) => !own.has(name)));
  row.tokens = used.size;
  for (const token of [...used].sort()) {
    if (!declared.has(token)) {
      row.obsoleteTokens.push(token);
      hardFindings.push(`${slug}: ${token} is not declared by the live snapshot any more`);
    }
  }

  // Markers are compared against what the fetched HTML named and the selectors the
  // site's stylesheets define — never against the page source, which is not kept.
  const named = new Set([
    ...(snapshot.markers?.classes ?? []),
    ...(snapshot.markers?.ids ?? []),
    ...(snapshot.markers?.attributes ?? []),
    ...(inventory.selectors ?? []),
  ].map((value) => value.toLowerCase()));
  const selectorText = (inventory.selectors ?? []).join(" ").toLowerCase();
  const found = markers(code);
  for (const [kind, values] of Object.entries(found)) {
    for (const value of [...values].sort()) {
      if (value.length < 4) continue;
      const needle = value.toLowerCase();
      if (named.has(needle) || selectorText.includes(needle)) continue;
      const label = kind === "attributes" ? needle : kind === "ids" ? `#${value}` : `.${value}`;
      row.missingMarkers.push(label);
      softFindings.push(`${slug}: ${label} appears in neither the fetched HTML nor the site's selectors`);
    }
  }
  rows.push(row);
}

const date = new Date().toISOString().slice(0, 10);
const report = [
  "# Upstream change report",
  "",
  `Generated by \`npm run upstream:audit\` on ${date} from the committed snapshots in this directory.`,
  "A selector that is absent from a fetched page is evidence, not a verdict: it can live behind JavaScript or on another page family.",
  "",
  "| adapter | snapshot | bundles | tokens compared | obsolete tokens | markers not found |",
  "| --- | --- | --- | --- | --- | --- |",
  ...rows.map(
    (row) =>
      `| \`${row.slug}\` | ${row.status} | ${row.bundles} | ${row.tokens} | ${row.obsoleteTokens.length ? row.obsoleteTokens.map((token) => `\`${token}\``).join(", ") : "none"} | ${row.missingMarkers.length ? row.missingMarkers.slice(0, 12).map((marker) => `\`${marker}\``).join(", ") + (row.missingMarkers.length > 12 ? ` … +${row.missingMarkers.length - 12}` : "") : "none"} |`,
  ),
  "",
  "## Notes",
  "",
  ...(notes.length ? notes.map((note) => `* ${note}`) : ["* none"]),
  "",
  "## Hard findings",
  "",
  ...(hardFindings.length ? hardFindings.map((finding) => `* ${finding}`) : ["* none"]),
  "",
  "## Soft findings (markers not found)",
  "",
  ...(softFindings.length ? softFindings.map((finding) => `* ${finding}`) : ["* none"]),
  "",
].join("\n");

await writeFile(join(EVIDENCE, "report.md"), report);

for (const row of rows) {
  console.log(
    `  ${row.slug}: ${row.status} — ${row.tokens} token(s) compared, ${row.obsoleteTokens.length} obsolete, ${row.missingMarkers.length} marker(s) not found`,
  );
}
for (const note of notes) console.log(`  note: ${note}`);
console.log(`upstream report: docs/evidence/upstream/report.md`);

if (hardFindings.length && FAIL) {
  console.error(`upstream-audit FAILED (${hardFindings.length})`);
  for (const finding of hardFindings) console.error(`  - ${finding}`);
  process.exit(1);
}
console.log(
  `upstream-audit OK — ${rows.length} adapter(s) audited: ${hardFindings.length} obsolete token(s), ${softFindings.length} selector marker(s) not found${FAIL ? " (--fail)" : ""}`,
);