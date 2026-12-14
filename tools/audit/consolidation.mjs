// Declaration-level consolidation report for every group in
// docs/audit/migration-dispositions.json.
//
//   node tools/audit/consolidation.mjs            # check the committed reports
//   node tools/audit/consolidation.mjs --write    # rewrite docs/audit/<group>-consolidation.json
//
// A consolidation group is several baseline styles for one website family. The
// group's winner is provisional: this tool measures, for every declaration of
// every member, how it differs from the winner and what the shipped adapters did
// with it, so "the winner wins" is a measured outcome with a reason and the
// loser's declarations are never discarded just because the winner lacks them.
//
// One row per declaration (selector + property + value), with:
//   * relation — `reference` (the winner), `duplicate` (the winner has the same
//     selector + property + value), `conflict` (same key, another value) or
//     `absent` (the winner has no such key);
//   * class — what the declaration is: `palette-copy` (a private copy of the
//     palette), `square-policy` (a radius), `scheme-policy` (color-scheme),
//     `font-policy` (a font), `native-design-token` (any other custom property)
//     or `component-override` (a normal declaration);
//   * outcome — `carried` (a shipped artifact of the member's id emits the same
//     declaration), `resolved-by-merge` (the artifact carries, for the same
//     property, the value another member of the group declares — the group's merge
//     rule, and the reason names that id), `dropped` (one of the artifact's
//     `baseline.dropped` entries matches it; its `reason` says why) or
//     `not-required` (the member has no shipped adapter yet, or its disposition is
//     `superseded`: measured, not carried, and the disposition says why).
//
// The gate fails when a declaration of a migrated member has no outcome, when a
// report is stale, or when the adapters' baseline bookkeeping and the reports
// disagree. No rule matches "nothing": the taxonomy is exhaustive by design, and
// a pattern that stops matching a declaration shows up as `carried`/`dropped`
// changing, which fails the staleness check.

import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import postcss from "postcss";
import { build } from "../../build/build.mjs";
import { compileArtifact, selectionsFromArtifact, unwrapDocument } from "../lib/adapter.mjs";
import { declarationIndex, declarations, normalizeBaseline, paletteCopy } from "../lib/palette.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const SITES = join(ROOT, "src", "sites");
const BASELINE = "stylus-2026-12-11-12-58.json";
const DISPOSITIONS = join(ROOT, "docs", "audit", "migration-dispositions.json");
const AUDIT = join(ROOT, "docs", "audit");
const WRITE = process.argv.includes("--write");

const fail = (message) => {
  console.error(`consolidation FAILED (${message})`);
  process.exit(1);
};

// --- the taxonomy ------------------------------------------------------------

const SHAPE_TOKEN = /^--[a-z0-9-]*(?:radius|corner|shape)[a-z0-9-]*$/;
const RADIUS_PROP = /^(?:border(?:-[a-z]+)*-radius|-webkit-border-radius)$/;
const FONT_PROP = /^(?:font-family|font-style|font-feature-settings|font-variant-ligatures)$/;

const classOf = (property, value) => {
  if (paletteCopy(`${property}: ${value}`)) return "palette-copy";
  if (RADIUS_PROP.test(property) || (SHAPE_TOKEN.test(property) && /^0(?:px)?$/.test(value))) return "square-policy";
  if (property === "color-scheme") return "scheme-policy";
  if (FONT_PROP.test(property)) return "font-policy";
  if (property.startsWith("--")) return "native-design-token";
  return "component-override";
};

// --- inputs ------------------------------------------------------------------

const baseline = JSON.parse(await readFile(join(ROOT, BASELINE), "utf8"));
const dispositions = JSON.parse(await readFile(DISPOSITIONS, "utf8"));

