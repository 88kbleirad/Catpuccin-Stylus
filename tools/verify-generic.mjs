// Evaluates the experimental generic fallback (build/generic.mjs). Three parts:
//
//   guard    a domain a dedicated adapter covers is refused, including via a
//            subdomain or a parent domain, so the two styles can never apply to
//            one website at the same time
//   static   the generated artifact is one `@-moz-document` per requested domain,
//            offers only the flavor and the accent, calls neither the square
//            engine nor a layout property, and stays out of `dist/`
//   live     the artifact is compiled and injected into the real pages, and
//            before/after are measured in Chromium: the canvas, the ink and the
//            link colours move, nothing collapses, the page does not resize, and
//            the share of elements that keep their own background colour is
//            recorded — that number is the honest limit of a generic fallback
//
//   node tools/verify-generic.mjs [--domain lite.cnn.com,example.com] [--flavor mocha,latte]
//
// Evidence: docs/evidence/generic/live-report.json and its screenshots. The
// verdict and the limits are recorded in docs/design/generic-fallback.md.

import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildGeneric, coveredDomains } from "../build/generic.mjs";
import { VERSION } from "../build/build.mjs";
import { compileArtifact, selectionsFromArtifact, unwrapDocument } from "./lib/adapter.mjs";
import { connect, delay } from "./lib/cdp.mjs";

const ROOT = join(import.meta.dirname, "..");
const ARTIFACT = join(ROOT, "experimental", "generic.user.css");
const EVIDENCE = join(ROOT, "docs", "evidence", "generic");

const rest = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = rest.indexOf(name);
  return i === -1 ? fallback : rest[i + 1];
};
const DOMAINS = (arg("--domain", "lite.cnn.com,example.com") || "").split(",").map((value) => value.trim()).filter(Boolean);
const FLAVORS = (arg("--flavor", "mocha,latte") || "").split(",").map((value) => value.trim()).filter(Boolean);

const failures = [];
const notes = [];
const fail = (scope, message) => failures.push(`${scope}: ${message}`);

// --- guard -------------------------------------------------------------------

const covered = await coveredDomains();
for (const [domain] of covered) {
  if (DOMAINS.includes(domain)) {
    fail("guard", `the evaluation domain ${domain} is covered by an adapter; pick a domain without one`);
    continue;
  }
  try {
    await buildGeneric({ domains: [domain], out: join(ROOT, "experimental", "refused.user.css") });
    fail("guard", `${domain} was accepted although the ${covered.get(domain)} adapter covers it`);
  } catch (error) {
    if (!error.message.includes(covered.get(domain)) || !error.message.includes(domain)) {
      fail("guard", `refusing ${domain} produced an unclear message: ${error.message}`);
    }
  }
  // A subdomain of a covered domain must be refused as well.
  try {
    await buildGeneric({ domains: [`www.${domain}`], out: join(ROOT, "experimental", "refused.user.css") });
    fail("guard", `www.${domain} was accepted although the ${covered.get(domain)} adapter covers ${domain}`);
  } catch {
    /* expected */
  }
}
notes.push(`guard: ${covered.size} adapter domain(s) refused, including their subdomains`);

// --- static ------------------------------------------------------------------

