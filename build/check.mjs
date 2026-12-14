// Verifies the generated styles. Three independent checks:
//
//  1. metadata    — required keys present, @var lines parse, name+namespace unique
//  2. compile     — the generated Less compiles for every flavor, accent and
//                   switch setting, leaving no mixin call or Less variable behind
//  3. fidelity    — for ports that declare a baseline (meta.json > baseline),
//                   every declaration of the baseline style survives, and the
//                   only added declarations are the documented ones
//
// Fidelity is compared as a set of `property: value !important` strings after
// resolving the `var(--rd-*)` / `var(--ctp-*)` palette copies the baseline styles
// used: the port inlines the shared palette instead, so both sides are compared
// as colours, not as text. Selector-level fidelity is not machine-checked.
//
// A port may merge several baseline styles for one domain (meta.json >
// baseline.ids). When the merged styles disagree about a value, the port keeps
// the value of the declared `winner` id; a declaration lost that way is accepted
// when the port carries the winner's value either for the same selector group
// and property, or (for custom properties) for the same property anywhere.
// Anything else has to be listed in `baseline.dropped` with a reason, and every
// declaration the port adds has to be listed in `baseline.added` with a reason.
//
// Usage: node build/check.mjs

import { readFile, writeFile, readdir, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import less from "less";
import postcss from "postcss";
import { RAW_ROOT as REPO_ROOT } from "./repo.mjs";
import { build, VERSION } from "./build.mjs";
import { STATES } from "../tools/lib/compatibility.mjs";
import {
  MOCHA,
  PALETTE_COPY_RE,
  PALETTE_COPY_PREFIXES,
  paletteValue,
  resolvePaletteVars,
  normalizeValue,
  declarations,
  propertiesOf,
  PROP,
  declarationIndex,
  paletteCopy,
  normalizeBaseline,
} from "../tools/lib/palette.mjs";

const ROOT = join(import.meta.dirname, "..");
const FLAVORS = ["latte", "frappe", "macchiato", "mocha"];
const VAR_TYPES = ["select", "checkbox"];

const failures = new Set();
const fail = (slug, message) => failures.add(`${slug}: ${message}`);

// --- shared palette ---------------------------------------------------------
//
// The palette view — what "the same declaration" means across a baseline's own
// colour copy, the modern colour syntax and a port's tokens — lives in
// tools/lib/palette.mjs so the audit tools cannot drift from this check.

// A declaration that is not inside a ruleset is invalid CSS: browsers drop it and
// nothing reports it, so a port that emits one (a mixin call at the top level that
// only produces custom properties, for instance) looks green while doing nothing.
const strayDeclarations = (css) => {
  const found = [];
  const visit = (container) => {
    for (const node of container.nodes ?? []) {
      if (node.type === "decl") found.push(`${node.prop}: ${node.value}`);
      else if (node.type === "atrule" && node.name !== "font-face" && node.name !== "keyframes") visit(node);
    }
  };
  visit(postcss.parse(css));
  return found;
};

// A Less variable that survived into the output (`@base` in a value) means the
// port referenced something the compiler could not resolve.
const unresolved = (css) => {
  const found = new Set();
  postcss.parse(css).walk((node) => {
    if (node.type === "decl" && /@[a-z-]/i.test(node.value)) found.add(`${node.prop}: ${node.value}`);
  });
  return found;
};

// Additions the collection makes on purpose. Anything else is a port mistake.
const INTENDED_ADDITIONS = [/^font-family: "Maple Mono NF CN"/, /^color-scheme: (light|dark) !important$/];

// A custom property a port *reads* (`var(--x)`) and nothing defines: the browser
// then paints the declaration's fallback, i.e. nothing. Two classes are failures:
// a name one of the port's own baseline styles declared and the port no longer
// does (the site never declared it — this is the class of bug the YouTube port hit
// with 235 `var(--ctp-*)` references to a palette copy the transcription had
// dropped), and a name in the vocabulary of a baseline's palette copy. A name that
// none of them ever declared may be provided by the site at runtime (X sets
// `--x-*` on elements), so it is reported without failing.
const PALETTE_VOCABULARY = new RegExp(`^--(?:${PALETTE_COPY_PREFIXES.join("|")})-`);
const customPropertyUse = (css) => {
  const defined = new Set();
  const used = new Set();
  postcss.parse(css).walkDecls((decl) => {
    if (decl.prop.startsWith("--")) defined.add(decl.prop);
    for (const [, name] of decl.value.matchAll(/var\(\s*(--[\w-]+)/g)) used.add(name);
  });
  return { defined, used };
};

const baselineCss = (meta, id) => meta.baseline.sources[id];

// --- metadata ---------------------------------------------------------------

function checkMetadata(slug, file, seen, channel = "dist") {
  const block = file.match(/\/\* ==UserStyle==([\s\S]*?)==\/UserStyle== \*\//);
  if (!block) {
    fail(slug, "no metadata block");
    return null;
  }
  const lines = block[1].split("\n").map((l) => l.trim()).filter(Boolean);

  const required = ["@name", "@namespace", "@version", "@description", "@license", "@updateURL", "@preprocessor less"];
  for (const key of required) {
    if (!lines.some((l) => l.startsWith(key))) fail(slug, `metadata is missing ${key}`);
  }

  const key = (name) => lines.find((l) => l.startsWith(`@${name} `))?.slice(name.length + 2).trim() ?? "";
  const id = `${key("name")}|${key("namespace")}`;
  if (seen.has(id)) fail(slug, `duplicate @name + @namespace (${id})`);
  seen.add(id);

  // `RAW_ROOT` is the raw root of this repository's default branch
  // (build/repo.mjs); every artifact must poll a path under it.
  if (!key("updateURL").startsWith(`${REPO_ROOT}/`)) {
    fail(slug, `@updateURL does not point into this repository: ${key("updateURL")}`);
  }
  // Every artifact polls the path of its own set: a stable style must not be
  // updated from `experimental/`, and an experimental one must not be updated
  // from the release path (docs/design/decisions/0013-experimental-distribution.md).
  const channelRoot = `${REPO_ROOT}/${channel}/`;
  if (!key("updateURL").startsWith(channelRoot)) {
    fail(slug, `@updateURL points at ${key("updateURL")} instead of the ${channel} channel (${channelRoot}…)`);
  }
  if (key("downloadURL") !== key("updateURL")) {
    fail(slug, `@downloadURL and @updateURL differ: ${key("downloadURL")} vs ${key("updateURL")}`);
  }
  // One version for the whole distribution (build/build.mjs reads package.json).
  if (key("version") !== VERSION) {
    fail(slug, `@version is "${key("version")}", package.json says "${VERSION}"`);
  }

  const parsed = [...block[1].matchAll(/@var\s+(\w+)\s+(\w+)\s+"([^"]+)"\s+(\[[^\]]+\]|\S+)/g)];
  const vars = parsed.map(([, type, name, label, raw]) => {
    const options = [...raw.matchAll(/"([^"]+)"/g)].map((m) => m[1].split(":")[0]);
    const defaults =
      type === "select"
        ? [...raw.matchAll(/"([^"*]+)\*"/g)].map((m) => m[1].split(":")[0])
        : [raw.trim()];
    return { type, name, label, raw, options, defaults };
  });

  if (vars.length !== parsed.length) fail(slug, "some @var lines could not be parsed");
  for (const v of vars) {
    if (!VAR_TYPES.includes(v.type)) fail(slug, `@var ${v.name} has unsupported type ${v.type}`);
    if (!/^[\w-]+$/.test(v.name)) fail(slug, `@var name is malformed: ${v.name}`);
    if (!v.label) fail(slug, `@var ${v.name} has an empty label`);
    if (v.defaults.length !== 1) fail(slug, `@var ${v.name} must mark exactly one default`);
    if (v.type === "select") {
      if (v.options.length === 0) fail(slug, `@var ${v.name} has no options`);
      for (const option of v.options) {
        if (!/^[a-z0-9]+$/.test(option)) fail(slug, `@var ${v.name} option is malformed: ${option}`);
      }
    } else if (!["0", "1"].includes(v.defaults[0])) {
      fail(slug, `@var checkbox ${v.name} must default to 0 or 1`);
    }
  }

  const names = vars.map((v) => v.name);
  if (new Set(names).size !== names.length) fail(slug, "duplicate @var name");
  if (!names.includes("accentColor")) fail(slug, "missing @var accentColor");
  if (!names.includes("flavor") && !(names.includes("lightFlavor") && names.includes("darkFlavor"))) {
    fail(slug, "missing @var flavor (or lightFlavor + darkFlavor)");
  }
  for (const v of vars.filter((v) => /flavor/i.test(v.name))) {
    for (const flavor of FLAVORS) {
      if (!v.options.includes(flavor)) fail(slug, `@var ${v.name} is missing the ${flavor} option`);
    }
  }
  return vars;
}

// Compiles one generated style the way Stylus would: the @var selections are
// injected as Less variables, the metadata comment is ignored by Less.
async function compile(slug, file, selections) {
  const source = Object.entries(selections)
    .map(([name, value]) => `@${name}: ${value};`)
    .join("\n");
  try {
    const { css } = await less.render(`${source}\n${file}`, { javascriptEnabled: false });
    return css;
  } catch (error) {
    fail(slug, `Less compile failed (${JSON.stringify(selections)}): ${error.message}`);
    return null;
  }
}

// --- fidelity ---------------------------------------------------------------

function checkFidelity(slug, meta, id, css, winnerDecls, winnerIndex) {
  const baseline = normalizeBaseline(baselineCss(meta, id));

  const actual = declarations(css);
  const actualIndex = declarationIndex(css);
  const actualProps = propertiesOf(actual);
  const winnerValues = new Map();
  for (const decl of winnerDecls) {
    const prop = PROP(decl);
    winnerValues.set(prop, new Set([...(winnerValues.get(prop) ?? []), decl]));
  }
  const dropped = (text) => (meta.baseline.dropped ?? []).some((entry) => new RegExp(entry.pattern).test(text));

  for (const [key, values] of declarationIndex(baseline)) {
    const actualValues = actualIndex.get(key);
    if (actualValues && [...values].some((value) => actualValues.has(value))) continue;
    // The merged styles disagree about this selector's property: the winner's
    // value for the same selector + property is the one a merge keeps.
    const winning = winnerIndex.get(key);
    if (actualValues && winning && [...winning].some((value) => actualValues.has(value))) continue;

    const prop = key.slice(key.lastIndexOf("|") + 1);
    for (const text of values) {
      if (actual.has(text)) continue; // survived in a different selector group
      if (paletteCopy(text)) continue;
      // Token value chosen by the winner id: accepted when the port carries the
      // winner's value for that token.
      const winner = prop.startsWith("--") ? winnerValues.get(prop) : undefined;
      if (winner && actualProps.has(prop) && [...winner].some((decl) => actual.has(decl))) continue;
      if (dropped(text)) continue;
      fail(slug, `declaration lost from baseline id ${id}: ${text}`);
    }
  }
}

function checkAdditions(slug, meta, css, union) {
  const actual = declarations(css);
  const added = (text) => (meta.baseline.added ?? []).some((entry) => new RegExp(entry.pattern).test(text));
  for (const text of actual) {
    if (union.has(text)) continue;
    if (INTENDED_ADDITIONS.some((re) => re.test(text))) continue;
    if (added(text)) continue;
    fail(slug, `undeclared declaration added by the port: ${text}`);
  }
}

// --- baseline bookkeeping ---------------------------------------------------

async function loadBaseline(slug, meta) {
  const json = JSON.parse(await readFile(join(ROOT, meta.baseline.file), "utf8"));
  const ids = meta.baseline.ids ?? [meta.baseline.id];
  meta.baseline.sources = {};
  for (const id of ids) {
    const style = json.find((entry) => entry?.id === id);
    if (!style) {
      fail(slug, `baseline id ${id} not found in ${meta.baseline.file}`);
      continue;
    }
    meta.baseline.sources[id] = style.sections.map((s) => s.code ?? "").join("\n");
  }
  if (meta.baseline.winner && !(meta.baseline.winner in meta.baseline.sources)) {
    fail(slug, `baseline winner ${meta.baseline.winner} is not one of the merged ids`);
  }
  for (const list of ["dropped", "added"]) {
    for (const entry of meta.baseline[list] ?? []) {
      if (!entry.reason) fail(slug, `baseline.${list} entry without a reason: ${entry.pattern}`);
    }
  }
  return ids;
}

// --- run --------------------------------------------------------------------

// `--only <slug>…` checks just those adapters: while one adapter is being written,
// another one mid-edit must not stop the first from being verified, and a scoped
// run must not assert anything about the collection's directories (the release
// gate runs without the flag). build/build.mjs prunes the output directories only
// for an unscoped build, so a scoped run leaves the other artifacts alone.
const only = process.argv.includes("--only") ? process.argv.slice(process.argv.indexOf("--only") + 1) : null;
const built = await build({ only });
if (built.length === 0) fail("collection", only ? `no adapter matched --only ${only.join(" ")}` : "no sites found under src/sites");

// --- build determinism and artifact housekeeping ----------------------------

const replayDir = join(tmpdir(), `catppuccin-stylus-${process.pid}`);
const replay = await build({ outDir: replayDir, only });
for (const { slug, file } of replay) {
  if (file !== built.find((b) => b.slug === slug)?.file) fail(slug, "build is not deterministic: a second build differs");
}
await rm(replayDir, { recursive: true, force: true });

// dist/ holds the release set (the adapters that have been measured) and
// experimental/ the rest; an adapter appears in exactly one of them, and neither
// directory may carry a style of the other set (docs/design/decisions/0013).
const dist = await readdir(join(ROOT, "dist"));
const seenIds = new Set();
if (!only) {
  const artifacts = dist.filter((f) => f.endsWith(".user.less")).sort();
  const expected = built.filter((b) => !b.experimental).map((b) => `${b.slug}.user.less`).sort();
  if (JSON.stringify(artifacts) !== JSON.stringify(expected)) {
    fail("collection", `dist/ does not match the supported adapters: [${artifacts}] vs [${expected}]`);
  }
  const experimentalDir = (await readdir(join(ROOT, "experimental")).catch(() => [])).filter((f) => f.endsWith(".user.less")).sort();
  const expectedExperimental = built.filter((b) => b.experimental).map((b) => `${b.slug}.user.less`).sort();
  if (JSON.stringify(experimentalDir) !== JSON.stringify(expectedExperimental)) {
    fail("collection", `experimental/ does not match the experimental adapters: [${experimentalDir}] vs [${expectedExperimental}]`);
  }

  // The distribution artifacts (build/distribution.mjs) are part of dist/ as well:
  // a release ships them together with the per-site styles.
  const DISTRIBUTION = ["catppuccin.user.css", "stylus-backup.json", "SHA256SUMS"];
  for (const file of DISTRIBUTION) {
    if (!dist.includes(file)) fail("collection", `dist/${file} is missing — run: npm run build`);
  }
  // The experimental channel publishes its own three files — only when it has an
  // adapter (an empty bundle would be a style that themes nothing).
  if (expectedExperimental.length) {
    const experimental = await readdir(join(ROOT, "experimental")).catch(() => []);
    for (const file of ["catppuccin-experimental.user.css", "stylus-backup.json", "SHA256SUMS"]) {
      if (!experimental.includes(file)) fail("collection", `experimental/${file} is missing — run: npm run build`);
    }
  }
}

// A unified artifact is one style for a whole set: its metadata must hold the same
// contract as a per-site one — including the channel of the set it belongs to —
// its switches must be namespaced (no two adapters may share a checkbox), and it
// must carry one @-moz-document per member and no adapter of the other set. A
// scoped run cannot say anything about them (they hold every adapter).
async function checkUnifiedArtifact({ label, file, channel, members, others }) {
  const vars = checkMetadata(label, file, seenIds, channel);
  const switchNames = (vars ?? []).filter((v) => v.type === "checkbox").map((v) => v.name);
  for (const name of ["squareUI", "typography"]) if (!switchNames.includes(name)) fail(label, `the unified artifact does not offer the ${name} switch`);
  const unnamespaced = switchNames.filter((name) => !["squareUI", "typography"].includes(name) && !members.some((b) => name.toLowerCase().startsWith(b.slug.split(".")[0])));
  for (const name of unnamespaced) fail(label, `the unified artifact's switch ${name} is not namespaced with an adapter slug`);
  const blocks = file.match(/@-moz-document/g)?.length ?? 0;
  if (blocks !== members.length) fail(label, `the unified artifact carries ${blocks} @-moz-document block(s) for its ${members.length} site(s)`);
  // The other set's *scopes* must not appear in this artifact's code: the metadata
  // header mentions the repository host (`github.com`) and the comments name
  // sibling adapters, so only the scope tokens of a real `@-moz-document` count.
  const code = file.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const { slug, meta } of others) {
    for (const scope of meta.match ?? []) {
      if (code.includes(scope)) fail(label, `the unified artifact carries ${slug}'s scope (${scope}), which belongs to the other set`);
    }
  }
  if (!vars) return;
  const selections = Object.fromEntries(vars.map((v) => [v.name, v.defaults[0]]));
  for (const flavor of FLAVORS) {
    const css = await compile(label, file, { ...selections, flavor });
    if (!css) continue;
    for (const decl of unresolved(css)) fail(label, `unresolved Less variable left in output: ${decl}`);
    for (const decl of strayDeclarations(css)) fail(label, `declaration outside a ruleset (browsers drop it): ${decl}`);
  }
}

if (!only) {
  const stableArtifact = await readFile(join(ROOT, "dist", "catppuccin.user.css"), "utf8").catch(() => null);
  if (stableArtifact) {
    await checkUnifiedArtifact({
      label: "catppuccin",
      file: stableArtifact,
      channel: "dist",
      members: built.filter((b) => !b.experimental),
      others: built.filter((b) => b.experimental),
    });
  }
  const experimentalArtifact = await readFile(join(ROOT, "experimental", "catppuccin-experimental.user.css"), "utf8").catch(() => null);
  if (experimentalArtifact) {
    await checkUnifiedArtifact({
      label: "catppuccin-experimental",
      file: experimentalArtifact,
      channel: "experimental",
      members: built.filter((b) => b.experimental),
      others: built.filter((b) => !b.experimental),
    });
  } else if (built.some((b) => b.experimental)) {
    fail("collection", "experimental/catppuccin-experimental.user.css is missing — run: npm run build");
  }
}

// --- immutable migration baseline -------------------------------------------

const BASELINE = "stylus-2026-12-11-12-58.json";
const LOCK = join(ROOT, "build", "baseline.lock.json");
const baselineRaw = await readFile(join(ROOT, BASELINE));
const sha256 = createHash("sha256").update(baselineRaw).digest("hex");
const baselineStyles = JSON.parse(baselineRaw).filter((entry) => entry && typeof entry === "object" && "sections" in entry).length;

if (process.argv.includes("--write-lock")) {
  await writeFile(
    LOCK,
    JSON.stringify(
      {
        file: BASELINE,
        sha256,
        styles: baselineStyles,
        note: "Immutable migration reference (AGENTS.md). Rewrite only when a new export is adopted on purpose; every port's baseline pointers refer to style ids in this file.",
      },
      null,
      2,
    ) + "\n",
  );
  console.log(`baseline.lock.json updated — ${BASELINE} sha256 ${sha256.slice(0, 12)}…, ${baselineStyles} styles`);
  process.exit(0);
}

const lock = JSON.parse(await readFile(LOCK, "utf8"));
if (lock.sha256 !== sha256) {
  fail("baseline", `${BASELINE} differs from build/baseline.lock.json (lock ${lock.sha256.slice(0, 12)}…, file ${sha256.slice(0, 12)}…); adopt a new export deliberately with: npm run build:lock`);
}
if (lock.styles !== baselineStyles) fail("baseline", `${BASELINE} holds ${baselineStyles} styles, lock expects ${lock.styles}`);

for (const { slug, meta, file } of built) {
  const vars = checkMetadata(slug, file, seenIds, meta.status === "experimental" ? "experimental" : "dist");
  if (!vars) continue;

  // The collection's default flavor is Mocha (AGENTS.md mission): an adapter may
  // offer all four, but it must not ship with another one preselected.
  if (meta.defaultFlavor !== "mocha") {
    fail(slug, `defaultFlavor is "${meta.defaultFlavor}"; the collection default is mocha`);
  }

  // The compatibility state every adapter declares (docs/maintenance/compatibility.md).
  if (!STATES.includes(meta.status)) {
    fail(slug, `meta.json status is "${meta.status}", expected one of ${STATES.join(", ")}`);
  }
  if (meta.status !== "supported" && !meta.statusNote) {
    fail(slug, `status "${meta.status}" needs a statusNote saying what is not verified`);
  }

  const selections = {};
  for (const v of vars) selections[v.name] = v.defaults[0];

  const defaultCss = await compile(slug, file, selections);
  if (defaultCss) {
    for (const decl of unresolved(defaultCss)) fail(slug, `unresolved Less variable left in output: ${decl}`);
    for (const decl of strayDeclarations(defaultCss)) fail(slug, `declaration outside a ruleset (browsers drop it): ${decl}`);
  }

  // Flavor x accent matrix, plus the same matrix with every checkbox flipped, so
  // both states of each per-site switch are known to compile. The accent axis
  // uses the default and the last option, the palette colour furthest from it.
  const accentVar = vars.find((v) => v.name === "accentColor");
  const flavorVars = vars.filter((v) => /flavor/i.test(v.name));
  const switches = vars.filter((v) => v.type === "checkbox");
  for (const flavor of FLAVORS) {
    for (const accent of [accentVar.defaults[0], accentVar.options.at(-1)]) {
      for (const flipped of [false, true]) {
        const pick = { ...selections, accentColor: accent };
        for (const v of flavorVars) pick[v.name] = flavor;
        if (flipped) for (const v of switches) pick[v.name] = v.defaults[0] === "0" ? "1" : "0";
        const css = await compile(slug, file, pick);
        if (!css) continue;
        for (const decl of unresolved(css)) fail(slug, `unresolved Less variable left in output: ${decl}`);
      }
    }
  }

  if (!meta.baseline) continue;
  const ids = await loadBaseline(slug, meta);
  const union = new Set();
  const baselineProperties = new Set();
  for (const id of ids) {
    const css = normalizeBaseline(meta.baseline.sources[id]);
    for (const decl of declarations(css)) union.add(decl);
    for (const prop of customPropertyUse(meta.baseline.sources[id]).defined) baselineProperties.add(prop);
  }

  // Every `var(--custom)` the port reads must resolve to something. See
  // customPropertyUse above for why a site-provided name is not a failure.
  if (defaultCss) {
    const { defined, used } = customPropertyUse(defaultCss);
    for (const name of used) {
      if (defined.has(name)) continue;
      if (PALETTE_VOCABULARY.test(name)) {
        fail(slug, `unresolved custom property: ${name} is read but not declared (a palette-copy name, so nothing provides it)`);
      } else if (baselineProperties.has(name)) {
        fail(slug, `unresolved custom property: ${name} is declared by a baseline style this port replaces, but not by the port — the site does not provide it`);
      }
    }
  }

  const winnerId = meta.baseline.winner ?? ids[0];
  const winnerDecls = winnerId in meta.baseline.sources ? declarations(meta.baseline.sources[winnerId]) : new Set();
  const winnerIndex = winnerId in meta.baseline.sources ? declarationIndex(meta.baseline.sources[winnerId]) : new Map();

  for (const id of ids) {
    // A merged port may need a switch on to reproduce the declarations of one of
    // the styles it replaces (meta.json > baseline.profiles).
    const pick = { ...selections, ...(meta.baseline.profiles?.[String(id)] ?? {}) };
    const css = await compile(slug, file, pick);
    if (css) checkFidelity(slug, meta, id, css, winnerDecls, winnerIndex);
  }
  if (defaultCss) checkAdditions(slug, meta, defaultCss, union);
}

if (failures.size) {
  console.error(`check FAILED (${failures.size})`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(`check OK — ${built.length} site(s): ${built.map((b) => b.slug).join(", ")}`);
