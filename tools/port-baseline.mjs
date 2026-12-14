// Transcribes one style of the migration baseline into a first-pass adapter:
// palette values become shared tokens, the style's own palette-copy layer is
// dropped, and everything the palette cannot express stays byte-identical. The
// author reviews the result, adds the engines' calls and the metadata pointer, and
// `npm run check` then proves no declaration was lost.
//
//   node tools/port-baseline.mjs <id> --slug <slug> [--out <file>] [--keep-copies]
//
//   <id>            the style id in stylus-2026-12-11-12-58.json
//   --slug          the adapter directory under src/sites/ (must exist: run
//                   `npm run new-site` first, see docs/design/adding-a-website.md)
//   --out           where to write the transcription (default src/sites/<slug>/style.less)
//   --keep-copies   keep the style's own `--prefix-colour` declarations instead of
//                   dropping them (the check then compares them as declarations)
//
// Writes the mapping report to docs/evidence/<slug>/baseline-map.json: which
// palette copies were dropped, which declarations were kept with a mapped value,
// and every colour literal the palette cannot express (an eight-digit alpha hex,
// for instance) — the list an author reviews instead of guessing.

import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const BASELINE = "stylus-2026-12-11-12-58.json";
const PALETTE = await readFile(join(ROOT, "src", "lib", "palette.less"), "utf8");
const MOCHA = Object.fromEntries(
  [...PALETTE.match(/@mocha:\s*\{([^}]+)\}/)[1].matchAll(/@([\w]+):\s*(#[0-9a-f]{6})/g)].map(([, name, hex]) => [name, hex.toLowerCase()]),
);
const TOKEN_OF = Object.fromEntries(Object.entries(MOCHA).map(([name, hex]) => [hex, name]));
// Hand-mixed greys the collection already folds into a token (build/check.mjs
// BASELINE_NORMALIZE): keeping the mapping identical keeps the two sides equal.
const NORMALIZE = { "#202032": "surface0", "#262637": "surface0" };

const rest = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = rest.indexOf(name);
  return i === -1 ? fallback : rest[i + 1];
};
const id = Number(rest.find((value) => /^\d+$/.test(value)));
const slug = arg("--slug", "");
const KEEP_COPIES = rest.includes("--keep-copies");
if (!id || !slug) {
  console.error("usage: node tools/port-baseline.mjs <id> --slug <slug> [--out <file>] [--keep-copies]");
  process.exit(2);
}

const out = arg("--out", join(ROOT, "src", "sites", slug, "style.less"));
const evidence = join(ROOT, "docs", "evidence", slug, "baseline-map.json");

const baseline = JSON.parse(await readFile(join(ROOT, BASELINE), "utf8"));
const style = baseline.find((entry) => entry.id === id);
if (!style) {
  console.error(`baseline id ${id} is not in ${BASELINE}`);
  process.exit(2);
}
const source = style.sections.map((section) => section.code ?? "").join("\n");
if (!source.trim()) {
  console.error(`baseline id ${id} carries no code (an empty style has nothing to port)`);
  process.exit(2);
}

const tokenFor = (hex) => TOKEN_OF[hex] ?? NORMALIZE[hex] ?? null;

// --- pass 1: the style's own palette-copy layer ---------------------------------
//
// `--ced-base: #1e1e2e` and its siblings are the same 26 colours under another
// name; they are dropped and their usages rewritten. A custom property whose value
// is a palette colour but whose name is *not* a palette name (`--ced-raised`) is
// the style's own vocabulary over the palette: it is kept, with a mapped value.
//
// The match is not anchored to the start of a line: baseline styles pack several
// palette copies onto one line (`--ctp-mauve: #cba6f7; --ctp-red: #f38ba8;`), and
// anchoring made the tool drop the line's first copy while leaving its siblings
// behind — undefined custom properties the port then referenced.
const copyDeclarations = [...source.matchAll(/(--[a-zA-Z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)].map(([, name, hex]) => ({ name, hex: hex.toLowerCase(), token: tokenFor(hex.toLowerCase()) }));
const dropped = new Map();
const keptWithToken = [];
const prefixes = new Set();
for (const declaration of copyDeclarations) {
  if (!declaration.token || KEEP_COPIES) {
    if (declaration.token) keptWithToken.push(declaration);
    continue;
  }
  const bare = declaration.name.replace(/^--/, "");
  const suffix = Object.keys(MOCHA).find((name) => bare === name || bare.endsWith(`-${name}`));
  if (suffix) {
    dropped.set(declaration.name, { hex: declaration.hex, token: declaration.token });
    if (bare !== suffix) prefixes.add(bare.slice(0, bare.length - suffix.length - 1));
  } else {
    keptWithToken.push(declaration);
  }
}

let css = source;
for (const [name, { token }] of dropped) {
  css = css.replace(new RegExp(`var\\(${name}\\)`, "g"), `@${token}`);
}
// A dropped declaration is removed only when nothing else defines that name, and
// only the declaration itself: a sibling on the same line stays.
for (const [name] of dropped) {
  css = css.replace(new RegExp(`\\s*${name}\\s*:\\s*#[0-9a-fA-F]{6}\\s*;`, "g"), "");
}
// Kept copies get the token as their value.
for (const declaration of keptWithToken) {
  css = css.replace(new RegExp(`(${declaration.name}\\s*:\\s*)${declaration.hex}`, "gi"), `$1@${declaration.token}`);
}

// --- pass 2: every other palette value -----------------------------------------

const literals = new Map();
css = css.replace(/#([0-9a-fA-F]{6})(?![0-9a-fA-F])/g, (all, hex) => {
  const token = tokenFor(`#${hex.toLowerCase()}`);
  if (token) return `@${token}`;
  literals.set(all.toLowerCase(), (literals.get(all.toLowerCase()) ?? 0) + 1);
  return all;
});
for (const [hex, token] of Object.entries(NORMALIZE)) {
  css = css.split(hex).join(`@${token}`);
}

// --- the file ------------------------------------------------------------------

const header = `// ${slug} — port of baseline id ${id} ("${style.name}", ${style.enabled ? "enabled" : "disabled"} in the export).
//
// Written by tools/port-baseline.mjs, then reviewed: every palette value is a token
// from src/lib/palette.less, the style's own palette-copy layer is dropped, and
// everything the palette cannot express is kept byte-identical (see the mapping
// report, docs/evidence/${slug}/baseline-map.json).
//
// The metadata pointer (meta.json > baseline) makes \`npm run check\` prove that no
// declaration of the baseline was lost, and the live gate is the evidence that the
// port still fits the page: docs/evidence/${slug}/.
`;

const file = `${header}\n// mocha/macchiato/frappe -> dark, latte -> light.\n#lib.scheme();\n#lib.semantics();\n\n${css.trimEnd()}\n\n#lib.typography();\n`;
await mkdir(join(out, ".."), { recursive: true });
await writeFile(out, file);

const report = {
  baseline: { file: BASELINE, id, name: style.name, enabled: Boolean(style.enabled) },
  generatedBy: "tools/port-baseline.mjs",
  bytesIn: source.length,
  bytesOut: file.length,
  paletteCopiesDropped: [...dropped].map(([name, value]) => ({ name, ...value })),
  prefixCandidates: [...prefixes].sort(),
  copiesKeptWithToken: keptWithToken.map(({ name, hex, token }) => ({ name, hex, token })),
  literalsKept: [...literals].map(([literal, count]) => ({ literal, count })).sort((a, b) => b.count - a.count),
  // What the author must review by hand after the transcription.
  review: {
    radiusDeclarations: (source.match(/border-radius\s*:/g) ?? []).length,
    radiusZero: (source.match(/border-radius\s*:\s*0(!important)?\s*;/g) ?? []).length,
    fontFamilyDeclarations: (source.match(/font-family\s*:/g) ?? []).length,
    layoutDeclarations: (source.match(/^\s*(width|height|margin|padding|display|position|inset|overflow|flex|grid)[a-z-]*\s*:/gim) ?? []).length,
    importantDeclarations: (source.match(/!important/g) ?? []).length,
    customPropertiesKept: [...source.matchAll(/^\s*(--[a-zA-Z0-9-]+)\s*:/gm)].length - dropped.size,
  },
};
await mkdir(join(evidence, ".."), { recursive: true });
await writeFile(evidence, `${JSON.stringify(report, null, 2)}\n`);

console.log(`port-baseline ${id} -> ${out.replace(`${ROOT}/`, "")}`);
console.log(
  `  palette copies dropped: ${dropped.size} (prefix candidate(s): ${[...prefixes].join(", ") || "none"}) · kept with a token: ${keptWithToken.length} · literals kept: ${literals.size}`,
);
console.log(`  review: ${report.review.radiusDeclarations} radius declaration(s) (${report.review.radiusZero} zero), ${report.review.fontFamilyDeclarations} font-family, ${report.review.layoutDeclarations} layout, ${report.review.importantDeclarations} !important`);
console.log(`  mapping report: docs/evidence/${slug}/baseline-map.json`);