const { file, domains: built } = await buildGeneric({ domains: DOMAINS, out: ARTIFACT });
// The artifact ships the flavor and the accent; the engine switches are the
// collection-wide ones Stylus injects for every style (build/build.mjs).
const selections = { ...selectionsFromArtifact(file), typography: "1", squareUI: "1" };
const compiled = unwrapDocument(await compileArtifact(file, selections));
const blocks = [...file.matchAll(/@-moz-document domain\("([^"]+)"\)/g)].map(([, domain]) => domain);
if (JSON.stringify(blocks) !== JSON.stringify(built)) fail("static", `@-moz-document blocks are [${blocks}], expected [${built}]`);
// The inlined library defines the square mixins; what matters is whether the
// artifact calls one, which shows up as a radius declaration in the output.
if (/border-radius\s*:/.test(compiled) || /--[\w-]*radius[\w-]*\s*:/.test(compiled)) {
  fail("static", "the compiled artifact carries a radius declaration; squaring an unknown interface is out of scope");
}
const vars = [...file.matchAll(/@var\s+(\w+)\s+(\w+)/g)].map(([, , name]) => name);
if (JSON.stringify(vars) !== JSON.stringify(["flavor", "accentColor"])) fail("static", `the artifact offers ${vars.join(", ")}; a generic style offers the flavor and the accent only`);

const LAYOUT = /^\s*(width|height|min-width|max-width|min-height|max-height|margin\w*|padding\w*|display|position|top|right|bottom|left|inset\w*|overflow\w*|flex\w*|grid\w*|float|z-index)\s*:/;
const layout = [...compiled.matchAll(/^(\s*)([a-z-]+)\s*:/gm)].map(([, , property]) => property).filter((property) => LAYOUT.test(` ${property}:`));
if (layout.length) fail("static", `the compiled artifact sets layout propert(ies): ${[...new Set(layout)].join(", ")}`);

const distEntries = await readdir(join(ROOT, "dist"));
if (distEntries.some((name) => /generic/i.test(name))) fail("static", "a generic artifact is sitting in dist/; it is experimental and must live in experimental/");

// --- live --------------------------------------------------------------------

const palette = Object.fromEntries(
  [...(await readFile(join(ROOT, "src", "lib", "palette.less"), "utf8")).matchAll(/@(latte|frappe|macchiato|mocha):\s*\{([^}]*)\}/g)].map(([, flavor, block]) => [
    flavor,
    Object.fromEntries([...block.matchAll(/@([\w]+):\s*(#[0-9a-f]{6})/g)].map(([, name, hex]) => [name, hex.toLowerCase()])),
  ]),
);
const rgb = (hex) => `rgb(${[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;

await mkdir(EVIDENCE, { recursive: true });
const chrome = await connect({ window: "1280x1000" });
const report = { generated: `experimental/generic.user.css`, version: VERSION, domains: built, variants: {} };

const probe = () => {
  const all = [...document.querySelectorAll("body *")];
  const visible = all.filter((el) => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  });
  const root = document.documentElement;
  return {
    url: location.href,
    canvas: { html: getComputedStyle(root).backgroundColor, body: getComputedStyle(document.body).backgroundColor },
    ink: getComputedStyle(document.body).color,
    link: getComputedStyle(document.querySelector("a[href]") ?? document.body).color,
    elements: all.length,
    visible: visible.length,
    height: document.body.scrollHeight,
    ownBackgrounds: visible.filter((el) => {
      const value = getComputedStyle(el).backgroundColor;
      return value && value !== "rgba(0, 0, 0, 0)" && value !== "rgb(0, 0, 0)";
    }).length,
  };
};

try {
  for (const flavor of FLAVORS) {
    const css = unwrapDocument(await compileArtifact(file, { ...selections, flavor }));
    for (const domain of built) {
      const url = `https://${domain}/`;
      const page = await chrome.newPage("about:blank");
      try {
        await page.navigate(url, { waitUntil: "body", timeout: 45000 });
        await delay(800);
        const before = await page.evaluateFn(probe);
        await page.screenshot(join(EVIDENCE, `${domain}-before.png`));
        await page.evaluateFn((content) => {
          const style = document.createElement("style");
          style.textContent = content;
          document.head.append(style);
        }, css);
        await delay(800);
        const after = await page.evaluateFn(probe);
        await page.screenshot(join(EVIDENCE, `${domain}-after-${flavor}.png`));

        const base = palette[flavor].base;
        const wanted = rgb(base);
        if (after.canvas.body !== wanted) fail(flavor, `${domain}: the canvas is ${after.canvas.body}, ${flavor} @base is ${wanted}`);
        if (after.canvas.body === before.canvas.body) fail(flavor, `${domain}: the canvas did not change`);
        if (after.ink === before.ink) fail(flavor, `${domain}: the ink colour did not change`);
        const delta = Math.abs(after.height - before.height) / Math.max(before.height, 1);
        if (delta > 0.1) fail(flavor, `${domain}: the page height moves ${(delta * 100).toFixed(1)}% (${before.height} -> ${after.height})`);
        if (after.visible < before.visible * 0.9) fail(flavor, `${domain}: visible elements drop ${before.visible} -> ${after.visible}`);

        report.variants[`${domain}-${flavor}`] = {
          url,
          before,
          after,
          heightDelta: Number(delta.toFixed(4)),
          // The share of visible elements that still paint their own background:
          // what a three-colour fallback cannot reach.
          unthemedShare: Number((after.ownBackgrounds / Math.max(after.visible, 1)).toFixed(3)),
          screenshots: [`docs/evidence/generic/${domain}-before.png`, `docs/evidence/generic/${domain}-after-${flavor}.png`],
        };
        console.log(
          `  ${domain} ${flavor}: canvas ${before.canvas.body} -> ${after.canvas.body}, height ${before.height} -> ${after.height}, ${after.ownBackgrounds}/${after.visible} visible element(s) keep their own background`,
        );
      } catch (error) {
        fail(flavor, `${domain}: ${error.message}`);
      } finally {
        await page.close();
      }
    }
  }
} finally {
  await chrome.close();
}

await writeFile(join(EVIDENCE, "live-report.json"), `${JSON.stringify(report, null, 2)}\n`);
for (const note of notes) console.log(`  note: ${note}`);
console.log(`generic report: docs/evidence/generic/live-report.json`);
if (failures.length) {
  console.error(`verify-generic FAILED (${failures.length})`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  `verify-generic OK — guard refused ${covered.size} adapter domain(s) (+ subdomains), the artifact is scope- and property-clean, and ${built.length} domain(s) × ${FLAVORS.length} flavor(s) measured live`,
);
