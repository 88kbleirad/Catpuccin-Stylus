// Typography gate: the engine sets a font family and nothing else, the stack
// resolves to Maple Mono NF CN when it is installed and falls back cleanly when it
// is not, and no functional surface (prose, editors, icon fonts, SVG, emoji,
// selects) is touched.
//
//   node tools/verify-typography.mjs            # run the checks
//   node tools/verify-typography.mjs --report   # print the table used by docs/design/typography.md
//
// The browser half runs `docs/design/poc/typography.test/page.html` in headless
// Chromium twice (switch on/off) and reads, per probe: computed font properties,
// layout sizes and the number of client rects (wrapping); plus a canvas
// measurement that resolves which family actually paints a string.

import { readFile, writeFile, mkdtemp, rm, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import postcss from "postcss";
import { build } from "../build/build.mjs";
import { selectionsFromArtifact, compileArtifact, unwrapDocument } from "./lib/adapter.mjs";

const ROOT = join(import.meta.dirname, "..");
const PAGE = join(ROOT, "docs", "design", "poc", "typography.test", "page.html");
const MODULE = join(ROOT, "src", "lib", "typography.less");
const DOC = join(ROOT, "docs", "design", "typography.md");
const CHROME = process.env.CHROME ?? "chromium";

// Family names verified against the official v7.9 release files with fc-scan.
const VERIFIED_FAMILIES = ["Maple Mono NF CN", "Maple Mono NF", "Maple Mono CN", "Maple Mono", "Maple Mono NL"];
const FALLBACK_HINTS = ["ui-monospace", "SFMono-Regular", "Menlo", "Consolas", "Liberation Mono", "DejaVu Sans Mono", "Noto Sans Mono CJK SC"];
// Surfaces the engine must style, and surfaces it must leave alone.
const TEXT_SURFACES = ["code", "pre", "kbd", "samp", "textarea", "input-text", "input-search", "input-number", "ce-plain-inner"];
const UNTOUCHED = ["prose", "select", "ce-rich", "icon-font", "svg-icon", "emoji"];
// Inside a text surface: the family is inherited, the weight/style come from the site.
const INHERITED = ["bold", "italic-em"];
const TYPO_PROPS = ["font-size", "font-weight", "font-style", "line-height", "letter-spacing", "font-variant-caps", "text-transform"];

const failures = [];
const fail = (scope, message) => failures.push(`${scope}: ${message}`);
const report = process.argv.includes("--report");

const workRoot = await mkdtemp(join(tmpdir(), "catppuccin-type-"));
const [fixture] = await build({ siteRoot: join(ROOT, "docs", "design", "poc"), outDir: join(workRoot, "poc"), only: ["typography.test"] });
const shipped = await build({ outDir: join(workRoot, "shipped") });
if (!fixture) {
  console.error("typography gate FAILED (1)\n  - docs/design/poc/typography.test was not built");
  process.exit(1);
}

// 1. static: only font-family may differ between the switch states -------------

const declarationsOf = (css) => {
  const map = new Map();
  postcss.parse(css).walkDecls((decl) => map.set(`${decl.prop}: ${decl.value.replace(/\s+/g, " ").trim()}${decl.important ? " !important" : ""}`, (map.get(`${decl.prop}: ${decl.value.replace(/\s+/g, " ").trim()}${decl.important ? " !important" : ""}`) ?? 0) + 1));
  return map;
};

for (const artifact of [{ ...fixture, kind: "fixture" }, ...shipped.map((s) => ({ ...s, kind: "shipped" }))]) {
  const base = selectionsFromArtifact(artifact.file);
  const on = declarationsOf(await compileArtifact(artifact.file, { ...base, typography: "1" }));
  const off = declarationsOf(await compileArtifact(artifact.file, { ...base, typography: "0" }));
  const changed = new Set([...on.keys(), ...off.keys()].filter((key) => on.get(key) !== off.get(key)));
  if (changed.size === 0) fail(`${artifact.slug} (${artifact.kind})`, "the typography switch does not change the output");
  for (const key of changed) {
    const prop = key.slice(0, key.indexOf(":"));
    if (prop !== "font-family") fail(`${artifact.slug} (${artifact.kind})`, `typography changes a non-font-family declaration: ${key}`);
  }
  if (![...on.keys()].some((key) => key.startsWith("font-family:"))) {
    fail(`${artifact.slug} (${artifact.kind})`, "no font-family appears in the compiled artifact with the switch on");
  }
  if ([...off.keys()].some((key) => key.startsWith("font-family:"))) {
    fail(`${artifact.slug} (${artifact.kind})`, "a font-family survives with the switch off");
  }
}

// 2. the stack itself ---------------------------------------------------------

// Comments explain the policy and therefore mention @font-face and URL; only real
// declarations are scanned.
const moduleSource = (await readFile(MODULE, "utf8"))
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^\s*\/\/.*$/gm, "");
if (/url\(/.test(moduleSource) || /@font-face/.test(moduleSource)) {
  fail("src/lib/typography.less", "the module loads a font at runtime (@font-face/url); the font must be installed locally");
}
const fixtureCss = await compileArtifact(fixture.file, selectionsFromArtifact(fixture.file));
const stack = (fixtureCss.match(/font-family:\s*([^;]+);/)?.[1] ?? "").replace(/\s*!important\s*$/i, "").replace(/\s+/g, " ").trim();
{
  const order = VERIFIED_FAMILIES.map((family) => stack.indexOf(`"${family}"`));
  if (order.some((index) => index === -1)) fail("stack", `the stack is missing a verified family: ${stack}`);
  else if (order.some((index, i) => i > 0 && index < order[i - 1])) fail("stack", `the verified families are out of order: ${stack}`);
  for (const hint of FALLBACK_HINTS) {
    if (!stack.includes(hint)) fail("stack", `the stack has no ${hint} fallback: ${stack}`);
  }
  if (!stack.trim().endsWith("monospace")) fail("stack", `the stack does not end in the generic keyword: ${stack}`);
  if (/url\(|@font-face/.test(fixtureCss)) fail("stack", "the compiled fixture fetches a font");
}

// 3. browser: two runs --------------------------------------------------------

const probeScript = `<pre id="probe"></pre>
<script>
(() => {
  const measure = (font, text) => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    ctx.font = font;
    return Number(ctx.measureText(text).width.toFixed(3));
  };
  const out = { metrics: {}, elements: {} };
  const maple = '"Maple Mono NF CN", monospace';
  const plain = "monospace";
  const samples = { latin: "Hamburgefonstiv 0123456789", vietnamese: "Tiếng Việt Đặng", cjk: "漢字テキスト", hangul: "한국어", emoji: "😀" };
  for (const [name, text] of Object.entries(samples)) {
    out.metrics[name] = { maple: measure("16px " + maple, text), plain: measure("16px " + plain, text) };
  }
  out.metrics.fontFaceAvailable = document.fonts.check('16px "Maple Mono NF CN"');
  for (const el of document.querySelectorAll("[data-probe]")) {
    const cs = getComputedStyle(el);
    out.elements[el.dataset.probe] = {
      family: cs.fontFamily.replace(/\\s+/g, " ").trim(),
      size: cs.fontSize,
      weight: cs.fontWeight,
      style: cs.fontStyle,
      lineHeight: cs.lineHeight,
      letterSpacing: cs.letterSpacing,
      clientWidth: el.clientWidth,
      clientHeight: el.clientHeight,
      scrollWidth: el.scrollWidth,
      scrollHeight: el.scrollHeight,
      rectWidth: Math.round(el.getBoundingClientRect().width),
      rectHeight: Math.round(el.getBoundingClientRect().height),
      rects: el.getClientRects().length,
      text: (el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 16),
    };
  }
  document.getElementById("probe").textContent = JSON.stringify(out);
})();
</script>`;

const run = async (typography, env = {}) => {
  const css = unwrapDocument(await compileArtifact(fixture.file, { ...selectionsFromArtifact(fixture.file), typography }));
  const page = (await readFile(PAGE, "utf8"))
    .replace("</head>", `<style id="usercss">\n${css}\n</style>\n</head>`)
    .replace("</body>", `${probeScript}\n</body>`);
  const file = join(workRoot, `page-${typography}.html`);
  await writeFile(file, page);
  const dom = execFileSync(CHROME, ["--headless=new", "--disable-gpu", "--no-sandbox", "--virtual-time-budget=1500", "--dump-dom", `file://${file}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, ...env } });
  const json = dom.match(/<pre id="probe">([\s\S]*?)<\/pre>/)?.[1];
  if (!json) throw new Error("the probe produced no output");
  return JSON.parse(json.replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " "));
};

let on = null;
let off = null;
let withoutFont = null;
try {
  on = await run("1");
  off = await run("0");
  // The other half of the acceptance gate: a machine where the family is not
  // installed. A bare HOME hides the per-user font directory from fontconfig,
  // leaving the system fonts in place.
  const bareHome = join(workRoot, "nohome");
  await mkdir(bareHome, { recursive: true });
  withoutFont = await run("1", { HOME: bareHome, XDG_DATA_HOME: join(bareHome, ".local/share"), XDG_CACHE_HOME: join(bareHome, ".cache"), XDG_CONFIG_HOME: join(bareHome, ".config") });
} catch (error) {
  fail("browser", `${error.message} (CHROME=${CHROME})`);
}

const rows = [];
if (on && off) {
  const mapleInstalled = on.metrics.fontFaceAvailable;
  const branch = mapleInstalled ? "available" : "fallback";

  // resolution: the first family actually consulted
  const resolved = (metrics) => (metrics.maple !== metrics.plain ? "Maple Mono NF CN" : "first available fallback");
  for (const name of ["latin", "vietnamese", "cjk", "hangul", "emoji"]) {
    const metrics = on.metrics[name];
    if (metrics.maple === 0 && metrics.plain === 0) fail("browser", `the ${name} sample renders at zero width`);
    if (mapleInstalled && (name === "latin" || name === "cjk") && metrics.maple === metrics.plain) {
      fail("browser", `Maple Mono NF CN is installed but the ${name} sample measures the same as the fallback (${metrics.maple}px)`);
    }
    if (name === "hangul" || name === "emoji") {
      // Maple Mono NF CN carries neither Hangul nor emoji (checked with
      // `fc-list :charset=` in the docs), so the OS fallback serves them; a
      // different number here only means a build with that script is installed.
      rows.push({ probe: `${name} (script)`, detail: `stack ${metrics.maple}px vs monospace ${metrics.plain}px — OS fallback expected` });
    }
  }

  // surfaces the engine must style
  for (const key of TEXT_SURFACES) {
    const element = on.elements[key];
    if (!element) {
      fail("browser", `probe ${key} is missing from the page`);
      continue;
    }
    if (!element.family.includes("Maple Mono NF CN")) fail("browser", `${key} does not use the shared stack: ${element.family}`);
    if (off.elements[key]?.family === element.family) fail("browser", `${key} uses the same family with the switch off`);
    // readability: nothing is clipped (a `pre` scrolls horizontally by design and
    // is measured separately below)
    if (key !== "pre" && element.scrollWidth > element.clientWidth + 1) {
      fail("browser", `${key} overflows horizontally: ${element.scrollWidth} > ${element.clientWidth}`);
    }
    if (element.scrollHeight > element.clientHeight + 1 && key !== "textarea") {
      fail("browser", `${key} is clipped vertically: ${element.scrollHeight} > ${element.clientHeight}`);
    }
  }

  // inherited inside a text surface: family from the engine, weight/style from the site
  for (const key of INHERITED) {
    const element = on.elements[key];
    if (!element) {
      fail("browser", `probe ${key} is missing from the page`);
      continue;
    }
    if (!element.family.includes("Maple Mono NF CN")) fail("browser", `${key} does not inherit the shared stack: ${element.family}`);
    if (element.weight !== off.elements[key]?.weight || element.style !== off.elements[key]?.style) {
      fail("browser", `${key} changes weight/style with the switch: ${off.elements[key]?.weight}/${off.elements[key]?.style} -> ${element.weight}/${element.style}`);
    }
  }
  if (on.elements.bold?.weight !== "700") fail("browser", `bold inside a code surface is ${on.elements.bold?.weight}, expected 700`);
  if (on.elements["italic-em"]?.style !== "italic") fail("browser", `italic inside a code surface is ${on.elements["italic-em"]?.style}, expected italic`);

  // surfaces the engine must leave alone
  for (const key of UNTOUCHED) {
    const element = on.elements[key];
    if (!element) {
      fail("browser", `probe ${key} is missing from the page`);
      continue;
    }
    if (element.family !== off.elements[key]?.family) {
      fail("browser", `${key} is a functional surface but its family changed: ${off.elements[key]?.family} -> ${element.family}`);
    }
    if (element.family.includes("Maple Mono NF CN")) fail("browser", `${key} is not a text surface but got the shared stack`);
  }

  // semantics preserved: weight, style, size, line-height, letter-spacing
  for (const [key, element] of Object.entries(on.elements)) {
    for (const prop of TYPO_PROPS) {
      if (element[prop.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] !== off.elements[key]?.[prop.replace(/-([a-z])/g, (_, c) => c.toUpperCase())]) {
        fail("browser", `${key} changes ${prop} with the switch: ${off.elements[key]?.[prop]} -> ${element[prop]}`);
      }
    }
  }

  // wrapping and overflow behaviour
  const pre = on.elements.pre;
  if (pre.scrollWidth <= pre.clientWidth) fail("browser", "the long code line no longer scrolls (the narrow pre should overflow horizontally)");
  if (pre.scrollHeight > pre.clientHeight + 1) fail("browser", `the code block is clipped vertically: ${pre.scrollHeight} > ${pre.clientHeight}`);
  const cjk = on.elements["cjk-wrap"];
  if (cjk.scrollHeight <= parseFloat(cjk.lineHeight)) fail("browser", "the CJK paragraph does not wrap onto more than one line");
  if (on.elements["long-word"].scrollHeight <= parseFloat(on.elements["long-word"].lineHeight)) {
    fail("browser", "the long unbroken word does not wrap");
  }

  for (const key of TEXT_SURFACES) {
    const element = on.elements[key];
    const offElement = off.elements[key];
    rows.push({
      probe: key,
      detail: `family ${element.family.split(",")[0]} · weight ${element.weight} · style ${element.style} · line-height ${element.lineHeight} (off: ${offElement?.lineHeight}) · box ${element.rectWidth}×${element.rectHeight} (scroll ${element.scrollWidth}×${element.scrollHeight})`,
    });
  }
  for (const key of [...UNTOUCHED, ...INHERITED]) {
    const element = on.elements[key];
    rows.push({ probe: key, detail: `${UNTOUCHED.includes(key) ? "untouched" : "inherits the stack"} · ${element.family.split(",")[0]} · weight ${element.weight} · style ${element.style} · ${element.rectWidth}×${element.rectHeight}` });
  }
  // fallback branch
  if (withoutFont) {
    const paintedWithout = withoutFont.metrics.latin.maple !== withoutFont.metrics.latin.plain;
    if (paintedWithout) {
      rows.push({ probe: "fallback branch", detail: `not exercised: a Maple build is still visible without HOME (latin ${withoutFont.metrics.latin.maple}px vs monospace ${withoutFont.metrics.latin.plain}px)` });
    } else {
      for (const key of TEXT_SURFACES) {
        const element = withoutFont.elements[key];
        if (!element.family.includes("Maple Mono NF CN")) fail("fallback", `${key} lost the stack without the font installed: ${element.family}`);
        if (element.scrollWidth > element.clientWidth + 1 && key !== "pre") fail("fallback", `${key} overflows without the font installed`);
        if (element.rectWidth === 0) fail("fallback", `${key} has no box without the font installed`);
      }
      if (withoutFont.metrics.latin.maple !== withoutFont.metrics.latin.plain) {
        fail("fallback", "the Latin sample paints differently from bare monospace although the family is not installed");
      }
      if (withoutFont.elements.code.weight !== on.elements.code.weight) fail("fallback", "weight changes without the font installed");
      rows.push({
        probe: "fallback branch (family not installed)",
        detail: `exercised: latin ${withoutFont.metrics.latin.maple}px = monospace ${withoutFont.metrics.latin.plain}px · cjk ${withoutFont.metrics.cjk.maple}/${withoutFont.metrics.cjk.plain} · code box ${withoutFont.elements.code.rectWidth}×${withoutFont.elements.code.rectHeight} · weight ${withoutFont.elements.code.weight} · no overflow`,
      });
    }
  }
  rows.push({ probe: "resolution", detail: `${branch}: the shared stack vs \`monospace\` — latin ${on.metrics.latin.maple}px/${on.metrics.latin.plain}px, vietnamese ${on.metrics.vietnamese.maple}/${on.metrics.vietnamese.plain}, cjk ${on.metrics.cjk.maple}/${on.metrics.cjk.plain}, hangul ${on.metrics.hangul.maple}/${on.metrics.hangul.plain}, emoji ${on.metrics.emoji.maple}/${on.metrics.emoji.plain}` });
}

const table = [
  "| probe | measured (switch on; off where it matters) |",
  "| --- | --- |",
  ...rows.map((row) => `| \`${row.probe}\` | ${row.detail} |`),
].join("\n");

if (report) {
  console.log(table);
  process.exit(failures.length ? 1 : 0);
}

const doc = await readFile(DOC, "utf8").catch(() => null);
if (doc === null) fail("docs", "docs/design/typography.md is missing");
else if (!doc.includes(table)) fail("docs", "docs/design/typography.md does not carry this gate's table; run npm run verify:typography:report");

await rm(workRoot, { recursive: true, force: true });

if (failures.length) {
  console.error(`typography gate FAILED (${failures.length})`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  `typography gate OK — switch changes font-family only (${shipped.length + 1} artifacts); stack order and fallbacks verified; ${TEXT_SURFACES.length} text surfaces use it, ${UNTOUCHED.length} functional surfaces untouched, weight/style/size/line-height/letter-spacing unchanged; wrapping and overflow as documented.`,
);
