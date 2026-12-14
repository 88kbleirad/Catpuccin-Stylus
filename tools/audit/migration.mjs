// Migration coverage: which style of the original Stylus export is carried by a
// shipped adapter, and what happened to the rest.
//
//   node tools/audit/migration.mjs            # check the documented table, refresh the inventory JSON
//   node tools/audit/migration.mjs --write    # rewrite the table in docs/audit/migration-coverage.md
//
// Sources of truth:
//   * stylus-2026-12-11-12-58.json — the migration baseline (immutable)
//   * src/sites/*/meta.json        — an adapter's `baseline.id`/`baseline.ids`
//   * docs/audit/migration-dispositions.json — the curated disposition of every
//     style no adapter carries yet, with the reason and the evidence
//
// For each consolidation group (several styles for one website) the tool also
// measures every non-migrated member against the group's winner at
// (selector, property) granularity — comma-aware, the analysis decision 0003
// introduced — so the next batch knows exactly what to fold instead of guessing.
//
// Outputs: docs/audit/migration-inventory.json (machine-readable) and the table
// inside docs/audit/migration-coverage.md.

import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import postcss from "postcss";

const ROOT = join(import.meta.dirname, "..", "..");
const SITES = join(ROOT, "src", "sites");
const BASELINE = "stylus-2026-12-11-12-58.json";
const INVENTORY = join(ROOT, "docs", "audit", "migration-inventory.json");
const COVERAGE = join(ROOT, "docs", "audit", "migration-coverage.md");
const DISPOSITIONS = join(ROOT, "docs", "audit", "migration-dispositions.json");
const START = "<!-- migration-table:start -->";
const END = "<!-- migration-table:end -->";
const STATES = ["migrated", "pending", "duplicate", "superseded", "blocked", "excluded"];

const rest = process.argv.slice(2);
const WRITE = rest.includes("--write");

const normalize = (value) => String(value).replace(/\d+\.\d+/g, (n) => String(Number.parseFloat(n))).replace(/\s+/g, " ").trim();
const declarationsOf = (css) => {
  const set = new Set();
  postcss.parse(css).walkDecls((decl) => set.add(`${decl.prop}: ${normalize(decl.value)}${decl.important ? " !important" : ""}`));
  return set;
};
const indexOf = (css) => {
  const index = new Map();
  postcss.parse(css).walkRules((rule) => {
    const decls = [];
    rule.each((node) => {
      if (node.type === "decl") decls.push(`${node.prop}: ${normalize(node.value)}${node.important ? " !important" : ""}`);
    });
    for (const selector of rule.selectors.map((s) => s.replace(/\s+/g, " ").trim())) {
      for (const decl of decls) {
        const key = `${selector}|${decl.slice(0, decl.indexOf(":"))}`;
        if (!index.has(key)) index.set(key, new Set());
        index.get(key).add(decl);
      }
    }
  });
  return index;
};
const scopeOf = (style) => {
  const domains = new Set();
  const urlPrefixes = new Set();
  const regexps = new Set();
  for (const section of style.sections) {
    for (const value of section.domains ?? []) domains.add(value);
    for (const value of section.urls ?? []) urlPrefixes.add(value);
    for (const value of section.regexps ?? []) regexps.add(value);
  }
  return { domains: [...domains].sort(), urlPrefixes: [...urlPrefixes].sort(), regexps: [...regexps].sort() };
};

const baselineJson = JSON.parse(await readFile(join(ROOT, BASELINE), "utf8"));
const styles = baselineJson.filter((entry) => entry?.id).map((entry) => ({ id: entry.id, name: entry.name, enabled: Boolean(entry.enabled), code: entry.sections.map((section) => section.code ?? "").join("\n") }));
const dispositions = JSON.parse(await readFile(DISPOSITIONS, "utf8"));