const adapters = [];
for (const entry of await readdir(SITES, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const meta = JSON.parse(await readFile(join(SITES, entry.name, "meta.json"), "utf8"));
  const ids = meta.baseline ? (meta.baseline.ids ?? [meta.baseline.id]) : [];
  adapters.push({ slug: entry.name, meta, ids });
}

const built = await build();
const artifacts = new Map();
for (const { slug, file } of built) {
  const css = unwrapDocument(await compileArtifact(file, selectionsFromArtifact(file)));
  artifacts.set(slug, { declarations: declarations(css), index: declarationIndex(css) });
}

const styleCode = (id) => baseline.find((entry) => entry.id === id)?.sections.map((section) => section.code ?? "").join("\n") ?? "";
const adaptersOf = (id) => adapters.filter((adapter) => adapter.ids.includes(id));
const memberDeclarations = new Map();
const declarationsOfMember = (id) => {
  if (!memberDeclarations.has(id)) memberDeclarations.set(id, declarations(normalizeBaseline(styleCode(id))));
  return memberDeclarations.get(id);
};

// --- one group ---------------------------------------------------------------

const problems = [];
const reports = [];

for (const [group, definition] of Object.entries(dispositions.groups ?? {})) {
  const winner = definition.winner;
  const winnerIndex = declarationIndex(normalizeBaseline(styleCode(winner)));
  // The group's members: the winner, every style the curated dispositions still
  // list under this group, and every id an adapter that carries the winner also
  // carries — a member that became `migrated` leaves the dispositions table, but
  // it is still part of the merge (x.com's id 81).
  const members = [
    ...new Set([
      winner,
      ...Object.entries(dispositions.styles ?? {})
        .filter(([, value]) => value.group === group)
        .map(([id]) => Number(id)),
      ...adaptersOf(winner).flatMap((adapter) => adapter.ids),
    ]),
  ].sort((a, b) => a - b);
  const rows = [];
  const summary = {};

  for (const id of members) {
    const carriers = adaptersOf(id);
    const disclosed = dispositions.styles?.[String(id)];
    const member = { id, adapters: carriers.map((adapter) => adapter.slug), declarations: 0, byRelation: {}, byClass: {}, byOutcome: {} };
    for (const [key, values] of declarationIndex(normalizeBaseline(styleCode(id)))) {
      const [selector, property] = [key.slice(0, key.lastIndexOf("|")), key.slice(key.lastIndexOf("|") + 1)];
      const winnerValues = winnerIndex.get(key);
      for (const declaration of values) {
        const value = declaration.slice(declaration.indexOf(": ") + 2).replace(/ !important$/, "");
        const relation = id === winner ? "reference" : !winnerValues ? "absent" : winnerValues.has(declaration) ? "duplicate" : "conflict";
        const klass = classOf(property, value.replace(/\s*!important$/, ""));
        let outcome = "not-required";
        let reason = disclosed?.state === "superseded" || disclosed?.state === "excluded"
          ? `disposition: ${disclosed.state} — ${disclosed.reason}`
          : carriers.length
            ? ""
            : `no shipped adapter carries id ${id} yet (${disclosed?.state ?? "unaccounted"}: ${disclosed?.reason ?? "no disposition"})`;
        if (carriers.length) {
          const carried = carriers.find((adapter) => artifacts.get(adapter.slug)?.declarations.has(declaration));
          // The group merges: when the port carries another member's value for the
          // same property, the declaration is answered by the merge, not dropped.
          // A member may declare one property several times (a light and a dark
          // variant, or its own later correction); the port carries the value that
          // member itself chose, so the same id counts as the source.
          const adopted = carriers
            .flatMap((adapter) => [...(artifacts.get(adapter.slug)?.declarations ?? [])].filter((text) => text.startsWith(`${property}: `)).map((text) => ({ adapter, text })))
            .find(({ text }) => members.some((other) => declarationsOfMember(other).has(text)));
          const source = adopted ? members.find((other) => declarationsOfMember(other).has(adopted.text)) : null;
          if (carried) {
            outcome = "carried";
            reason = `carried by the ${carried.slug} adapter`;
          } else if (klass === "palette-copy") {
            // The collection's rule: a style's private palette copy is replaced by
            // the shared palette, so its declarations are exempt by design.
            outcome = "replaced-by-palette";
            reason = "the collection's shared palette (src/lib/palette.less) replaces the style's own copy; the port reads the palette step instead";
          } else if (adopted) {
            outcome = "resolved-by-merge";
            reason = `the ${adopted.adapter.slug} adapter carries "${adopted.text}" for ${property}, id ${source}'s value for it`;
          } else {
            const dropped = carriers
              .map((adapter) => ({ adapter, entry: (adapter.meta.baseline.dropped ?? []).find((entry) => new RegExp(entry.pattern).test(declaration)) }))
              .find(({ entry }) => entry);
            if (dropped) {
              outcome = "dropped";
              reason = `dropped by ${dropped.adapter.slug}: ${dropped.entry.reason}`;
            } else {
              outcome = "unexplained";
              reason = `no artifact of ${carriers.map((adapter) => adapter.slug).join(", ")} emits it and no baseline.dropped entry matches`;
              problems.push(`${group}: id ${id} ${selector} { ${property} } is neither carried nor dropped with a reason: ${declaration}`);
            }
          }
        }
        member.declarations += 1;
        member.byRelation[relation] = (member.byRelation[relation] ?? 0) + 1;
        member.byClass[klass] = (member.byClass[klass] ?? 0) + 1;
        member.byOutcome[outcome] = (member.byOutcome[outcome] ?? 0) + 1;
        rows.push({ id, selector, property, value, relation, class: klass, outcome, reason });
      }
    }
    summary[id] = member;
  }

  reports.push({ file: join(AUDIT, `${group}-consolidation.json`), json: {
    generatedBy: "tools/audit/consolidation.mjs",
    group,
    winner,
    adapters: [...new Set(members.flatMap((id) => adaptersOf(id).map((adapter) => adapter.slug)))].sort(),
    members: summary,
    declarations: rows,
  } });
}

// --- write / compare ---------------------------------------------------------

for (const { file, json } of reports) {
  const text = `${JSON.stringify(json, null, 2)}\n`;
  if (WRITE) {
    await writeFile(file, text);
    continue;
  }
  const previous = await readFile(file, "utf8").catch(() => null);
  if (previous !== text) problems.push(`${file.replace(`${ROOT}/`, "")} is stale — run: node tools/audit/consolidation.mjs --write`);
}

if (problems.length) {
  console.error(`consolidation FAILED (${problems.length})`);
  for (const problem of problems.slice(0, 40)) console.error(`  - ${problem}`);
  if (problems.length > 40) console.error(`  … ${problems.length - 40} more`);
  process.exit(1);
}

const totals = reports.map(({ json }) => {
  const rows = json.declarations;
  const by = (field) => Object.entries(rows.reduce((all, row) => ({ ...all, [row[field]]: (all[row[field]] ?? 0) + 1 }), {})).map(([name, count]) => `${count} ${name}`).join(", ");
  return `${json.group}: ${rows.length} declaration(s) — ${by("relation")} / ${by("outcome")}`;
});
if (WRITE) console.log(`consolidation: wrote ${reports.length} report(s) to docs/audit/`);
for (const line of totals) console.log(`  ${line}`);
console.log(`consolidation OK — ${reports.length} group(s), ${reports.reduce((sum, { json }) => sum + json.declarations.length, 0)} declaration(s) accounted for`);