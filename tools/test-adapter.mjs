// Per-adapter test: the adapter's own static contract plus its own browser
// fixture. One adapter, one directory: adding a website means adding
// src/sites/<slug>/{meta.json,style.less,tests/{fixture.html,expect.json}} and
// nothing else in the repository changes (docs/design/adding-a-website.md).
//
//   node tools/test-adapter.mjs <slug> [<slug>…] [--flavor mocha,latte] [--no-browser]
//   node tools/test-adapter.mjs --all
//
// Static contract, checked on every run (the acceptance rule of the collection):
//   * the adapter never restates a palette value: no hex of the 26 colours in
//     style.less or expect.json — it writes tokens instead
//   * the adapter never sets `font-family`: that is the typography engine's job
// * the adapter uses the shared tokens at least once
//
// Browser part: the fixture is the page the ader targets, reduced to the
// elements its selectors need; the artifact is compiled for the requested flavors
// and switch states and injected into it, and every expectation in expect.json is
// read back from computed styles.
//
//   { "flavors": ["mocha", "latte"],
//     "switches": { "squareUI": "1", "typography": "1" },
//     "checks": [ { "selector": "body", "property": "background-color", "equals": "@canvas" },
//                 { "selector": "input", "property": "border-radius", "equals": "0px" },
//                 { "selector": "pre", "property": "font-family", "contains": "Maple Mono" } ] }
//
// `equals` accepts a literal (`0px`), a palette token (`@base`, `@mauve`) or a
// role token (`@canvas`, `@ink`, `@accent-ink`, `@accent-surface`, …); `notEquals`
// takes the same token form for the value the port must not produce. Tokens are
// resolved by compiling the shared library for the same flavor and accent as the
// artifact, so a fixture never repeats a palette value and the palette stays the
// single source of truth.

import { readFile, readdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import less from "less";
import postcss from "postcss";
import { build, readLib } from "../build/build.mjs";
import { compileArtifact, selectionsFromArtifact, unwrapDocument } from "./lib/adapter.mjs";
import { connect } from "./lib/cdp.mjs";

const ROOT = join(import.meta.dirname, "..");
const SITES = join(ROOT, "src", "sites");
const LIB_SOURCE = await readLib();
const PALETTE = await readFile(join(ROOT, "src", "lib", "palette.less"), "utf8");
const SEMANTICS = await readFile(join(ROOT, "src", "lib", "semantics.less"), "utf8");

const rest = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = rest.indexOf(name);
  return i === -1 ? fallback : rest[i + 1];
};
const NO_BROWSER = rest.includes("--no-browser");
const FLAVORS = (arg("--flavor", "") || "").split(",").map((value) => value.trim()).filter(Boolean);

