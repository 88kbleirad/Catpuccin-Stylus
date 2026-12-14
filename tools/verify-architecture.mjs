// Architecture gate (phase 1 acceptance): shared configuration reaches every
// isolated adapter, and no adapter can leak into another's scope.
//
//   node tools/verify-architecture.mjs
//
// It builds the shipped adapters plus the proof-of-concept fixture under
// docs/design/poc/ into temporary directories (never into dist/ or src/) and
// asserts, per artifact:
//
//   scope      the compiled CSS has exactly one top-level node, the
//              `@-moz-document` block, and that block's parameters are exactly
//              the adapter's `match` list — CSS cannot escape the scope
//   config     compiling the same artifact for each flavor/accent changes the
//              output, and each flavor's canvas colour (`@base`) appears in its
//              own compile — the shared palette reaches the adapter
//   isolation  no scope token (domain/url/url-prefix/regexp) is claimed by two
//              adapters, and no artifact mentions another adapter's scope
//
// Usage: node tools/verify-architecture.mjs [--keep]

import { readFile, readdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import less from "less";
import postcss from "postcss";
import { build } from "../build/build.mjs";
import { selectionsFromArtifact, compileArtifact } from "./lib/adapter.mjs";

const ROOT = join(import.meta.dirname, "..");
const FLAVORS = ["latte", "frappe", "macchiato", "mocha"];
const ACCENTS = ["mauve", "blue"];
const keep = process.argv.includes("--keep");

const failures = [];
const fail = (scope, message) => failures.push(`${scope}: ${message}`);
const note = [];

const paletteSource = await readFile(join(ROOT, "src", "lib", "palette.less"), "utf8");
const FLAVOR_BASE = Object.fromEntries(
  FLAVORS.map((flavor) => {
    const body = paletteSource.match(new RegExp(`@${flavor}:\\s*\\{([^}]+)\\}`))?.[1] ?? "";
    const base = body.match(/@base:\s*(#[0-9a-f]{6})/i)?.[1];
    if (!base) throw new Error(`cannot read the ${flavor} canvas colour from src/lib/palette.less`);
    return [flavor, base.toLowerCase()];
  }),
);

// --- helpers -----------------------------------------------------------------

const compile = async (artifact, selections, label = "unknown") => {
  try {
    return await compileArtifact(artifact, selections);
  } catch (error) {
    fail(label, `Less compile failed (${JSON.stringify(selections)}): ${error.message.split("\n")[0]}`);
    return null;
  }
};

// Every matching function in the adapter's `match` list, as scope tokens.
const scopeTokens = (match) =>
  match.flatMap((entry) =>
    [...entry.matchAll(/(domain|url|url-prefix|regexp)\s*\(\s*(["']?)([^"')]+)\2\s*\)/g)].map(([, fn, , value]) => `${fn}:${value.toLowerCase()}`),
  );

const topLevelShape = (css) => {
  const root = postcss.parse(css);
  const nodes = root.nodes.filter((node) => !(node.type === "comment"));
  return nodes;
};

// --- build the shipped adapters and the proof-of-concept fixture --------------

const workRoot = await mkdtemp(join(tmpdir(), "catppuccin-arch-"));
const built = [
  ...(await build({ outDir: join(workRoot, "shipped") })).map((entry) => ({ ...entry, kind: "shipped" })),
  ...(await build({ siteRoot: join(ROOT, "docs", "design", "poc"), outDir: join(workRoot, "poc") })).map((entry) => ({ ...entry, kind: "poc" })),
];

if (built.length < 2) fail("collection", `the gate needs at least two adapters, found ${built.length}`);

const claimed = new Map();
for (const adapter of built) {
  for (const token of scopeTokens(adapter.meta.match ?? [])) {
    if (claimed.has(token)) fail(adapter.slug, `scope token ${token} is also claimed by ${claimed.get(token)} — two adapters can apply to the same URLs`);
    claimed.set(token, adapter.slug);
  }
}

for (const adapter of built) {
  const label = `${adapter.slug} (${adapter.kind})`;
  // Everything Stylus would inject, including the collection-wide squareUI switch
  // that the build adds and meta.json does not mention.
  const selections = selectionsFromArtifact(adapter.file);

  const defaults = await compile(adapter.file, selections, label);
  if (!defaults) continue;
  adapter.compiled = defaults;

  // scope: one top-level document block, carrying this adapter's own matchers
  const nodes = topLevelShape(defaults);
  if (nodes.length !== 1) {
    fail(label, `compiled CSS has ${nodes.length} top-level nodes, expected only the @-moz-document block (${nodes.map((n) => n.type + (n.name ? `:${n.name}` : "")).join(", ")})`);
    continue;
  }
  const block = nodes[0];
  if (block.type !== "atrule" || !/^(-moz-)?document$/.test(block.name)) {
    fail(label, `compiled CSS is not wrapped in one @-moz-document block but in ${block.type}:${block.name ?? block.selector}`);
    continue;
  }
  const expectedParams = (adapter.meta.match ?? []).map((m) => m.replace(/\s+/g, " ").trim()).sort();
  const actualParams = block.params.split(/,(?![^()]*\))/).map((p) => p.replace(/\s+/g, " ").trim()).sort();
  if (JSON.stringify(expectedParams) !== JSON.stringify(actualParams)) {
    fail(label, `@-moz-document parameters do not match meta.match: [${actualParams}] vs [${expectedParams}]`);
  }
  // the block must contain the adapter's payload, not an empty wrapper
  const rules = block.nodes.filter((node) => node.type === "rule").length;
  if (rules === 0) fail(label, "the @-moz-document block carries no rule");

  // config: the flavor axis reaches this adapter
  const perFlavor = new Map();
  for (const flavor of FLAVORS) {
    perFlavor.set(flavor, await compile(adapter.file, { ...selections, flavor }, label));
  }
  const flavorOutputs = new Set(perFlavor.values());
  if (flavorOutputs.has(null) === false && flavorOutputs.size !== FLAVORS.length) {
    fail(label, `the flavor variable does not reach the adapter: ${flavorOutputs.size} distinct outputs for ${FLAVORS.length} flavors`);
  }
  for (const [flavor, css] of perFlavor) {
    if (css && !css.toLowerCase().includes(FLAVOR_BASE[flavor])) {
      fail(label, `the ${flavor} compile does not contain ${flavor}'s canvas colour ${FLAVOR_BASE[flavor]} — the palette does not reach this adapter`);
    }
  }

  // config: the accent axis reaches this adapter
  const accents = await Promise.all(ACCENTS.map((accentColor) => compile(adapter.file, { ...selections, accentColor }, label)));
  if (accents[0] && accents[0] === accents[1]) fail(label, `the accent variable does not reach the adapter (${ACCENTS.join(" and ")} compile identically)`);

  // config: the per-site switches reach this adapter (when it has any)
  for (const variable of adapter.meta.vars ?? []) {
    const flipped = { ...selections, [variable.name]: variable.default ? "0" : "1" };
    const css = await compile(adapter.file, flipped, label);
    if (css === defaults && variable.type === "checkbox") {
      note.push(`${label}: switch ${variable.name} does not change the output while off`);
    }
  }

  note.push(`${label}: ${rules} rules, ${new Set(scopeTokens(adapter.meta.match ?? [])).size} scope token(s), ${flavorOutputs.size} flavor outputs`);
}

// --- cross-adapter leakage ---------------------------------------------------

for (const adapter of built) {
  const others = built.filter((other) => other.slug !== adapter.slug);
  for (const other of others) {
    for (const token of scopeTokens(other.meta.match ?? [])) {
      const value = token.split(":")[1];
      // Rules only: Less keeps CSS comments, and the metadata block of every
      // artifact carries the repository URL, so an unconditioned search would
      // flag the string "github.com" in artifacts that never name that scope.
      const rules = (adapter.compiled ?? "").replace(/\/\*[\s\S]*?\*\//g, "").toLowerCase();
      if (value && rules.includes(value)) {
        fail(adapter.slug, `compiled CSS mentions ${other.slug}'s scope token "${value}" — a copy-paste leak between adapters`);
      }
    }
  }
}

// --- structure: modules, docs, and "the library emits no rule" ----------------

const LIB_MODULES = ["palette", "semantics", "square", "typography"];
for (const name of LIB_MODULES) {
  const text = await readFile(join(ROOT, "src", "lib", `${name}.less`), "utf8").catch(() => null);
  if (text === null) fail("library", `src/lib/${name}.less is missing`);
  else if (!/@catppuccin|#lib\s*\{/.test(text)) fail("library", `src/lib/${name}.less does not contribute to the #lib namespace`);
}

// The library is inlined into every artifact, so it must define mixins and data
// only: compiling it alone has to produce no CSS at all.
const libSource = (
  await Promise.all(LIB_MODULES.map((name) => readFile(join(ROOT, "src", "lib", `${name}.less`), "utf8")))
).join("\n");
let libCss = "";
try {
  libCss = (await less.render("@flavor: mocha;\n@accentColor: mauve;\n" + libSource, { javascriptEnabled: false })).css;
} catch (error) {
  fail("library", `the library does not compile on its own: ${error.message.split("\n")[0]}`);
}
if (libCss.trim() !== "") fail("library", `the library emits CSS outside a mixin: ${libCss.trim().split("\n").slice(0, 3).join(" / ")}`);

// The proof-of-concept fixture must stay out of the distribution.
const distArtifacts = await readdir(join(ROOT, "dist"));
for (const adapter of built.filter((entry) => entry.kind === "poc")) {
  if (distArtifacts.includes(`${adapter.slug}.user.less`)) fail(adapter.slug, "the proof-of-concept fixture is shipped in dist/");
}

// Documentation contract: the architecture doc names the gates, and every
// decision record it names exists; the index lists every record.
const architecture = await readFile(join(ROOT, "docs", "design", "architecture.md"), "utf8").catch(() => null);
if (architecture === null) fail("docs", "docs/design/architecture.md is missing");
else {
  for (const command of ["npm run check", "npm run verify:architecture", "npm run audit:gate", "npm run build:lock", "npm run new-site"]) {
    if (!architecture.includes(command)) fail("docs", `docs/design/architecture.md does not document ${command}`);
  }
  for (const [, target] of architecture.matchAll(/\((\d{4}-[a-z0-9-]+\.md)\)/g)) {
    const exists = await readFile(join(ROOT, "docs", "design", "decisions", target), "utf8").catch(() => null);
    if (exists === null) fail("docs", `docs/design/architecture.md links a decision record that does not exist: ${target}`);
  }
}
const records = (await readdir(join(ROOT, "docs", "design", "decisions"))).filter((f) => /^\d{4}-.*\.md$/.test(f)).sort();
const index = await readFile(join(ROOT, "docs", "design", "decisions", "README.md"), "utf8");
for (const record of records) {
  if (!index.includes(record)) fail("docs", `docs/design/decisions/README.md does not list ${record}`);
}
note.push(`${records.length} decision record(s), ${LIB_MODULES.length} library module(s)`);

if (!keep) await rm(workRoot, { recursive: true, force: true });

// --- report ------------------------------------------------------------------

for (const line of note) console.log(`  ${line}`);
if (failures.length) {
  console.error(`architecture gate FAILED (${failures.length})`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`architecture gate OK — ${built.length} adapters (${built.map((b) => b.slug).join(", ")}): shared flavor/accent configuration reaches each one, each artifact stays inside its own @-moz-document scope, no scope token is shared.`);
