// The compatibility states every adapter declares, and the table the docs show.
// Shared by tools/compatibility.mjs (the author's CLI) and tools/release-check.mjs
// (the release gate), so the documentation cannot drift from src/sites/*/meta.json.
//
// A state is a promise about what has been verified, not a quality judgement:
//   supported      shipped, its adapter test is green, and at least one public
//                  page was measured live; the pages the port names are themed
//   partial        shipped, but a documented gap changes what a user sees (no
//                  live verification was possible, or a page family is unthemed)
//   experimental   shipped for wider testing; selectors were not measured on the
//                  live site, so the port may miss or over-reach
//   unsupported    no adapter; the optional generic fallback may cover it
//
// See docs/maintenance/compatibility.md for the full criteria and the evidence
// each adapter cites.

import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const STATES = ["supported", "partial", "experimental", "unsupported"];
export const START = "<!-- compatibility-table:start -->";
export const END = "<!-- compatibility-table:end -->";

export const ROOT = join(import.meta.dirname, "..", "..");
export const SITES = join(ROOT, "src", "sites");

export async function adapters() {
  const slugs = (await readdir(SITES, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const rows = [];
  for (const slug of slugs) {
    const meta = JSON.parse(await readFile(join(SITES, slug, "meta.json"), "utf8"));
    rows.push({
      slug,
      name: meta.name,
      status: meta.status,
      note: meta.statusNote ?? "",
      domains: meta.match.map((match) => match.match(/"([^"]+)"/)?.[1] ?? match).join(", "),
      // The table names the set the state ships in: `npm run build` routes an
      // `experimental` adapter to `experimental/`, never to the release set
      // (decision 0013), so a row that said `dist/…` pointed at a file the build
      // does not write.
      artifact: `\`${meta.status === "experimental" ? "experimental" : "dist"}/${slug}.user.less\``,
    });
  }
  return rows;
}

export const table = (rows) =>
  [
    "| adapter | domains | artifact | status | note |",
    "| --- | --- | --- | --- | --- |",
    ...rows.map((row) => `| \`${row.slug}\` | ${row.domains} | ${row.artifact} | **${row.status}** | ${row.note} |`),
  ].join("\n");

export function extract(text) {
  const start = text.indexOf(START);
  const end = text.indexOf(END);
  if (start === -1 || end === -1 || end < start) return null;
  return text.slice(start + START.length, end).trim();
}

export function withTable(text, rows) {
  const start = text.indexOf(START);
  const end = text.indexOf(END);
  if (start === -1 || end === -1 || end < start) throw new Error("the document has no compatibility-table markers");
  return `${text.slice(0, start + START.length)}\n${table(rows)}\n${text.slice(end)}`;
}

export const write = (path, text) => writeFile(path, text);
