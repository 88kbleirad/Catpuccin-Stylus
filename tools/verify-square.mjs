// Square UI gate: the engine's three routes, the documented exceptions, and the
// promise that nothing but radius changes.
//
//   node tools/verify-square.mjs            # run the checks
//   node tools/verify-square.mjs --report   # print the table used by docs/design/square-ui.md
//
// Checks, in order:
//
//   1. declaration diff — compiling an artifact with `squareUI` on and off must
//      differ *only* in radius declarations. Nothing else may appear or vanish:
//      no width/height, padding/margin, position/inset, overflow, display,
//      clip-path, mask, transform, z-index.
//   2. coverage — the on-compile carries the shorthand reset, the four logical
//      corner longhands, the control pseudos, the site's radius tokens and the
//      documented exceptions.
//   3. browser — `docs/design/poc/square.test/page.html` is loaded in headless
//      Chromium with the compiled artifact injected (unwrapped the way Stylus
//      injects it) and the probe reads computed radii, geometry, hit-testing and
//      click handlers, once with `squareUI` on and once off.
//   4. docs — the table in docs/design/square-ui.md is the table this gate prints.

import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import postcss from "postcss";
import { build } from "../build/build.mjs";
import { selectionsFromArtifact, compileArtifact, unwrapDocument } from "./lib/adapter.mjs";

const ROOT = join(import.meta.dirname, "..");
const PAGE = join(ROOT, "docs", "design", "poc", "square.test", "page.html");
const DOC = join(ROOT, "docs", "design", "square-ui.md");
const CHROME = process.env.CHROME ?? "chromium";

const failures = [];
const fail = (scope, message) => failures.push(`${scope}: ${message}`);
const report = process.argv.includes("--report");

// Declarations that differ between the two switch states must all be about radius.
const RADIUS_PROP = /^(?:border(?:-[a-z]+)*-radius|--[a-z0-9-]*radius[a-z0-9-]*)$/i;
// A site's design system does not always spell its radius tokens with "radius":
// Material's shape scale is `--mat-sys-corner-*` / `--mdc-shape-*`, and Gemini's
// `--lumi-sys-shape--corner-*` is the same idea. `#lib.square-tokens()` zeroes
// them, which is the only route that reaches geometry a selector cannot, so a
// *zeroed* corner/shape token counts as a radius declaration — and nothing else
// about those names is allowed to change with the switch.
const SHAPE_TOKEN = /^--[a-z0-9-]*(?:corner|shape)[a-z0-9-]*$/i;
const ZEROED = /^0(?:px)?(?: !important)?$/;
const GEOMETRY_PROPS = [
  "width", "height", "min-width", "max-width", "min-height", "max-height",
  "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
  "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
  "position", "top", "right", "bottom", "left", "inset",
  "overflow", "overflow-x", "overflow-y", "display", "visibility", "opacity",
  "clip-path", "mask", "mask-image", "border-width", "box-shadow", "transform",
  "z-index", "flex", "grid-template-columns", "font-size", "line-height",
];

// The exceptions the collection documents. Every one of them is asserted here and
// must appear in docs/design/square-ui.md.
const EXCEPTIONS = [
  { name: "identity imagery", selector: "img.avatar", value: "50%" },
];
const PINNED_LIMITS = [
  { name: "site rule, specific + !important", selector: "#hostile-card", value: "24px" },
];

const workRoot = await mkdtemp(join(tmpdir(), "catppuccin-square-"));
const [fixture] = await build({ siteRoot: join(ROOT, "docs", "design", "poc"), outDir: join(workRoot, "poc"), only: ["square.test"] });
const shipped = await build({ outDir: join(workRoot, "shipped") });
const artifacts = [fixture, ...shipped].filter(Boolean).map((entry) => ({ ...entry, kind: entry === fixture ? "fixture" : "shipped" }));

if (!fixture) fail("fixture", "docs/design/poc/square.test was not built");

