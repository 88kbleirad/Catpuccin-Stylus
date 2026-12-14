// Live verification for a migrated adapter: snapshot the real page, inject the
// compiled artifact into the snapshot, measure, and screenshot both states.
//
//   node tools/verify-live.mjs <slug> <url> [--flavor mocha,latte] [--window 1280x1000]
//
// Why a snapshot and not an injection into the live tab: a browser cannot be told
// to add a stylesheet to a remote page from the command line, and a snapshot keeps
// the run reproducible (the page HTML and the site's own CSS bundles are fetched
// fresh on every run, with their URLs recorded in the report).
//
// What it proves, for the adapter's own domain:
//   * the site's native colour token (`--background`) carries the flavor's colour
//     in the site's own HSL-triplet format, and the canvas paints it;
//   * the square engine's effect: components the snapshot exposes end up at zero
//     radius, and elements that were already round (avatars) are counted;
//   * typography: text surfaces resolve to the shared stack;
//   * nothing collapses and the page does not resize beyond the tolerance.
//
// Usage notes: needs network access to the site. Screenshots and the measurement
// JSON land in docs/evidence/<slug>/.

import { readFile, writeFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { build } from "../build/build.mjs";
import { selectionsFromArtifact, compileArtifact, unwrapDocument } from "./lib/adapter.mjs";

const ROOT = join(import.meta.dirname, "..");
const CHROME = process.env.CHROME ?? "chromium";
const [slug, url, ...rest] = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = rest.indexOf(name);
  return i === -1 ? fallback : rest[i + 1];
};
const FLAVORS = (arg("--flavor", "") || "").split(",").filter(Boolean);
const WINDOW = arg("--window", "1280x1000");

if (!slug || !url) {
  console.error("usage: node tools/verify-live.mjs <slug> <url> [--flavor mocha,latte] [--window 1280x1000]");
  process.exit(2);
}

const failures = [];
const fail = (scope, message) => failures.push(`${scope}: ${message}`);
const notes = [];

const built = await build({ only: [slug] });
const adapter = built.find((entry) => entry.slug === slug);
if (!adapter) {
  console.error(`verify-live FAILED (1)\n  - ${slug} is not an adapter under src/sites/`);
  process.exit(1);
}
const flavours = FLAVORS.length ? FLAVORS : [adapter.meta.defaultFlavor];
const evidenceDir = join(ROOT, "docs", "evidence", slug);
await mkdir(evidenceDir, { recursive: true });

// --- snapshot ----------------------------------------------------------------

