// The compatibility table: one row per adapter, generated from
// src/sites/*/meta.json so the documentation and the tree cannot disagree.
//
//   node tools/compatibility.mjs            # verify docs/maintenance/compatibility.md
//   node tools/compatibility.mjs --markdown # print the table
//   node tools/compatibility.mjs --write     # rewrite the table between the markers
//
// States and their criteria: tools/lib/compatibility.mjs and
// docs/maintenance/compatibility.md.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { adapters, extract, ROOT, STATES, table, withTable } from "./lib/compatibility.mjs";

const DOC = join(ROOT, "docs", "maintenance", "compatibility.md");
const rows = await adapters();

for (const row of rows) {
  if (!STATES.includes(row.status)) {
    console.error(`compatibility FAILED (1)\n  - ${row.slug}: meta.json declares status "${row.status}", expected one of ${STATES.join(", ")}`);
    process.exit(1);
  }
  if (row.status !== "supported" && !row.note) {
    console.error(`compatibility FAILED (1)\n  - ${row.slug}: status "${row.status}" needs a statusNote saying what is missing`);
    process.exit(1);
  }
}

if (process.argv.includes("--markdown")) {
  console.log(table(rows));
  process.exit(0);
}

const text = await readFile(DOC, "utf8").catch(() => null);
if (text === null) {
  console.error(`compatibility FAILED (1)\n  - ${DOC} is missing`);
  process.exit(1);
}

if (process.argv.includes("--write")) {
  await (await import("./lib/compatibility.mjs")).write(DOC, withTable(text, rows));
  console.log(`compatibility OK — rewrote the table for ${rows.length} adapter(s) in docs/maintenance/compatibility.md`);
  process.exit(0);
}

const documented = extract(text);
if (!documented) {
  console.error(`compatibility FAILED (1)\n  - docs/maintenance/compatibility.md has no compatibility-table markers`);
  process.exit(1);
}
if (documented !== table(rows)) {
  console.error("compatibility FAILED (1)\n  - the table in docs/maintenance/compatibility.md differs from src/sites/*/meta.json; run: npm run verify:compatibility -- --write");
  console.error(`  documented:\n${documented.split("\n").map((line) => `    ${line}`).join("\n")}`);
  process.exit(1);
}

console.log(
  `compatibility OK — ${rows.length} adapter(s): ${rows.map((row) => `${row.slug} (${row.status})`).join(", ")}; the documented table matches meta.json`,
);
