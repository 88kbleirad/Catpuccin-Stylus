// Acceptance gate for the phase 0 audit (docs/audit/).
//
//   node tools/audit/check.mjs
//
// Asserts, against the export and the generated inventory:
//   1. every style of the export is in docs/audit/style-inventory.json (32/32),
//      with the same ids as the export;
//   2. every style id is accounted for in docs/audit/baseline.md (accounting
//      table) and in docs/audit/compatibility-matrix.md (measurements table);
//   3. the four deliverables exist and carry the sections this phase promised;
//   4. the risk register's summary and its R-xx sections agree;
//   5. totals in the inventory are internally consistent (local + remote, etc.);
//   6. the only section without a scope is the known one (R-02), so a new
//      globally applied section fails this gate instead of shipping silently.

import { readFile } from "node:fs/promises";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const AUDIT = join(ROOT, "docs", "audit");
const EXPORT = process.argv[2] ?? "stylus-2026-12-11-12-58.json";

const failures = [];
const fail = (message) => failures.push(message);
const check = (condition, message) => {
  if (!condition) fail(message);
};

const read = (path) => readFile(join(ROOT, path), "utf8");
const readJson = async (path) => JSON.parse(await read(path));

const exportStyles = (await readJson(EXPORT)).filter((entry) => entry && typeof entry === "object" && "sections" in entry);
const inventory = await readJson("docs/audit/style-inventory.json");
const docs = {
  baseline: await read("docs/audit/baseline.md"),
  risks: await read("docs/audit/risk-register.md"),
  matrix: await read("docs/audit/compatibility-matrix.md"),
};

// 1. coverage -----------------------------------------------------------------

const exportIds = exportStyles.map((s) => s.id).sort((a, b) => a - b);
const inventoryIds = inventory.styles.map((s) => s.id).sort((a, b) => a - b);
check(
  JSON.stringify(exportIds) === JSON.stringify(inventoryIds),
  `inventory ids do not match the export: missing=[${exportIds.filter((id) => !inventoryIds.includes(id))}] extra=[${inventoryIds.filter((id) => !exportIds.includes(id))}]`,
);
check(inventory.totals.styles === exportIds.length, `inventory.totals.styles=${inventory.totals.styles} but the export holds ${exportIds.length} styles`);

// 2. every style accounted for in the docs ------------------------------------

for (const id of exportIds) {
  const row = new RegExp(`^\\|\\s*${id}\\s*\\|`, "m");
  check(row.test(docs.baseline), `baseline.md has no accounting row for style ${id}`);
  check(row.test(docs.matrix), `compatibility-matrix.md has no measurement row for style ${id}`);
}

// 3. required sections --------------------------------------------------------

const required = {
  baseline: ["## Scope and method", "## Corpus accounting", "## Documented claims vs verified results", "## Limitations of this audit"],
  risks: ["## R-01", "## R-11", "Evidence:"],
  matrix: ["## Reachability probe (evidence)", "## Classification criteria", "## Domain matrix", "## Migration order proposed by this audit", "## Acceptance gate for this phase"],
};
for (const [name, headings] of Object.entries(required)) {
  for (const heading of headings) {
    check(docs[name].includes(heading), `docs/audit/${name}.md is missing: ${heading}`);
  }
}

// 4. risk register consistency ------------------------------------------------

const riskSections = [...docs.risks.matchAll(/^## (R-\d\d) /gm)].map((m) => m[1]).sort();
const summaryRows = [...docs.risks.matchAll(/^\| (R-\d\d) \|/gm)].map((m) => m[1]).sort();
check(riskSections.length > 0, "risk-register.md has no R-xx sections");
check(
  JSON.stringify(riskSections) === JSON.stringify(summaryRows),
  `risk-register.md summary lists [${summaryRows}] but the sections are [${riskSections}]`,
);

// 5. inventory consistency ----------------------------------------------------

const { totals } = inventory;
check(totals.styles === totals.local + totals.remote, "totals.styles != local + remote");
check(totals.styles === totals.enabled + totals.disabled, "totals.styles != enabled + disabled");
check(totals.withConfig <= totals.styles, "withConfig exceeds the style count");
check(
  Math.abs(totals.sectionCodeKib + totals.sourceCodeKib - totals.codeKib) < 1,
  `totals.codeKib=${totals.codeKib} does not match sections ${totals.sectionCodeKib} + source ${totals.sourceCodeKib}`,
);
check(inventory.styles.every((s) => s.metrics || s.code.analyzed === false), "a style has neither metrics nor an explicit reason");

// 6. scope guard --------------------------------------------------------------

const unscoped = inventory.styles.flatMap((s) => s.scopeSummary.unscopedSections.map((index) => `${s.id}#${index}`));
check(
  JSON.stringify([...unscoped].sort()) === JSON.stringify(["77#0"]),
  `unexpected set of sections without a scope: [${unscoped}] (R-02 expects exactly 77#0)`,
);

if (failures.length) {
  console.error(`audit gate FAILED (${failures.size ?? failures.length})`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  `audit gate OK — ${exportIds.length} styles accounted for, ${riskSections.length} risks, ${docs.matrix.split("\n").length} matrix lines`,
);