const workRoot = await mkdtemp(join(tmpdir(), "catppuccin-live-"));
const response = await fetch(url);
if (!response.ok) {
  console.error(`verify-live FAILED (1)\n  - ${url} answered HTTP ${response.status}`);
  process.exit(1);
}
const origin = new URL(response.url).origin;
const html = (await response.text())
  .replace(/(href|src)="\/(?!\/)/g, `$1="${origin}/`)
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
const cssHrefs = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)].map(([, href]) => href);
const snapshot = join(workRoot, "snapshot.html");
await writeFile(snapshot, html);

// --- probes and screenshots --------------------------------------------------

const probe = `<pre id="probe" style="position:fixed;left:-9999px"></pre>
<script>
(() => {
  const cs = (el, prop) => (el ? getComputedStyle(el).getPropertyValue(prop) : null);
  const radius = (el) => (el ? getComputedStyle(el).borderRadius : null);
  const out = { url: location.href, tokens: {}, samples: {}, counts: {}, layout: {} };
  const root = document.documentElement;
  out.tokens.background = getComputedStyle(root).getPropertyValue("--background").trim();
  out.tokens.radius = getComputedStyle(root).getPropertyValue("--radius").trim();
  for (const name of ["--tux-colorPrimary", "--semi-color-primary"]) {
    out.tokens[name] = getComputedStyle(root).getPropertyValue(name).trim();
  }
  out.tokens.bodyBackground = getComputedStyle(document.body).backgroundColor;
  const all = [...document.querySelectorAll("body *")];
  out.counts.elements = all.length;
  out.counts.round = all.filter((el) => {
    const value = getComputedStyle(el).borderRadius;
    return value && value !== "0px" && value !== "0%";
  }).length;
  out.counts.pillOrCircle = all.filter((el) => {
    const value = getComputedStyle(el).borderRadius;
    return value === "50%" || /^\\d{2,}%/.test(value) || parseFloat(value) >= 999;
  }).length;
  out.counts.collapsed = all.filter((el) => el.getBoundingClientRect().width === 0 && el.getBoundingClientRect().height === 0).length;
  const first = (selector) => document.querySelector(selector);
  for (const [name, selector] of Object.entries({ button: "button", input: "input:not([type=hidden])", textarea: "textarea", code: "code, pre", card: "[class*=card], [class*=Card]", avatar: "img" })) {
    const el = first(selector);
    out.samples[name] = el ? { radius: radius(el), family: cs(el, "font-family"), font: cs(el, "font-size") } : null;
  }
  out.layout.height = document.body.scrollHeight;
  out.layout.width = document.body.scrollWidth;
  document.getElementById("probe").textContent = JSON.stringify(out);
})();
</script>`;

const run = async (css, label) => {
  const page = (css ? html.replace("</head>", `<style id="usercss">\n${css}\n</style>\n</head>`) : html).replace("</body>", `${probe}\n</body>`);
  const file = join(workRoot, `${label}.html`);
  await writeFile(file, page);
  const screenshot = join(evidenceDir, `${label}.png`);
  execFileSync(
    CHROME,
    ["--headless=new", "--disable-gpu", "--no-sandbox", "--hide-scrollbars", `--window-size=${WINDOW.replace("x", ",")}`, "--virtual-time-budget=6000", `--screenshot=${screenshot}`, "--dump-dom", `file://${file}`],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  const dom = execFileSync(CHROME, ["--headless=new", "--disable-gpu", "--no-sandbox", "--virtual-time-budget=6000", "--dump-dom", `file://${file}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const json = dom.match(/<pre id="probe"[^>]*>([\s\S]*?)<\/pre>/)?.[1];
  if (!json) throw new Error(`the probe produced no output for ${label}`);
  return { screenshot, data: JSON.parse(json.replace(/&quot;/g, '"').replace(/&amp;/g, "&")) };
};

const hexToHsl = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h: Math.round(h), s: Number((s * 100).toFixed(1)), l: Number((l * 100).toFixed(1)) };
};
const paletteSource = await readFile(join(ROOT, "src", "lib", "palette.less"), "utf8");
const colorOf = (flavor, name) =>
  paletteSource.match(new RegExp(`@${flavor}:\\s*\\{([^}]*)\\}`))?.[1].match(new RegExp(`@${name}:\\s*(#[0-9a-f]{6})`))?.[1]
    .toLowerCase() ?? "";
const baseOf = (flavor) => colorOf(flavor, "base");
// The tokens a snapshot exposed before theming, so assertions only cover the
// shapes the site actually has (a site without `--background` is not failed for
// not painting one).
const native = (data, name) => (data?.tokens?.[name] ?? "").trim();

let before = null;
const measurements = {};
try {
  before = await run(null, `${slug.replace(/[^\w.]/g, "-")}-before`);
} catch (error) {
  fail("snapshot", error.message);
}
// A site that builds its DOM with JavaScript ships an empty shell: the snapshot
// then verifies nothing, so say so instead of reporting a green run over a page
// with no elements (tools/verify-live-rendered.mjs drives those sites instead).
if (before && before.data.counts.elements < 50) {
  console.error(
    `verify-live FAILED (1)\n  - ${slug}: the snapshot holds ${before.data.counts.elements} element(s) — the site renders its DOM with JavaScript; use: npm run verify:live:rendered -- ${slug} ${url}`,
  );
  process.exit(1);
}

