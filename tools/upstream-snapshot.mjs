// Detects upstream change, reproducibly: for every adapter, record what the live
// page and its stylesheets contained — hashes, the selectors they define and the
// custom properties they declare — so a later run (or tools/upstream-audit.mjs)
// can tell whether the site moved underneath the port.
//
//   node tools/upstream-snapshot.mjs [--only <slug,…>] [--timeout 30]
//
// Writes, per adapter, docs/evidence/upstream/<slug>/snapshot.json and
// inventory.json. The files carry no timestamp, so a re-run over an unchanged site
// is byte-identical and a scheduled job can use `git status` to detect real
// change. A site that cannot be reached is recorded as `unreachable` with the
// HTTP status or the network error, and does not abort the others.
//
// Limits (docs/maintenance/upstream.md): a fetched page is the HTML the server
// sends; a site that renders its DOM with JavaScript is recorded as such, and its
// real DOM is measured by tools/verify-live-rendered.mjs instead.

import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import postcss from "postcss";

const ROOT = join(import.meta.dirname, "..");
const SITES = join(ROOT, "src", "sites");
const EVIDENCE = join(ROOT, "docs", "evidence", "upstream");
const USER_AGENT = `Catpuccin-Stylus/upstream-check (+${REPO_URL})`;
const MAX_BUNDLES = 12;
const MAX_BUNDLE_BYTES = 4 * 1024 * 1024;

const rest = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = rest.indexOf(name);
  return i === -1 ? fallback : rest[i + 1];
};
const ONLY = (arg("--only", "") || "").split(",").map((value) => value.trim()).filter(Boolean);
const TIMEOUT = Number(arg("--timeout", "30")) * 1000;

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

const adapters = [];
for (const entry of await readdir(SITES, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  if (ONLY.length && !ONLY.includes(entry.name)) continue;
  const meta = JSON.parse(await readFile(join(SITES, entry.name, "meta.json"), "utf8"));
  const domains = meta.match.map((match) => match.match(/"([^"]+)"/)?.[1]).filter(Boolean);
  const primary = domains.find((domain) => !domain.startsWith("www.")) ?? domains[0];
  adapters.push({ slug: entry.name, primary, meta });
}

const fetchText = async (url) => {
  const response = await fetch(url, { headers: { "user-agent": USER_AGENT, accept: "text/html,text/css,*/*" }, signal: AbortSignal.timeout(TIMEOUT) });
  const buffer = Buffer.from(await response.arrayBuffer());
  return { response, buffer };
};

const inventory = (css) => {
  const selectors = new Set();
  const customProperties = new Set();
  const root = postcss.parse(css);
  root.walkRules((rule) => {
    for (const selector of rule.selectors) selectors.add(selector.replace(/\s+/g, " ").trim());
    rule.each((node) => {
      if (node.type === "decl" && node.prop.startsWith("--")) customProperties.add(node.prop);
    });
  });
  root.walkAtRules((atRule) => {
    if (atRule.name === "property") {
      const name = atRule.params.trim();
      if (name.startsWith("--")) customProperties.add(name);
    }
  });
  return { selectors: [...selectors].sort(), customProperties: [...customProperties].sort() };
};

const results = [];
for (const adapter of adapters) {
  const url = `https://${adapter.primary}/`;
  const record = { slug: adapter.slug, url, status: "ok", httpStatus: null, title: null, html: null, bundles: [], markers: { classes: [], ids: [], attributes: [] }, error: null };
  let html = "";
  try {
    const { response, buffer } = await fetchText(url);
    record.httpStatus = response.status;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    html = buffer.toString("utf8");
    record.title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, " ").trim() ?? null;
    record.html = { sha256: sha256(buffer), bytes: buffer.length };

    const hrefs = [...new Set([...html.matchAll(/<link[^>]+rel=["']?stylesheet["']?[^>]*>/gi)].map(([tag]) => tag.match(/href=["']([^"']+)["']/i)?.[1]).filter(Boolean))];
    let sheets = "";
    for (const href of hrefs.slice(0, MAX_BUNDLES)) {
      const absolute = new URL(href, url).href;
      if (new URL(absolute).origin !== new URL(url).origin) continue;
      try {
        const { response: cssResponse, buffer: cssBuffer } = await fetchText(absolute);
        if (!cssResponse.ok) throw new Error(`HTTP ${cssResponse.status}`);
        if (cssBuffer.length > MAX_BUNDLE_BYTES) throw new Error(`${cssBuffer.length} bytes, over the ${MAX_BUNDLE_BYTES} byte cap`);
        record.bundles.push({ url: absolute, sha256: sha256(cssBuffer), bytes: cssBuffer.length });
        sheets += `\n${cssBuffer.toString("utf8")}`;
      } catch (error) {
        record.bundles.push({ url: absolute, error: error.message });
      }
    }
    const inline = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map(([, block]) => block).join("\n");
    const found = inventory(`${sheets}\n${inline}`);
    const tokens = new Set([...found.customProperties, ...generatedTokens(html)]);
    // What the fetched HTML itself names, so the audit can tell a missing
    // component from a red herring without keeping the page.
    record.markers = {
      classes: [...new Set([...html.matchAll(/class=["']([^"']*)["']/g)].flatMap(([, value]) => value.split(/\s+/).filter(Boolean)))].sort(),
      ids: [...new Set([...html.matchAll(/\sid=["']([^"']+)["']/g)].map(([, value]) => value))].sort(),
      attributes: [...new Set([...html.matchAll(/\s(data-[\w-]+)/g)].map(([, value]) => value))].sort(),
    };
    await mkdir(join(EVIDENCE, adapter.slug), { recursive: true });
    await writeFile(join(EVIDENCE, adapter.slug, "snapshot.json"), `${JSON.stringify(record, null, 2)}\n`);
    await writeFile(
      join(EVIDENCE, adapter.slug, "inventory.json"),
      `${JSON.stringify({ counts: { selectors: found.selectors.length, customProperties: [...tokens].length, bundles: record.bundles.length }, selectors: found.selectors, customProperties: [...tokens].sort() }, null, 2)}\n`,
    );
    results.push({ slug: adapter.slug, status: "ok", selectors: found.selectors.length, customProperties: tokens.size, bundles: record.bundles.length });
  } catch (error) {
    record.status = "unreachable";
    record.error = error.message;
    await mkdir(join(EVIDENCE, adapter.slug), { recursive: true });
    await writeFile(join(EVIDENCE, adapter.slug, "snapshot.json"), `${JSON.stringify(record, null, 2)}\n`);
    await writeFile(
      join(EVIDENCE, adapter.slug, "inventory.json"),
      `${JSON.stringify({ counts: { selectors: 0, customProperties: 0, bundles: 0 }, selectors: [], customProperties: [] }, null, 2)}\n`,
    );
    results.push({ slug: adapter.slug, status: "unreachable", error: error.message });
  }
}

// Custom properties the page declares in a style attribute or inline script are
// still "declared by the site" for the audit's purpose.
function generatedTokens(html) {
  return [...new Set([...html.matchAll(/(--[a-zA-Z][\w-]*)\s*:/g)].map(([, name]) => name))];
}

for (const result of results) {
  if (result.status === "ok") console.log(`  ${result.slug}: ok — ${result.selectors} selector(s), ${result.customProperties} custom propert(ies), ${result.bundles} bundle(s)`);
  else console.log(`  ${result.slug}: unreachable (${result.error})`);
}
const ok = results.filter((result) => result.status === "ok").length;
console.log(`upstream-snapshot OK — ${ok}/${results.length} adapter(s) reachable; evidence in docs/evidence/upstream/`);