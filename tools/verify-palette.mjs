// Palette engine validation: all four flavors, every shared semantic token.
//
//   node tools/verify-palette.mjs            # run the checks
//   node tools/verify-palette.mjs --markdown # print the table used by docs/design/palette.md
//
// What it does, without trusting any table written by hand:
//
//   1. reads `src/lib/palette.less` (the single source of truth) and
//      `src/lib/semantics.less` (the role definitions);
//   2. builds the fixture `docs/design/poc/palette.test`, which emits every role,
//      into a temporary directory;
//   3. compiles that artifact for each flavor × accent and compares each emitted
//      `--semantic-*` value with the value derived from the palette — a role that
//      names `@surface1` must emit that flavor's `@surface1`, an `-rgb` role the
//      triplet of its colour, a `fade()` role the right `rgba()`;
//   4. compiles the shipped adapters per flavor and asserts their canvas-mapped
//      site tokens follow the flavor, i.e. switching flavor needs no edit in an
//      adapter;
//   5. asserts no shared module other than the palette carries a colour literal.

import { readFile, readdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import less from "less";
import postcss from "postcss";
import { build } from "../build/build.mjs";
import { selectionsFromArtifact, compileArtifact } from "./lib/adapter.mjs";

const ROOT = join(import.meta.dirname, "..");
const FLAVORS = ["latte", "frappe", "macchiato", "mocha"];
const ACCENTS = [
  "rosewater", "flamingo", "pink", "mauve", "red", "maroon", "peach", "yellow",
  "green", "teal", "sky", "sapphire", "blue", "lavender", "subtext0",
];
// The requirement's categories, each mapped to the role that carries it.
const REQUIRED_ROLES = {
  background: "canvas",
  surface: "surface",
  text: "ink",
  border: "line",
  accent: "accent-ink",
  focus: "focus-ring",
  hover: "surface-hover",
  disabled: "ink-disabled",
  success: "success",
  warning: "warning",
  error: "error",
};

const failures = [];
const fail = (scope, message) => failures.push(`${scope}: ${message}`);
const markdown = process.argv.includes("--markdown");

// --- sources -----------------------------------------------------------------

const paletteSource = await readFile(join(ROOT, "src", "lib", "palette.less"), "utf8");
const PALETTE = {};
for (const flavor of FLAVORS) {
  const body = paletteSource.match(new RegExp(`@${flavor}:\\s*\\{([^}]+)\\}`))?.[1];
  if (!body) fail("palette.less", `cannot read the ${flavor} block`);
  PALETTE[flavor] = Object.fromEntries(
    [...body.matchAll(/@([\w]+):\s*(#[0-9a-f]{6})/gi)].map(([, name, hex]) => [name, hex.toLowerCase()]),
  );
  if (Object.keys(PALETTE[flavor]).length !== 26) fail("palette.less", `${flavor} does not define 26 colours`);
  if (PALETTE[flavor].base === undefined) fail("palette.less", `${flavor} has no @base`);
}

const semanticsSource = await readFile(join(ROOT, "src", "lib", "semantics.less"), "utf8");
// Only the role block: the file also holds helper mixins with local variables.
const roleBlock = semanticsSource.slice(semanticsSource.indexOf(".semantics()"), semanticsSource.indexOf(".scheme()"));
const definitions = [...roleBlock.matchAll(/^\s{4}@([a-z0-9-]+):\s*([^;]+);/gm)].map(([, name, value]) => ({
  name,
  value: value.replace(/\s+/g, " ").trim(),
}));
if (definitions.length === 0) fail("semantics.less", "no role definitions found");

// The palette contract: which palette step each role must resolve to, and the
// alpha of a translucent role. Reviewed by hand — changing this table changes the
// documented contract (docs/design/palette.md), it is not a test detail. Values
// themselves are never written here: they are derived from src/lib/palette.less.
const CONTRACT = {
  canvas: { step: "base" },
  "canvas-alt": { step: "mantle" },
  "canvas-deep": { step: "crust" },
  surface: { step: "surface0" },
  "surface-alt": { step: "surface1" },
  "surface-hover": { step: "surface1" },
  "surface-active": { step: "surface2" },
  "surface-selected": { step: "surface2" },
  "surface-disabled": { step: "mantle" },
  overlay: { step: "overlay0" },
  ink: { step: "text" },
  "ink-muted": { step: "subtext0" },
  "ink-faint": { step: "overlay2" },
  "ink-disabled": { step: "overlay0" },
  "ink-on-accent": { step: "crust" },
  line: { step: "surface1" },
  "line-strong": { step: "surface2" },
  "line-faint": { step: "surface0" },
  "line-disabled": { step: "surface0" },
  "accent-ink": { step: "accent" },
  "accent-fill": { step: "accent" },
  "accent-hover": { step: "lavender" },
  "focus-ring": { step: "accent" },
  "accent-surface": { step: "accent", alpha: 22 },
  "accent-surface-hover": { step: "accent", alpha: 32 },
  success: { step: "green" },
  warning: { step: "yellow" },
  error: { step: "red" },
  info: { step: "sky" },
  "success-surface": { step: "green", alpha: 22 },
  "warning-surface": { step: "yellow", alpha: 22 },
  "error-surface": { step: "red", alpha: 22 },
  "info-surface": { step: "sky", alpha: 22 },
};

// A role's expected value, derived from its own definition chain: a role may
// name a palette step, another role, `@accent`, or `fade()` of any of those.
const roleDefinition = new Map(definitions.map((d) => [d.name, d.value]));
const roleNames = new Set(definitions.map((d) => d.name));

function resolveColour(name, flavor, accent) {
  if (name === "accent") return PALETTE[flavor][accent];
  if (PALETTE[flavor][name]) return PALETTE[flavor][name];
  const definition = roleDefinition.get(name);
  if (!definition) return null;
  const plain = definition.match(/^@([a-z0-9-]+)$/);
  if (plain) return resolveColour(plain[1], flavor, accent);
  const tint = definition.match(/^fade\(@([a-z0-9-]+),\s*(\d+)%\)$/);
  if (tint) {
    const hex = resolveColour(tint[1], flavor, accent);
    if (!hex || !hex.startsWith("#")) return null;
    return `rgba(${triplet(hex)}, ${(Number(tint[2]) / 100).toString()})`;
  }
  return null;
}

const triplet = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(", ");

function expectation(role, flavor, accent) {
  const { name, value } = role;
  const step = value.match(/^(@[a-z0-9-]+|red\(@[a-z0-9-]+\))/)?.[0] ?? "";
  const target = step.replace(/^red\(@|^@/, "").replace(/\)$/, "");
  if (name.endsWith("-rgb")) {
    const hex = resolveColour(target, flavor, accent);
    return hex && hex.startsWith("#") ? triplet(hex) : null;
  }
  return resolveColour(name, flavor, accent);
}

for (const role of definitions) {
  const step = role.value.match(/@([a-z0-9-]+)/)?.[1];
  if (!step) fail("semantics.less", `role ${role.name} has an unrecognised definition: ${role.value}`);
}

// The contract: every role that is not an `-rgb` companion must resolve to the
// step the contract names, with the alpha it names when translucent.
const baseRoles = definitions.filter((d) => !d.name.endsWith("-rgb"));
const followChain = (name) => {
  const definition = roleDefinition.get(name) ?? "";
  const plain = definition.match(/^@([a-z0-9-]+)$/);
  if (plain) return followChain(plain[1]);
  const tint = definition.match(/^fade\(@([a-z0-9-]+),/);
  if (tint) return followChain(tint[1]);
  return name;
};
for (const role of baseRoles) {
  const pinned = CONTRACT[role.name];
  if (!pinned) {
    fail("semantics.less", `role ${role.name} is not in the palette contract (tools/verify-palette.mjs)`);
    continue;
  }
  const resolved = followChain(role.name);
  if (resolved !== pinned.step) {
    fail("semantics.less", `@${role.name} resolves to @${resolved}, the contract says @${pinned.step}`);
  }
  const alpha = role.value.match(/^fade\(@[a-z0-9-]+,\s*(\d+)%\)$/)?.[1];
  if (pinned.alpha === undefined && alpha) fail("semantics.less", `@${role.name} is translucent but the contract says solid`);
  if (pinned.alpha !== undefined && Number(alpha) !== pinned.alpha) {
    fail("semantics.less", `@${role.name} uses ${alpha ?? "no"}% alpha, the contract says ${pinned.alpha}%`);
  }
  const hasRgb = roleNames.has(`${role.name}-rgb`);
  if (hasRgb === (pinned.alpha !== undefined)) {
    fail("semantics.less", `@${role.name} ${hasRgb ? "has" : "has no"} \`-rgb\` companion, expected the opposite for a ${pinned.alpha === undefined ? "solid" : "translucent"} role`);
  }
}
for (const extra of Object.keys(CONTRACT)) {
  if (!roleNames.has(extra)) fail("semantics.less", `the contract names @${extra}, which the module does not define`);
}

// --- compile the fixture per flavor and accent --------------------------------

const workRoot = await mkdtemp(join(tmpdir(), "catppuccin-palette-"));
const [fixture] = await build({ siteRoot: join(ROOT, "docs", "design", "poc"), outDir: join(workRoot, "poc"), only: ["palette.test"] });
const shipped = await build({ outDir: join(workRoot, "shipped") });
if (!fixture) {
  console.error("palette gate FAILED (1)\n  - docs/design/poc/palette.test was not built");
  process.exit(1);
}

const compile = async (artifact, selections, scope) => {
  try {
    return await compileArtifact(artifact, selections);
  } catch (error) {
    fail(scope, `Less compile failed (${JSON.stringify(selections)}): ${error.message.split("\n")[0]}`);
    return null;
  }
};

const tokens = (css) => {
  const map = new Map();
  postcss.parse(css).walkDecls((decl) => {
    if (decl.prop.startsWith("--semantic-")) map.set(decl.prop.slice("--semantic-".length), decl.value.replace(/\s+/g, " ").trim());
  });
  return map;
};

const schemeOf = (css) => {
  let value = null;
  postcss.parse(css).walkDecls((decl) => {
    if (value === null && decl.prop === "color-scheme") value = decl.value.replace(/\s*!important$/, "");
  });
  return value;
};

const emitted = new Map(); // flavor -> tokens of the mauve compile, for the doc table
for (const flavor of FLAVORS) {
  for (const accent of ACCENTS) {
    const css = await compile(fixture.file, { ...selectionsFromArtifact(fixture.file), flavor, accentColor: accent }, `palette.test/${flavor}/${accent}`);
    if (!css) continue;
    const values = tokens(css);
    if (accent === "mauve") emitted.set(flavor, values);

    for (const role of definitions) {
      const expected = expectation(role, flavor, accent);
      if (expected === null) {
        fail("semantics.less", `cannot derive an expectation for ${role.name} (${role.value})`);
        continue;
      }
      const actual = values.get(role.name);
      if (actual === undefined) {
        fail(`${flavor}/${accent}`, `role ${role.name} is not emitted by the fixture`);
        continue;
      }
      if (actual.toLowerCase() !== expected) {
        fail(`${flavor}/${accent}`, `${role.name}: emitted ${actual}, palette says ${expected} (defined as ${role.value})`);
      }
    }

    const scheme = schemeOf(css);
    const expectedScheme = flavor === "latte" ? "light" : "dark";
    if (scheme !== expectedScheme) fail(`${flavor}/${accent}`, `color-scheme is ${scheme}, expected ${expectedScheme}`);
  }
}

// --- required roles and role coverage ---------------------------------------

for (const [category, role] of Object.entries(REQUIRED_ROLES)) {
  if (!roleNames.has(role)) fail("semantics.less", `the ${category} category has no role (expected @${role})`);
}
const stray = [...(emitted.get("mocha") ?? new Map()).keys()].filter((name) => !roleNames.has(name));
if (stray.length) fail("fixture", `the fixture emits roles the module does not define: ${stray.join(", ")}`);

// --- shipped adapters follow the flavor without edits ------------------------

const ADAPTER_TOKENS = [
  { slug: "x.com", role: "canvas", token: "--x-bg-primary" },
  { slug: "reddit.com", role: "canvas", token: "--color-neutral-background" },
  { slug: "tiktok.com", role: "canvas", token: "--tux-colorBGPrimary" },
];
for (const { slug, role, token } of ADAPTER_TOKENS) {
  const adapter = shipped.find((entry) => entry.slug === slug);
  if (!adapter) {
    fail("adapters", `${slug} is not built`);
    continue;
  }
  for (const flavor of FLAVORS) {
    const css = await compile(adapter.file, { ...selectionsFromArtifact(adapter.file), flavor }, `${slug}/${flavor}`);
    if (!css) continue;
    const decl = postcss
      .parse(css)
      .nodes.filter((node) => node.type === "atrule")
      .flatMap((node) => node.nodes ?? [])
      .flatMap((node) => (node.type === "rule" ? node.nodes : node.nodes?.flatMap((inner) => inner.nodes ?? []) ?? []))
      .find((node) => node.type === "decl" && node.prop === token);
    const expected = PALETTE[flavor].base;
    if (!decl) fail(`${slug}/${flavor}`, `site token ${token} is missing from the compiled adapter`);
    else if (decl.value.toLowerCase() !== expected) fail(`${slug}/${flavor}`, `site token ${token} is ${decl.value}, palette ${role} is ${expected}`);
  }
}

// --- shared modules carry no colour literal ----------------------------------

for (const file of await readdir(join(ROOT, "src", "lib"))) {
  if (file === "palette.less") continue;
  const source = await readFile(join(ROOT, "src", "lib", file), "utf8");
  // Comments may explain the conventions with examples; only real declarations
  // are checked.
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const literals = [...text.matchAll(/#[0-9a-f]{3,8}\b|\brgba?\([^)]*\)|\bhsla?\([^)]*\)/gi)].map((m) => m[0]);
  if (literals.length) fail(`src/lib/${file}`, `carries colour literals instead of palette steps: ${literals.slice(0, 5).join(", ")}`);
}

await rm(workRoot, { recursive: true, force: true });

// --- markdown (docs/design/palette.md) --------------------------------------

function renderTables() {
  const solid = definitions.filter((d) => !d.name.endsWith("-rgb") && !d.value.startsWith("fade("));
  const tints = definitions.filter((d) => d.value.startsWith("fade("));
  const rgb = definitions.filter((d) => d.name.endsWith("-rgb"));
  const table = (header, rows) => {
    const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i] ?? "").length)));
    const line = (cells) => `| ${cells.map((c, i) => String(c ?? "").padEnd(widths[i])).join(" | ")} |`;
    return [line(header), `| ${widths.map((w) => "-".repeat(w)).join(" | ")} |`, ...rows.map(line)].join("\n");
  };
  const valueIn = (flavor, name) => emitted.get(flavor)?.get(name) ?? "";
  return [
    "### Solid roles",
    "",
    table(["role", "resolves to", ...FLAVORS], solid.map((d) => [`\`@${d.name}\``, `\`${d.value}\``, ...FLAVORS.map((f) => `\`${valueIn(f, d.name)}\``)])),
    "",
    "### Translucent roles (accent: the fixture default, mauve)",
    "",
    table(["role", "resolves to", ...FLAVORS], tints.map((d) => [`\`@${d.name}\``, `\`${d.value}\``, ...FLAVORS.map((f) => `\`${valueIn(f, d.name)}\``)])),
    "",
    "### RGB triplets (mocha, accent mauve)",
    "",
    table(["role", "resolves to", "mocha"], rgb.map((d) => [`\`@${d.name}\``, `\`${d.value}\``, `\`${valueIn("mocha", d.name)}\``])),
  ].join("\n");
}

if (markdown) {
  console.log(renderTables());
  process.exit(failures.length ? 1 : 0);
}

// The documentation must not drift from the compiled output.
const paletteDoc = await readFile(join(ROOT, "docs", "design", "palette.md"), "utf8");
const from = paletteDoc.indexOf("### Solid roles");
const to = paletteDoc.indexOf("Roles cover the required categories");
if (from === -1 || to === -1) fail("docs", "docs/design/palette.md no longer holds the generated tables");
else if (paletteDoc.slice(from, to).trim() !== renderTables().trim()) {
  fail("docs", "docs/design/palette.md tables are stale; regenerate with: npm run verify:palette:markdown");
}

if (failures.length) {
  console.error(`palette gate FAILED (${failures.length})`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  `palette gate OK — ${definitions.length} roles × ${FLAVORS.length} flavors × ${ACCENTS.length} accents = ${definitions.length * FLAVORS.length * ACCENTS.length} values matched the palette; color-scheme correct per flavor; ${ADAPTER_TOKENS.length} shipped adapters follow the flavor without edits; no colour literal outside src/lib/palette.less.`,
);