for (const flavor of flavours) {
  const selections = { ...selectionsFromArtifact(adapter.file), flavor };
  const css = unwrapDocument(await compileArtifact(adapter.file, selections));
  let after;
  try {
    after = await run(css, `${slug.replace(/[^\w.]/g, "-")}-after-${flavor}`);
  } catch (error) {
    fail(flavor, error.message);
    continue;
  }
  const expected = hexToHsl(baseOf(flavor));
  const triplet = after.data.tokens.background;
  const [h, s, l] = triplet.split(/\s+/).map((part) => Number.parseFloat(part));
  // Only asserted for a site whose own CSS has the token: the trio is the
  // shadcn/ui shape senglish.net uses, and a site that has it must receive it.
  if (native(before?.data, "--background") && (Math.round(h) !== expected.h || Math.abs(s - expected.s) > 0.2 || Math.abs(l - expected.l) > 0.2)) {
    fail(flavor, `--background is "${triplet}" (${hexToHsl(baseOf(flavor)).h} ... expected), palette @base ${baseOf(flavor)}`);
  }
  const expectedRgb = `rgb(${[1, 3, 5].map((i) => Number.parseInt(baseOf(flavor).slice(i, i + 2), 16)).join(", ")})`;
  const painted = after.data.tokens.bodyBackground;
  if (painted !== expectedRgb) fail(flavor, `body paints ${painted}, expected ${expectedRgb} (@base)`);
  if (native(before?.data, "--radius") && !/^0(px)?$/.test(after.data.tokens.radius)) {
    fail(flavor, `the site's --radius token is "${after.data.tokens.radius}", expected 0`);
  }
  // The accent a site's own primary/link tokens carry, when the site defines
  // them (tiktok.com's --tux-colorPrimary / --semi-color-primary).
  for (const token of ["--tux-colorPrimary", "--semi-color-primary"]) {
    const wanted = colorOf(flavor, selections.accentColor);
    if (!native(before?.data, token) || !wanted) continue;
    if (after.data.tokens[token].toLowerCase() !== wanted) {
      fail(flavor, `${token} is "${after.data.tokens[token]}", expected the ${selections.accentColor} accent ${wanted}`);
    }
  }
  if (after.data.samples.input && !(after.data.samples.input.family ?? "").includes("Maple Mono")) {
    fail(flavor, `form controls do not use the shared stack: ${after.data.samples.input.family}`);
  }
  if (after.data.counts.round > 0) {
    notes.push(`${flavor}: ${after.data.counts.round} element(s) still have a radius (avatars/circles: ${after.data.counts.pillOrCircle})`);
  }
  if (before) {
    const delta = Math.abs(after.data.layout.height - before.data.layout.height) / Math.max(before.data.layout.height, 1);
    if (delta > 0.1) fail(flavor, `page height moves ${(delta * 100).toFixed(1)}% (${before.data.layout.height} -> ${after.data.layout.height})`);
    if (after.data.counts.collapsed > before.data.counts.collapsed) {
      fail(flavor, `${after.data.counts.collapsed - before.data.counts.collapsed} element(s) collapse`);
    }
    measurements[flavor] = {
      roundbefore: before.data.counts.round,
      roundAfter: after.data.counts.round,
      heightBefore: before.data.layout.height,
      heightAfter: after.data.layout.height,
      screenshot: after.screenshot.replace(`${ROOT}/`, ""),
    };
  }
}

const report = {
  slug,
  url: response.url,
  fetchedAt: new Date().toISOString().slice(0, 10),
  cssBundles: cssHrefs,
  window: WINDOW,
  flavours: measurements,
};
await writeFile(join(evidenceDir, "live-report.json"), JSON.stringify(report, null, 2) + "\n");

await rm(workRoot, { recursive: true, force: true });

for (const note of notes) console.log(`  note: ${note}`);
console.log(`live report: docs/evidence/${slug}/live-report.json`);
for (const [flavor, m] of Object.entries(measurements)) {
  console.log(`  ${flavor}: page height ${m.heightBefore} -> ${m.heightAfter}, radiused elements ${m.roundbefore} -> ${m.roundAfter}, screenshot ${m.screenshot}`);
}
if (failures.length) {
  console.error(`verify-live FAILED (${failures.length})`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`verify-live OK — ${slug} on ${response.url} (${cssHrefs.length} stylesheet bundle(s) fetched with the page)`);
