// Typography gate: the engine sets a font family and nothing else, the stack
// resolves to Maple Mono NF CN when it is installed and falls back cleanly when it
// is not, and no functional surface (prose, editors, icon fonts, SVG, emoji,
// selects) is touched.
//
//   node tools/verify-typography.mjs            # run the checks
//   node tools/verify-typography.mjs --report   # print the table used by docs/design/typography.md
//
//   node tools/verify-typography.mjs --reference  # also require the reference host and exact measurements

import { readFile, mkdtemp, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { connect } from "./lib/cdp.mjs";
import { fontEnvironments, fontList, mapleFamilies as VERIFIED_FAMILIES } from "./lib/typography-fonts.mjs";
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

const FALLBACK_HINTS = ["ui-monospace", "SFMono-Regular", "Menlo", "Consolas", "Liberation Mono", "DejaVu Sans Mono", "Noto Sans Mono CJK SC"];
// Surfaces the engine must style, and surfaces it must leave alone.
const TEXT_SURFACES = ["code", "pre", "kbd", "samp", "textarea", "input-text", "input-search", "input-number", "ce-plain-inner"];
const UNTOUCHED = ["prose", "select", "ce-rich", "icon-font", "svg-icon", "emoji"];
// Inside a text surface: the family is inherited, the weight/style come from the site.
const INHERITED = ["bold", "italic-em"];
const TYPO_PROPS = ["fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "fontVariantCaps", "textTransform"];
const digest = (text) => createHash("sha256").update(text).digest("hex");

const failures = [];
const fail = (scope, message) => failures.push(`${scope}: ${message}`);
const report = process.argv.includes("--report");

const workRoot = await mkdtemp(join(tmpdir(), "catppuccin-type-"));
try {
  await verify();
} finally {
  await rm(workRoot, { recursive: true, force: true });
}

async function verify() {
  const [fixture] = await build({ siteRoot: join(ROOT, "docs", "design", "poc"), outDir: join(workRoot, "poc"), only: ["typography.test"] });
  const shipped = await build({ outDir: join(workRoot, "shipped") });
  if (!fixture) throw new Error("docs/design/poc/typography.test was not built");

  // 1. static: only font-family may differ between the switch states -------------

  const declarationsOf = (css) => {
    const map = new Map();
    postcss
      .parse(css)
      .walkDecls((decl) =>
        map.set(
          `${decl.prop}: ${decl.value.replace(/\s+/g, " ").trim()}${decl.important ? " !important" : ""}`,
          (map.get(`${decl.prop}: ${decl.value.replace(/\s+/g, " ").trim()}${decl.important ? " !important" : ""}`) ?? 0) + 1,
        ),
      );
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
  const moduleSource = (await readFile(MODULE, "utf8")).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  if (/url\(/.test(moduleSource) || /@font-face/.test(moduleSource)) {
    fail("src/lib/typography.less", "the module loads a font at runtime (@font-face/url); the font must be installed locally");
  }
  const fixtureCss = await compileArtifact(fixture.file, selectionsFromArtifact(fixture.file));
  const stack = (fixtureCss.match(/font-family:\s*([^;]+);/)?.[1] ?? "")
    .replace(/\s*!important\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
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

  // 3. Render the compiled fixture with both switch states in each font environment.
  const samples = { latin: "Hamburgefonstiv 0123456789", vietnamese: "Tiếng Việt Đặng", cjk: "漢字テキスト", hangul: "한국어", emoji: "😀" };
  const probe = async (samples, props) => {
    for (const [name, text] of Object.entries(samples)) {
      const el = document.createElement("code");
      el.className = "code-surface";
      el.id = name;
      el.dataset.probe = `sample-${name}`;
      el.textContent = text;
      document.body.append(el);
    }
    for (const key of ["cjk-wrap", "long-word"]) {
      const box = document.createElement("code");
      box.className = "code-surface box";
      box.dataset.probe = `code-${key}`;
      box.style.cssText = "display:block;overflow-wrap:anywhere";
      box.textContent = document.querySelector(`[data-probe="${key}"]`).textContent;
      document.body.append(box);
    }
    await document.fonts.ready;
    const ctx = document.createElement("canvas").getContext("2d");
    const measure = (font, text) => {
      ctx.font = font;
      return Number(ctx.measureText(text).width.toFixed(3));
    };
    const out = { metrics: {}, elements: {} };
    const maple = '"Maple Mono NF CN", monospace';
    const plain = "monospace";
    for (const [name, text] of Object.entries(samples)) {
      out.metrics[name] = { maple: measure("16px " + maple, text), plain: measure("16px " + plain, text) };
    }
    for (const el of document.querySelectorAll("[data-probe]")) {
      const cs = getComputedStyle(el);
      out.elements[el.dataset.probe] = {
        family: cs.fontFamily,
        ...Object.fromEntries(props.map((key) => [key, cs[key]])),
        weight: cs.fontWeight,
        style: cs.fontStyle,
        clientWidth: el.clientWidth,
        clientHeight: el.clientHeight,
        scrollWidth: el.scrollWidth,
        scrollHeight: el.scrollHeight,
        rectWidth: Math.round(el.getBoundingClientRect().width),
        rectHeight: Math.round(el.getBoundingClientRect().height),
      };
    }
    const range = document.createRange();
    for (const key of ["cjk-wrap", "long-word", "code-cjk-wrap", "code-long-word"]) {
      range.selectNodeContents(document.querySelector(`[data-probe="${key}"]`));
      out.elements[key].lines = new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size;
    }
    return out;
  };

  const html = await readFile(PAGE, "utf8");
  const pages = { native: html };
  for (const [state, typography] of [["on", "1"], ["off", "0"]]) {
    const css = unwrapDocument(await compileArtifact(fixture.file, { ...selectionsFromArtifact(fixture.file), typography }));
    pages[state] = html.replace("</head>", `<style>${css}</style></head>`);
  }
  const { installed, missing } = await fontEnvironments(workRoot);
  const browserVersion = execFileSync(CHROME, ["--version"], { encoding: "utf8" }).trim();
  const os = (await readFile("/etc/os-release", "utf8")).match(/^PRETTY_NAME="?([^"\n]+)/m)[1];
  const inventory = digest(installed.join("\n") + "\n");
  const host = `${os} | ${browserVersion} | ${inventory}`;
  console.log(`Typography environment: ${host}`);

  function checkFaces(fonts, key, scenario, state, covers) {
    const label = `${scenario}/${state}/${key}`;
    const enabled = state === "on";
    const primary = scenario === "installed" && enabled && !["hangul", "emoji"].includes(key);
    const style = key === "bold" ? "Bold" : key === "italic-em" ? "Italic" : "Regular";
    if (!fonts.length) fail(label, "no rendered glyphs");
    for (const { familyName, postScriptName, glyphCount, isCustomFont } of fonts) {
      if (isCustomFont || !glyphCount || !postScriptName) fail(label, "expected local glyphs");
      if (primary) {
        if (familyName !== VERIFIED_FAMILIES[0] || postScriptName !== `MapleMono-NF-CN-${style}`)
          fail(label, `expected Maple Mono NF CN ${style}, rendered ${postScriptName}`);
      } else if ((enabled || scenario === "missing") && familyName.startsWith("Maple Mono")) fail(label, `unexpected Maple face ${postScriptName}`);
      if (!samples[key]) continue;
      // Site fonts can shape accents from combining marks. Keep ON strict.
      const text = samples[key];
      const face = `${familyName}|${postScriptName}|`;
      if (!covers(face, text) && (enabled || !covers(face, text.normalize("NFD")))) fail(label, `${postScriptName} lacks sample coverage`);
      if (enabled && scenario === "missing" && ["latin", "vietnamese", "cjk"].includes(key) && !FALLBACK_HINTS.includes(familyName))
        fail(label, `unexpected fallback ${familyName}`);
    }
  }

  // Chromium can pick Maple for a native generic family. Compare the same
  // profile's site-only page before deciding whether the switch leaked a rule.
  function checkDisabled({ native, off }, scenario) {
    for (const [key, element] of Object.entries(native.elements)) {
      for (const prop of ["family", ...TYPO_PROPS]) {
        const actual = off.elements[key]?.[prop];
        if (actual !== element[prop]) fail(`${scenario}/off/${key}`, `${prop} differs from native: ${element[prop]} -> ${actual}`);
      }
    }
    for (const [key, faces] of Object.entries(native.faces)) {
      if (faces !== off.faces[key]) fail(`${scenario}/off/${key}`, `rendered faces differ from native: ${faces} -> ${off.faces[key]}`);
    }
  }

  const run = async (scenario, env) => {
    // Fontconfig inventory is constant across the three pages of this profile.
    const coverage = new Map();
    function covers(face, text) {
      if (!coverage.has(text)) {
        const charset = [...new Set(text)].map((c) => c.codePointAt(0).toString(16)).join(" ");
        coverage.set(text, fontList(env, `:charset=${charset}`));
      }
      return coverage.get(text).some((line) => line.startsWith(face));
    }
    const match = execFileSync("fc-match", [VERIFIED_FAMILIES[0]], { env, encoding: "utf8" }).trim();
    console.log(`${scenario} fc-match: ${match}`);
    const chrome = await connect({ env, hideScrollbars: false, args: [`--user-data-dir=${join(workRoot, scenario)}`] });
    const results = {};
    try {
      for (const [state, content] of Object.entries(pages)) {
        const page = await chrome.newPage();
        const { frameTree } = await page.call("Page.getFrameTree");
        await page.call("Page.setDocumentContent", { frameId: frameTree.frame.id, html: content });
        const result = await page.evaluateFn(probe, samples, TYPO_PROPS);
        await page.call("DOM.enable");
        await page.call("CSS.enable");
        const { root } = await page.call("DOM.getDocument");
        result.faces = {};
        for (const key of [...Object.keys(samples), "code", ...INHERITED]) {
          const selector = samples[key] ? `#${key}` : `[data-probe="${key}"]`;
          const { nodeId } = await page.call("DOM.querySelector", { nodeId: root.nodeId, selector });
          const { fonts } = await page.call("CSS.getPlatformFontsForNode", { nodeId });
          checkFaces(fonts, key, scenario, state, covers);
          result.faces[key] = fonts.map((font) => `${font.postScriptName}(${font.glyphCount})`).sort().join(",");
        }
        const evidence = Object.entries(result.faces).map(([key, faces]) => `${key}=${faces}`);
        console.log(`${scenario}/${state}: ${evidence.join(" ")}`);
        results[state] = result;
        await page.close();
      }
    } finally {
      await chrome.close();
    }
    checkDisabled(results, scenario);
    return results;
  };

  const { on, off } = await run("installed", process.env);
  const { on: withoutFont, off: withoutOff } = await run("missing", missing);
  const rows = [];
  for (const name of ["hangul", "emoji"]) {
    const metrics = on.metrics[name];
    rows.push({ probe: `${name} (script)`, detail: `stack ${metrics.maple}px vs monospace ${metrics.plain}px — OS fallback expected` });
  }

  function checkLayout(on, off, scenario) {
    for (const [name, metrics] of Object.entries(on.metrics)) {
      if (!(metrics.maple > 0 && metrics.plain > 0)) fail(scenario, `${name} renders at zero width`);
    }
    // surfaces the engine must style
    for (const key of TEXT_SURFACES) {
      const element = on.elements[key];
      if (!element) {
        fail(scenario, `probe ${key} is missing from the page`);
        continue;
      }
      if (!element.family.includes("Maple Mono NF CN")) fail(scenario, `${key} does not use the shared stack: ${element.family}`);
      if (off.elements[key]?.family === element.family) fail(scenario, `${key} uses the same family with the switch off`);
      if (!element.rectWidth || !element.rectHeight) fail(scenario, `${key} has no visible box`);
      // readability: nothing is clipped (a `pre` scrolls horizontally by design and
      // is measured separately below)
      if (key !== "pre" && element.scrollWidth > element.clientWidth + 1) {
        fail(scenario, `${key} overflows horizontally: ${element.scrollWidth} > ${element.clientWidth}`);
      }
      if (element.scrollHeight > element.clientHeight + 1 && key !== "textarea") {
        fail(scenario, `${key} is clipped vertically: ${element.scrollHeight} > ${element.clientHeight}`);
      }
    }

    // inherited inside a text surface: family from the engine, weight/style from the site
    for (const key of INHERITED) {
      const element = on.elements[key];
      if (!element) {
        fail(scenario, `probe ${key} is missing from the page`);
        continue;
      }
      if (!element.family.includes("Maple Mono NF CN")) fail(scenario, `${key} does not inherit the shared stack: ${element.family}`);
      if (element.weight !== off.elements[key]?.weight || element.style !== off.elements[key]?.style) {
        fail(
          scenario,
          `${key} changes weight/style with the switch: ${off.elements[key]?.weight}/${off.elements[key]?.style} -> ${element.weight}/${element.style}`,
        );
      }
    }
    if (on.elements.bold?.weight !== "700") fail(scenario, `bold inside a code surface is ${on.elements.bold?.weight}, expected 700`);
    if (on.elements["italic-em"]?.style !== "italic") fail(scenario, `italic inside a code surface is ${on.elements["italic-em"]?.style}, expected italic`);

    // surfaces the engine must leave alone
    for (const key of UNTOUCHED) {
      const element = on.elements[key];
      if (!element) {
        fail(scenario, `probe ${key} is missing from the page`);
        continue;
      }
      if (element.family !== off.elements[key]?.family) {
        fail(scenario, `${key} is a functional surface but its family changed: ${off.elements[key]?.family} -> ${element.family}`);
      }
      if (element.family.includes("Maple Mono NF CN")) fail(scenario, `${key} is not a text surface but got the shared stack`);
    }

    // semantics preserved: weight, style, size, line-height, letter-spacing
    for (const [key, element] of Object.entries(on.elements)) {
      for (const prop of TYPO_PROPS) {
        if (element[prop] !== off.elements[key]?.[prop]) {
          fail(scenario, `${key} changes ${prop} with the switch: ${off.elements[key]?.[prop]} -> ${element[prop]}`);
        }
      }
    }

    // wrapping and overflow behaviour
    const pre = on.elements.pre;
    if (pre.scrollWidth <= pre.clientWidth) fail(scenario, "the long code line no longer scrolls (the narrow pre should overflow horizontally)");
    if (pre.scrollHeight > pre.clientHeight + 1) fail(scenario, `the code block is clipped vertically: ${pre.scrollHeight} > ${pre.clientHeight}`);
    for (const key of ["cjk-wrap", "long-word", "code-cjk-wrap", "code-long-word"]) {
      const box = on.elements[key];
      if (box.lines < 2) fail(scenario, `${key} does not wrap`);
      if (box.scrollWidth > box.clientWidth + 1 || box.scrollHeight > box.clientHeight + 1) fail(scenario, `${key} clips or overflows`);
    }
  }
  checkLayout(on, off, "installed");
  checkLayout(withoutFont, withoutOff, "missing");
  if (withoutFont.elements.code.weight !== on.elements.code.weight) fail("fallback", "weight changes without the font installed");
  if (withoutFont.metrics.latin.maple !== withoutFont.metrics.latin.plain) fail("fallback", "missing Maple changes the bare monospace width");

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
    rows.push({
      probe: key,
      detail: `${UNTOUCHED.includes(key) ? "untouched" : "inherits the stack"} · ${element.family.split(",")[0]} · weight ${element.weight} · style ${element.style} · ${element.rectWidth}×${element.rectHeight}`,
    });
  }
  rows.push({
    probe: "fallback branch (family not installed)",
    detail: `exercised: latin ${withoutFont.metrics.latin.maple}px = monospace ${withoutFont.metrics.latin.plain}px · cjk ${withoutFont.metrics.cjk.maple}/${withoutFont.metrics.cjk.plain} · code box ${withoutFont.elements.code.rectWidth}×${withoutFont.elements.code.rectHeight} · weight ${withoutFont.elements.code.weight} · no overflow`,
  });
  rows.push({
    probe: "resolution",
    detail: `available: the shared stack vs \`monospace\` — latin ${on.metrics.latin.maple}px/${on.metrics.latin.plain}px, vietnamese ${on.metrics.vietnamese.maple}/${on.metrics.vietnamese.plain}, cjk ${on.metrics.cjk.maple}/${on.metrics.cjk.plain}, hangul ${on.metrics.hangul.maple}/${on.metrics.hangul.plain}, emoji ${on.metrics.emoji.maple}/${on.metrics.emoji.plain}`,
  });

  const table = ["| probe | measured (switch on; off where it matters) |", "| --- | --- |", ...rows.map((row) => `| \`${row.probe}\` | ${row.detail} |`)].join(
    "\n",
  );

  if (report) console.log(table);

  // Preserve the reviewed evidence regardless of the runner's font metrics.
  const doc = await readFile(DOC, "utf8");
  const reference = doc.match(/^## 7\. Measurements\n[\s\S]*?^(\| probe \|[^\n]*\n(?:\|[^\n]+\n)+)/m)?.[1] ?? "";
  const lines = reference.trimEnd().split("\n");
  if (lines.length !== rows.length + 2 || rows.some(({ probe }, i) => !lines[i + 2]?.startsWith(`| \`${probe}\` | `)))
    fail("docs", "missing or misordered measurement rows");
  if (digest(reference) !== "80a66567d5343ae02b0e6a27c3097d3956fc93d98b08e78fc37e0f0b8f3853cb") fail("docs", "reviewed reference measurements changed");
  const referenceHost =
    "Debian GNU/Linux 13 (trixie) | Chromium 154.0.8037.57 built on Debian GNU/Linux 13 (trixie) | 31638a1b32057886cb1570e10504e5440174b2bb8076385c53a276ea7b15c8fa";
  if (!doc.includes(referenceHost)) fail("docs", "missing reference OS, browser or font inventory");
  if (process.argv.includes("--reference")) {
    if (host !== referenceHost) fail("reference", "OS, Chromium or font inventory differs from the reference environment");
    else if (reference !== `${table}\n`) fail("reference", "live measurements differ from the reviewed table");
  }

  if (failures.length) {
    console.error(`typography gate FAILED (${failures.length})`);
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `typography gate OK — switch changes font-family only (${shipped.length + 1} artifacts); stack order and fallbacks verified; ${TEXT_SURFACES.length} text surfaces use it, ${UNTOUCHED.length} functional surfaces untouched, weight/style/size/line-height/letter-spacing unchanged; wrapping and overflow as documented.`,
  );
}
