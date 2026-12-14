// Reports what the Stylus migration baseline contains, so every porting
// decision in docs/baseline-inventory.md can be reproduced:
//
//   node tools/audit-baseline.mjs
//
// Reads the exported Stylus JSON that AGENTS.md designates as the migration
// baseline. Read-only: it never writes to the baseline.

import { readFile } from "node:fs/promises";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const FILE = process.argv[2] ?? "stylus-2026-12-11-12-58.json";

const parsed = JSON.parse(await readFile(join(ROOT, FILE), "utf8"));
const styles = parsed.filter((entry) => entry && typeof entry === "object" && "sections" in entry);

const code = (style) => style.sections.map((section) => section.code ?? "").join("\n");
const domains = (style) => [...new Set(style.sections.flatMap((s) => s.domains ?? []))].sort();
const count = (text, re) => (text.match(re) ?? []).length;

const rows = styles.map((style) => {
  const css = code(style);
  return {
    id: style.id,
    name: style.name ?? "(unnamed)",
    remote: (style.url ?? "").trim() || (css.trim() === "" ? "(empty)" : ""),
    enabled: style.enabled,
    kib: css.length / 1024,
    sections: style.sections.length,
    domains: domains(style),
    hex: new Set(css.match(/#[0-9a-f]{6}\b/gi) ?? []).size,
    ctpVars: new Set(css.match(/--ctp-[\w-]+/g) ?? []).size,
    paletteVars: new Set(css.match(/--[\w-]+/g) ?? []).size,
    important: count(css, /!important/g),
    universal: count(css, /(^|[\s,{])\*(?=[\s,{:])/gm),
    userVars: count(css, /==UserStyle==|@var\s/g),
    rolePicks: count(css, /--[\w-]+-(?:base|mantle|crust|surface\d|overlay\d)\s*:/g),
    text: css,
  };
});

const pad = (value, width) => String(value).padEnd(width);
const num = (value, width) => String(value).padStart(width);

console.log(`baseline: ${FILE}`);
console.log(`${rows.length} styles, ${rows.reduce((sum, r) => sum + r.kib, 0).toFixed(0)} KiB of code\n`);
console.log(
  `${num("id", 3)} ${num("on", 2)} ${num("KiB", 6)} ${num("sec", 3)} ${num("hex", 4)} ${num("ctp", 4)} ${num("vars", 4)} ${num("imp", 5)} ${num("*", 4)} ${num("cfg", 4)}  name  —  domains`,
);

for (const r of rows.sort((a, b) => a.id - b.id)) {
  const target = r.domains.length
    ? r.domains.join(",")
    : r.remote
      ? `(remote install: ${r.remote})`
      : "(no domain: applies everywhere)";
  console.log(
    `${num(r.id, 3)} ${num(r.enabled ? "y" : "n", 2)} ${num(r.kib.toFixed(1), 6)} ${num(r.sections, 3)} ${num(r.hex, 4)} ${num(r.ctpVars, 4)} ${num(r.paletteVars, 4)} ${num(r.important, 5)} ${num(r.universal, 4)} ${num(r.userVars, 4)}  ${r.name}  —  ${target}`,
  );
}

console.log("\nstyles covering the same domain (consolidation candidates):");
const byDomain = new Map();
for (const r of rows) for (const d of r.domains) byDomain.set(d, [...(byDomain.get(d) ?? []), r.id]);
for (const [domain, ids] of [...byDomain].filter(([, ids]) => ids.length > 1).sort()) {
  console.log(`  ${pad(domain, 28)} ${ids.join(", ")}`);
}

console.log("\nlocal styles with no domain (applied to every page — regression risk):");
for (const r of rows.filter((r) => r.domains.length === 0 && !r.remote)) {
  console.log(`  ${num(r.id, 3)} ${r.kib.toFixed(1)} KiB`);
}

// Jaccard similarity over non-empty, non-comment lines. A cheap, reproducible
// proxy for "these two styles are the same work": 1.0 means identical.
const lines = new Map(
  rows.map((r) => [
    r.id,
    new Set(
      r.text
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("/*") && !l.startsWith("*") && !l.startsWith("//")),
    ),
  ]),
);
const jaccard = (a, b) => {
  let shared = 0;
  for (const line of a) if (b.has(line)) shared += 1;
  return shared / (a.size + b.size - shared);
};

console.log("\noverlapping local styles (jaccard similarity >= 0.45 of code lines):");
const pairs = [];
for (let i = 0; i < rows.length; i += 1) {
  for (let j = i + 1; j < rows.length; j += 1) {
    if (rows[i].remote || rows[j].remote) continue;
    const score = jaccard(lines.get(rows[i].id), lines.get(rows[j].id));
    if (score >= 0.45) pairs.push({ score, a: rows[i], b: rows[j] });
  }
}
for (const { score, a, b } of pairs.sort((x, y) => y.score - x.score)) {
  console.log(`  ${score.toFixed(2)}  ${num(a.id, 3)} (${a.kib.toFixed(1)} KiB) <-> ${num(b.id, 3)} (${b.kib.toFixed(1)} KiB)`);
}