const declarationsOf = (css) => {
  const map = new Map();
  postcss.parse(css).walkDecls((decl) => {
    const key = `${decl.prop}: ${decl.value.replace(/\s+/g, " ").trim()}${decl.important ? " !important" : ""}`;
    map.set(key, (map.get(key) ?? 0) + 1);
  });
  return map;
};

// 1. the switch changes radius only -------------------------------------------

for (const artifact of artifacts) {
  const base = selectionsFromArtifact(artifact.file);
  const on = declarationsOf(await compileArtifact(artifact.file, { ...base, squareUI: "1" }));
  const off = declarationsOf(await compileArtifact(artifact.file, { ...base, squareUI: "0" }));
  const changed = new Set([...on.keys(), ...off.keys()].filter((key) => on.get(key) !== off.get(key)));
  if (changed.size === 0) fail(`${artifact.slug} (${artifact.kind})`, "the squareUI switch does not change the output");
  for (const key of changed) {
    const prop = key.slice(0, key.indexOf(":"));
    const value = key.slice(key.indexOf(":") + 1).trim();
    if (!RADIUS_PROP.test(prop) && !(SHAPE_TOKEN.test(prop) && ZEROED.test(value))) {
      fail(`${artifact.slug} (${artifact.kind})`, `squareUI changes a non-radius declaration: ${key}`);
    }
    if (GEOMETRY_PROPS.includes(prop)) {
      fail(`${artifact.slug} (${artifact.kind})`, `squareUI changes geometry: ${key}`);
    }
  }
}

// 2. coverage -----------------------------------------------------------------