// What the adapters carry. `readdir` answers in the filesystem's order, so the
// list is sorted by slug and *every* carrier of an id is kept: 63 and 87 live in
// the Gmail family, and a last-one-wins map made the committed inventory (and the
// coverage table) depend on which directory entry came last on that machine.
const adapters = [];
for (const entry of (await readdir(SITES, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
  if (!entry.isDirectory()) continue;
  const meta = JSON.parse(await readFile(join(SITES, entry.name, "meta.json"), "utf8"));
  const ids = meta.baseline ? (meta.baseline.ids ?? [meta.baseline.id]) : [];
  adapters.push({ slug: entry.name, name: meta.name, status: meta.status, ids, hasBaseline: Boolean(meta.baseline) });
}
const carriersOf = new Map();
for (const adapter of adapters) for (const id of adapter.ids) {
  if (!carriersOf.has(id)) carriersOf.set(id, []);
  carriersOf.get(id).push(adapter);
}

// Dispositions, merged with what the adapters carry.
const rows = [];
const problems = [];
for (const style of styles) {
  const scope = scopeOf(baselineJson.find((entry) => entry.id === style.id));
  const declarationCount = declarationsOf(style.code).size;
  const carriers = carriersOf.get(style.id) ?? [];
  const curated = dispositions.styles[String(style.id)];
  let state = "unaccounted";
  let reason = "";
  let evidence = "";
  if (carriers.length > 0) {
    const slugs = carriers.map((carrier) => carrier.slug);
    state = "migrated";
    reason = `carried by the ${slugs.join(", ")} adapter${slugs.length > 1 ? "s" : ""}`;
    evidence = slugs.map((slug) => `src/sites/${slug}/meta.json baseline`).join("; ");
  } else if (curated) {
    state = curated.state;
    reason = curated.reason;
    evidence = curated.evidence ?? "";
  } else {
    problems.push(`${style.id}: no adapter carries it and migration-dispositions.json says nothing about it`);
  }
  rows.push({
    id: style.id,
    name: style.name,
    enabled: style.enabled,
    bytes: style.code.length,
    declarations: declarationCount,
    scope,
    state,
    adapter: carriers.map((carrier) => carrier.slug),
    group: curated?.group ?? null,
    role: curated?.role ?? null,
    reason,
    evidence,
    style,
  });
}

// Consolidation groups: how much of a winner a non-migrated member actually adds.
const groups = {};
for (const [group, definition] of Object.entries(dispositions.groups ?? {})) {
  const members = rows.filter((row) => row.group === group && row.bytes > 0).sort((a, b) => a.id - b.id);
  const winner = rows.find((row) => row.id === definition.winner);
  if (!winner) {
    problems.push(`group ${group}: winner ${definition.winner} is not in the baseline`);
    continue;
  }
  const winnerIndex = indexOf(winner.style.code);
  const winnerCarriers = (carriersOf.get(winner.id) ?? []).map((carrier) => carrier.slug);
  groups[group] = { winner: winner.id, adapter: definition.adapter ?? (winnerCarriers.join(", ") || null), note: definition.note, members: [] };
  for (const member of members) {
    const index = indexOf(member.style.code);
    let identical = 0;
    let conflicts = 0;
    const absent = [];
    for (const [key, values] of index) {
      const winnerValues = winnerIndex.get(key);
      if (!winnerValues) {
        for (const value of values) absent.push(`${key} ${value}`);
        continue;
      }
      for (const value of values) {
        if (winnerValues.has(value)) identical += 1;
        else conflicts += 1;
      }
    }
    groups[group].members.push({
      id: member.id,
      name: member.name,
      state: member.state,
      role: member.role,
      keys: index.size,
      identicalToWinner: identical,
      sameKeyDifferentValue: conflicts,
      absentFromWinner: absent.length,
      absentExamples: absent.slice(0, 10),
    });
  }
}

const totals = Object.fromEntries(STATES.map((state) => [state, rows.filter((row) => row.state === state).length]));
totals.unaccounted = rows.filter((row) => row.state === "unaccounted").length;

const inventory = {
  generatedBy: "tools/audit/migration.mjs",
  baseline: { file: BASELINE, styles: styles.length, nonEmpty: styles.filter((style) => style.code.length > 0).length },
  totals,
  adapters,
  groups,
  styles: rows.map(({ style, ...row }) => row),
};
await writeFile(INVENTORY, `${JSON.stringify(inventory, null, 2)}\n`);

// --- the documented table ----------------------------------------------------

const table = [
  "| baseline id | style | enabled | KiB | declarations | scope | disposition | evidence |",
  "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ...rows
    .slice()
    .sort((a, b) => a.id - b.id)
    .map((row) => {
      const scope = [...row.scope.domains, ...row.scope.urlPrefixes, ...row.scope.regexps].slice(0, 2).join(", ") || "global (no scope)";
      const carried = row.adapter.map((slug) => `\`${slug}\``).join(", ");
      return `| ${row.id} | ${row.name.replace(/\|/g, "/").slice(0, 44)} | ${row.enabled ? "yes" : "no"} | ${(row.bytes / 1024).toFixed(1)} | ${row.declarations} | ${scope.replace(/\|/g, "/")} | **${row.state}**${carried ? ` → ${carried}` : row.group ? ` (${row.group})` : ""} | ${row.reason.replace(/\|/g, "/")} |`;
    }),
].join("\n");

const document = await readFile(COVERAGE, "utf8").catch(() => null);
if (document === null) {
  console.error(`migration FAILED (1)\n  - ${COVERAGE} is missing (it holds the introduction; this tool owns the table between the markers)`);
  process.exit(1);
}
const start = document.indexOf(START);
const end = document.indexOf(END);
if (start === -1 || end === -1) {
  console.error(`migration FAILED (1)\n  - docs/audit/migration-coverage.md has no migration-table markers`);
  process.exit(1);
}

if (WRITE) {
  await writeFile(COVERAGE, `${document.slice(0, start + START.length)}\n${table}\n${document.slice(end)}`);
  const coverage = `migration: rewrote the coverage table for ${rows.length} style(s) in docs/audit/migration-coverage.md`;
  console.log(coverage);
} else {
  const documented = document.slice(start + START.length, end).trim();
  if (documented !== table) {
    problems.push("the coverage table in docs/audit/migration-coverage.md differs from the tree; run: npm run migration:report -- --write");
  }
}

if (problems.length) {
  console.error(`migration FAILED (${problems.length})`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

const summary = STATES.map((state) => `${totals[state]} ${state}`).join(", ");
console.log(`migration OK — ${rows.length} style(s): ${summary}; ${Object.keys(groups).length} consolidation group(s) measured; inventory: docs/audit/migration-inventory.json`);