// Every hex of the four flavors: an adapter that writes one of these has copied
// the palette instead of referencing it.
const PALETTE_HEXES = new Set([...PALETTE.matchAll(/@\w+:\s*(#[0-9a-f]{6})/g)].map(([, hex]) => hex.toLowerCase()));

// The token catalog the probe asks the library for: the 26 palette colours, the
// accent, and every role the `.semantics()` mixin binds. Only the mixin's body
// counts — the helper mixins below it declare locals such as @h/@s/@l.
const sematicsBody = (() => {
  const start = SEMANTICS.indexOf(".semantics()");
  const open = SEMANTICS.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < SEMANTICS.length; i += 1) {
    if (SEMANTICS[i] === "{") depth += 1;
    else if (SEMANTICS[i] === "}") {
      depth -= 1;
      if (depth === 0) return SEMANTICS.slice(open + 1, i);
    }
  }
  throw new Error("could not read the .semantics() mixin from src/lib/semantics.less");
})();
const TOKEN_NAMES = [
  // @accent is bound by #lib.palette() from @accentColor, not by .semantics().
  "accent",
  ...[...PALETTE.match(/@mocha:\s*\{([^}]+)\}/)[1].matchAll(/@([\w]+):/g)].map(([, name]) => name),
  ...[...sematicsBody.matchAll(/^\s*@([\w-]+):/gm)].map(([, name]) => name),
];
const UNIQUE_TOKENS = [...new Set(TOKEN_NAMES)];

const failures = [];
const notes = [];
const fail = (scope, message) => failures.push(`${scope}: ${message}`);

// --- token resolution --------------------------------------------------------

// Compiling the library for the same selections the artifact gets is what keeps a
// fixture free of palette values.
const tokenValues = new Map();
async function resolveTokens(flavor, accent) {
  const key = `${flavor}/${accent}`;
  if (tokenValues.has(key)) return tokenValues.get(key);
  const probe = [
    `@flavor: ${flavor};`,
    `@accentColor: ${accent};`,
    "@squareUI: 1;",
    "@typography: 1;",
    LIB_SOURCE,
    "#catppuccin(@flavor);",
    "#catppuccin(@flavor) {",
    "  #lib.palette();",
    "  #lib.semantics();",
    "  token-probe {",
    ...UNIQUE_TOKENS.filter((name) => !name.endsWith("-rgb")).map((name) => `    ${name}: @${name};`),
    "  }",
    "}",
  ].join("\n");
  const { css } = await less.render(probe);
  const values = {};
  postcss.parse(css).walkRules((rule) => {
    if (rule.selector !== "token-probe") return;
    rule.each((decl) => {
      if (decl.type === "decl") values[decl.prop] = decl.value.trim();
    });
  });
  tokenValues.set(key, values);
  return values;
}

const hexToRgb = (hex) => `rgb(${[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
// A tinted expectation: `equals` names a token, `alpha` adds the fade the adapter
// wrote, so a fixture never repeats the palette values behind `fade(@accent, 40%)`.
const hexToRgba = (hex, alpha) => `rgba(${[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(", ")}, ${alpha})`;
const squash = (value) => String(value).replace(/\s+/g, " ").trim().toLowerCase();

// A computed colour comes back as `rgb(…)`/`rgba(…)` while an expectation is
// written as the token's hex, so the two are compared in one shape.
const sameValue = (property, expected, actual) => {
  const want = squash(expected);
  const have = squash(actual);
  if (want === have) return true;
  if (/^#[0-9a-f]{6}$/.test(want) && /^(rgb|rgba)\(/.test(have)) return squash(hexToRgb(want)) === have;
  return false;
};

// --- one adapter -------------------------------------------------------------

async function loadAdapter(slug) {
  const dir = join(SITES, slug);
  const meta = JSON.parse(await readFile(join(dir, "meta.json"), "utf8").catch(() => "null"));
  const style = await readFile(join(dir, "style.less"), "utf8").catch(() => null);
  const fixture = await readFile(join(dir, "tests", "fixture.html"), "utf8").catch(() => null);
  const expectText = await readFile(join(dir, "tests", "expect.json"), "utf8").catch(() => null);
  return { slug, dir, meta, style, fixture, expect: expectText ? JSON.parse(expectText) : null };
}

function staticContract(adapter) {
  const { slug, style, expect } = adapter;
  if (!style) {
    fail(slug, "style.less is missing");
    return;
  }
  for (const [file, text] of [["style.less", style], ["tests/expect.json", JSON.stringify(expect ?? {})]]) {
    const duplicated = [
      ...new Set([...text.matchAll(/#[0-9a-fA-F]{6}\b/g)].map((match) => match[0].toLowerCase()).filter((hex) => PALETTE_HEXES.has(hex))),
    ];
    if (duplicated.length) fail(slug, `${file} restates palette value(s) ${duplicated.join(", ")} instead of a token`);
  }
  if (/^\s*font-family\s*:/m.test(style.replace(/\/\/.*$/gm, ""))) {
    fail(slug, "style.less sets font-family; the typography engine owns fonts (src/lib/typography.less)");
  }
  if (!/@(?:canvas|base|ink|text|surface0|accent)\b/.test(style)) {
    notes.push(`${slug}: style.less does not reference a shared token by name; check it is not built from literals`);
  }
}

async function browserChecks(adapter, chrome) {
  const { slug, fixture, expect } = adapter;
  if (!fixture || !expect) {
    fail(slug, "tests/{fixture.html,expect.json} are missing");
    return 0;
  }
  const flavorList = FLAVORS.length ? FLAVORS : (expect.flavors ?? ["mocha", "latte"]);
  const switches = expect.switches ?? {};
  const checks = expect.checks ?? [];
  if (!checks.length) fail(slug, "tests/expect.json has no checks");

  const workRoot = await mkdtemp(join(tmpdir(), `catppuccin-adapter-${slug}-`));
  let passed = 0;
  try {
    const [artifact] = await build({ outDir: workRoot, only: [slug] });
    if (!artifact) {
      fail(slug, "the build produced no artifact");
      return 0;
    }
    const defaults = selectionsFromArtifact(artifact.file);
    for (const flavor of flavorList) {
      const selections = { ...defaults, ...switches, flavor };
      const css = unwrapDocument(await compileArtifact(artifact.file, selections));
      const tokens = await resolveTokens(flavor, selections.accentColor);
      const page = await chrome.newPage("about:blank");
      try {
        const html = fixture.includes("</head>") ? fixture.replace("</head>", `<style>\n${css}\n</style>\n</head>`) : `<!doctype html><html><head><style>\n${css}\n</style></head><body>${fixture}</body></html>`;
        const file = join(workRoot, `${slug}-${flavor}.html`);
        await writeFile(file, html);
        await page.navigate(`file://${file}`, { waitUntil: "body", timeout: 20000 });
        for (const check of checks) {
          const expected = typeof check.equals === "string" && check.equals.startsWith("@") ? tokens[check.equals.slice(1)] : check.equals;
          if (check.equals !== undefined && expected === undefined) {
            fail(slug, `${flavor}: ${check.selector} expects unknown token ${check.equals}`);
            continue;
          }
          const actual = await page.evaluateFn(
            (selector, property) => {
              const element = document.querySelector(selector);
              return element ? getComputedStyle(element).getPropertyValue(property).trim() : null;
            },
            check.selector,
            check.property,
          );
          const label = `${flavor}: ${check.selector} { ${check.property} }`;
          if (actual === null) {
            fail(slug, `${label} — the fixture has no element matching ${check.selector}`);
            continue;
          }
          let ok = true;
          if (check.equals !== undefined && check.alpha !== undefined && typeof expected === "string" && expected.startsWith("#")) {
            ok = squash(actual) === squash(hexToRgba(expected, check.alpha));
          } else if (check.equals !== undefined) ok = sameValue(check.property, expected, actual);
          else if (check.contains !== undefined) ok = squash(actual).includes(squash(check.contains));
          else if (check.notEquals !== undefined) {
            const unwanted = typeof check.notEquals === "string" && check.notEquals.startsWith("@") ? tokens[check.notEquals.slice(1)] : check.notEquals;
            if (unwanted === undefined) {
              fail(slug, `${flavor}: ${check.selector} forbids unknown token ${check.notEquals}`);
              continue;
            }
            ok = !sameValue(check.property, unwanted, actual);
          }
          else if (check.matches !== undefined) ok = new RegExp(check.matches).test(actual);
          else {
            fail(slug, `${label} — the check has no equals/contains/notEquals/matches`);
            continue;
          }
          if (ok) passed += 1;
          else {
            const wanted = check.equals !== undefined ? `"${expected}"` : check.contains !== undefined ? `to contain "${check.contains}"` : check.notEquals !== undefined ? `not "${check.notEquals}"` : `to match /${check.matches}/`;
            fail(slug, `${label} is "${actual}", expected ${wanted}`);
          }
        }
      } finally {
        await page.close();
      }
    }
  } finally {
    await rm(workRoot, { recursive: true, force: true });
  }
  return passed;
}