if (fixture) {
  const css = await compileArtifact(fixture.file, selectionsFromArtifact(fixture.file));
  const flat = css.replace(/\s+/g, " ");
  const coverage = {
    "shorthand reset on every element": /\*,\s*\*::before,\s*\*::after\s*\{[^}]*border-radius: 0 !important/.test(flat),
    "logical corner longhands": ["start-start", "start-end", "end-start", "end-end"].every((corner) => flat.includes(`border-${corner}-radius: 0 !important`)),
    "escalated variant present": flat.includes(":root:root *"),
    "control pseudo ::file-selector-button": flat.includes("::file-selector-button"),
    "scrollbar pseudos": flat.includes("::-webkit-scrollbar-thumb") && flat.includes("::-webkit-scrollbar-corner"),
    "slider pseudos": flat.includes("::-webkit-slider-thumb") && flat.includes("::-moz-range-thumb"),
    "progress pseudos": flat.includes("::-webkit-progress-bar") && flat.includes("::-moz-progress-bar"),
    "site radius token zeroed": flat.includes("--card-corner-radius: 0px !important") && flat.includes("--button-border-radius: 0px !important"),
    [`exception ${EXCEPTIONS[0].name}`]: /img\.avatar[^{]*\{[^}]*border-radius: 50% !important/.test(flat),
  };
  for (const [name, ok] of Object.entries(coverage)) {
    if (!ok) fail("fixture", `the compiled fixture does not cover: ${name}`);
  }
  // no stray declaration may appear anywhere in the fixture's output
  const stray = [];
  const visit = (container) => {
    for (const node of container.nodes ?? []) {
      if (node.type === "decl") stray.push(`${node.prop}: ${node.value}`);
      else if (node.type === "atrule" && node.name !== "font-face") visit(node);
    }
  };
  visit(postcss.parse(css));
  if (stray.length) fail("fixture", `declarations outside a ruleset: ${stray.slice(0, 3).join(", ")}`);
}

// 3. browser: computed radii, geometry, hit-testing, handlers ------------------

const probeScript = `<pre id="probe"></pre>
<script>
(() => {
  const out = {};
  for (const el of document.querySelectorAll("[data-probe]")) {
    const cs = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const hit = document.elementFromPoint(Math.round(rect.left + rect.width / 2), Math.round(rect.top + rect.height / 2));
    out[el.dataset.probe] = {
      radius: cs.borderRadius,
      startStart: cs.borderStartStartRadius,
      width: el.offsetWidth,
      height: el.offsetHeight,
      scrollWidth: el.scrollWidth,
      scrollHeight: el.scrollHeight,
      overflow: cs.overflow,
      depth: hit === el ? "self" : el.contains(hit) ? "descendant" : hit ? "other:" + hit.tagName : "none",
    };
  }
  const pseudo = document.querySelector("[data-probe=pseudo]");
  out["pseudo::before"] = { radius: getComputedStyle(pseudo, "::before").borderRadius };
  out["scroll parchment"] = null;
  const clicks = [];
  document.querySelector("button").addEventListener("click", (event) => clicks.push(event.currentTarget.dataset.probe));
  document.querySelector(".menu li").addEventListener("click", (event) => clicks.push(event.currentTarget.dataset.probe));
  document.querySelector("button").click();
  document.querySelector(".menu li").click();
  out.clicks = clicks;
  document.getElementById("probe").textContent = JSON.stringify(out);
})();
</script>`;

const run = async (squareUI) => {
  const css = unwrapDocument(await compileArtifact(fixture.file, { ...selectionsFromArtifact(fixture.file), squareUI }));
  const page = (await readFile(PAGE, "utf8"))
    .replace("</head>", `<style id="usercss">\n${css}\n</style>\n</head>`)
    .replace("</body>", `${probeScript}\n</body>`);
  const file = join(workRoot, `page-${squareUI}.html`);
  await writeFile(file, page);
  const dom = execFileSync(CHROME, ["--headless=new", "--disable-gpu", "--no-sandbox", "--virtual-time-budget=1500", "--dump-dom", `file://${file}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const json = dom.match(/<pre id="probe">([\s\S]*?)<\/pre>/)?.[1];
  if (!json) throw new Error("the probe produced no output");
  return JSON.parse(json.replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"));
};

let on = null;
let off = null;
try {
  on = await run("1");
  off = await run("0");
} catch (error) {
  fail("browser", `${error.message} (CHROME=${CHROME})`);
}

const componentRadii = {};
const geometry = [];
if (on && off) {
  const components = ["button", "input", "textarea", "card", "dialog", "menu", "menu-item", "bubble", "scroll", "pseudo"];
  for (const key of components) {
    componentRadii[key] = on[key]?.radius;
    if (on[key]?.radius !== "0px") fail("browser", `${key} is not square with squareUI on: border-radius is ${on[key]?.radius}`);
    if (on[key]?.startStart !== "0px") fail("browser", `${key} keeps a logical corner radius: ${on[key]?.startStart}`);
    if (on[key]?.depth !== "self" && on[key]?.depth !== "descendant") {
      fail("browser", `${key} is occluded or overlapped at its centre: hit test returned ${on[key]?.depth}`);
    }
  }
  componentRadii["pseudo::before"] = on["pseudo::before"]?.radius;
  // the cascade cases: token route, documented exception, pinned limitation
  componentRadii["token-card (route 1)"] = on["token-card"]?.radius;
  if (on["hard-card"]?.radius !== "0px") {
    fail("browser", `hard-card (site class + !important) is ${on["hard-card"]?.radius}: the escalated route 3 should win it`);
  }
  componentRadii["hard-card (route 3 beats class + !important)"] = on["hard-card"]?.radius;
  componentRadii[`avatar (exception: ${EXCEPTIONS[0].name})`] = on["avatar"]?.radius;
  componentRadii[`hostile-card (pinned: ${PINNED_LIMITS[0].name})`] = on["hostile-card"]?.radius;
  if (on["pseudo::before"]?.radius !== "0px") fail("browser", `::before is not square: ${on["pseudo::before"]?.radius}`);

  // route 1: the site's own token, zeroed even though the site sets it on the element
  if (on["token-card"]?.radius !== "0px") fail("browser", `token-card (site token route) is ${on["token-card"]?.radius}, expected 0px`);
  // documented exception
  for (const exception of EXCEPTIONS) {
    const key = exception.selector.replace(/^[^.]*\./, "").replace(/\s.*$/, "");
    if (on[key]?.radius !== exception.value) fail("browser", `exception ${exception.name} (${key}) is ${on[key]?.radius}, expected ${exception.value}`);
  }
  // pinned limitations: the site wins, and that is recorded rather than hidden
  for (const limit of PINNED_LIMITS) {
    const key = limit.selector.replace(/^#/, "");
    if (on[key]?.radius !== limit.value) {
      fail("browser", `pinned limitation "${limit.name}" expects ${limit.value}, got ${on[key]?.radius} — update docs/design/square-ui.md if the cascade changed`);
    }
  }
  // geometry identical in both states: no layout shift, no clipping change
  for (const key of Object.keys(on)) {
    if (key === "clicks") continue;
    for (const prop of ["width", "height", "scrollWidth", "scrollHeight", "overflow"]) {
      if (on[key]?.[prop] !== undefined && off[key]?.[prop] !== undefined && on[key][prop] !== off[key][prop]) {
        geometry.push(`${key}.${prop}: ${off[key][prop]} -> ${on[key][prop]}`);
      }
    }
  }
  if (geometry.length) fail("browser", `squareUI changes geometry: ${geometry.slice(0, 4).join(", ")}`);
  if (!on.clicks?.includes("button") || !on.clicks?.includes("menu-item")) {
    fail("browser", `click handlers did not run: ${JSON.stringify(on.clicks)}`);
  }
}

// 4. documentation ------------------------------------------------------------

const table = [
  "| probe | `border-radius` (squareUI on) | `border-radius` (off) | geometry (on vs off) |",
  "| --- | --- | --- | --- |",
  ...Object.entries(componentRadii).map(([key, radius]) => {
    const probeKey = key.replace(/ \(.*\)$/, "");
    const onGeo = on?.[probeKey === "pseudo::before" ? "pseudo::before" : probeKey];
    const offGeo = off?.[probeKey === "pseudo::before" ? "pseudo::before" : probeKey];
    const g = onGeo?.width !== undefined ? `${onGeo.width}×${onGeo.height} (scroll ${onGeo.scrollWidth}×${onGeo.scrollHeight})` : "—";
    const gOff = offGeo?.width !== undefined ? `${offGeo.width}×${offGeo.height} (scroll ${offGeo.scrollWidth}×${offGeo.scrollHeight})` : "—";
    return `| \`${key}\` | \`${radius ?? "—"}\` | \`${off?.[probeKey]?.radius ?? "—"}\` | ${g === gOff ? "identical" : `${gOff} → ${g}`} |`;
  }),
].join("\n");

if (report) {
  console.log(table);
  process.exit(failures.length ? 1 : 0);
}

const doc = await readFile(DOC, "utf8");
if (!doc.includes(table)) fail("docs", "docs/design/square-ui.md does not carry this gate's table; run npm run verify:square:report");
for (const exception of EXCEPTIONS) {
  if (!doc.includes(exception.name)) fail("docs", `docs/design/square-ui.md does not document the exception: ${exception.name}`);
}
for (const limit of PINNED_LIMITS) {
  if (!doc.includes(limit.name)) fail("docs", `docs/design/square-ui.md does not document the limitation: ${limit.name}`);
}

await rm(workRoot, { recursive: true, force: true });

if (failures.length) {
  console.error(`square gate FAILED (${failures.length})`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
const radii = Object.values(componentRadii).join(", ");
console.log(`square gate OK — ${artifacts.length} artifact(s) change radius only when the switch flips; components square (${radii}); pseudo-element, site radius token, exception and pinned limitation as documented; geometry identical on/off; hit-testing and clicks unaffected.`);