// --- run ---------------------------------------------------------------------

const slugs = rest.includes("--all")
  ? (await readdir(SITES, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
  : rest.filter((value) => !value.startsWith("--") && value !== arg("--flavor", ""));

if (!slugs.length) {
  console.error("usage: node tools/test-adapter.mjs <slug> [<slug>…] [--flavor mocha,latte] [--no-browser] | --all");
  process.exit(2);
}

const adapters = [];
for (const slug of slugs) {
  const adapter = await loadAdapter(slug);
  if (!adapter.meta || !adapter.style) {
    fail(slug, "is not an adapter (meta.json + style.less)");
    continue;
  }
  staticContract(adapter);
  adapters.push(adapter);
}

let checks = 0;
if (!NO_BROWSER && adapters.length) {
  const chrome = await connect({ window: "1280x900" });
  try {
    for (const adapter of adapters) checks += await browserChecks(adapter, chrome);
  } finally {
    await chrome.close();
  }
}

for (const note of notes) console.log(`  note: ${note}`);
if (failures.length) {
  console.error(`test-adapter FAILED (${failures.length})`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  `test-adapter OK — ${adapters.length} adapter(s) (${adapters.map((adapter) => adapter.slug).join(", ")}): static contract and ${checks} fixture check(s)${NO_BROWSER ? " (browser skipped)" : ""}`,
);
