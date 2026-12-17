#!/usr/bin/env node
// Compiles the collection's existing adapters into plain CSS a browser extension
// can inject, and derives the routing table from the adapters' own metadata.
//
//   node native/build/build-css.mjs --all
//   node native/build/build-css.mjs --adapter github.com --flavor mocha --accent blue
//
// Output:
//   native/generated/<flavor>/<slug>.css   inner rules of the adapter's @-moz-document
//   native/shared/routing.json             slug -> domains, straight from meta.json
//
// The adapters and the palette are not touched: this only reuses build/build.mjs
// and tools/lib/adapter.mjs, so a change to an adapter or a flavour reaches the
// native bridge through the same compiler Stylus would run.
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { build } from "../../build/build.mjs";
import { buildGeneric } from "../../build/generic.mjs";
import { compileArtifact, selectionsFromArtifact, unwrapDocument } from "../../tools/lib/adapter.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const SITES = join(ROOT, "src", "sites");
const FLAVORS = ["latte", "frappe", "macchiato", "mocha"];
const ACCENTS = ["rosewater", "flamingo", "pink", "mauve", "red", "maroon", "peach", "yellow", "green", "teal", "sky", "sapphire", "blue", "lavender", "subtext0"];

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
};

const allSlugs = (await readdir(SITES, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
const requested = args.flatMap((value, index) => (value === "--adapter" ? [args[index + 1]] : [])).filter(Boolean);
const targets = args.includes("--all") ? allSlugs : requested;
const dataDir = argOf("--data-dir", "");
const OUT = join(dataDir || join(ROOT, "native"), "generated");
const ROUTING = join(dataDir || join(ROOT, "native", "shared"), "routing.json");
const accent = argOf("--accent", "");
if (!targets[0]) {
  console.error("usage: node native/build/build-css.mjs --all | --adapter <slug> [--flavor mocha] [--accent blue]");
  process.exit(2);
}

// Stylus `domain("x")` covers x and its subdomains; routing reproduces that.
const domainsOf = (meta) => [...new Set((meta.match ?? []).flatMap((entry) => [...entry.matchAll(/domain\("([^"]+)"\)/g)].map((m) => m[1])))].sort();

// --- routing table, built from every adapter's own metadata -------------------
const routing = { source: 'src/sites/*/meta.json (match: domain("…"))', generatedBy: "node native/build/build-css.mjs", adapters: [] };
for (const slug of allSlugs) {
  const meta = JSON.parse(await readFile(join(SITES, slug, "meta.json"), "utf8").catch(() => "null"));
  if (!meta?.match) continue;
  routing.adapters.push({ slug, domains: domainsOf(meta), status: meta.status, flavor: meta.defaultFlavor, accent: meta.defaultAccent });
}
routing.adapters.sort((a, b) => a.slug.localeCompare(b.slug));
await mkdir(dataDir || join(ROOT, "native", "shared"), { recursive: true });
await writeFile(ROUTING, `${JSON.stringify(routing, null, 2)}\n`);

// --- compiled CSS per adapter and flavor ------------------------------------
const work = join(tmpdir(), `catppuccin-css-${process.pid}`);
await rm(OUT, { recursive: true, force: true });
const listing = [];
for (const slug of targets) {
  const meta = JSON.parse(await readFile(join(SITES, slug, "meta.json"), "utf8"));
  const selectedAccent = accent || meta.defaultAccent;
  if (!ACCENTS.includes(selectedAccent)) throw new Error(`${slug}: accent ${selectedAccent} is not a palette accent`);
  const [artifact] = await build({ outDir: work, only: [slug] });
  if (!artifact) throw new Error(`${slug} did not build`);
  const defaults = selectionsFromArtifact(artifact.file);
  for (const targetFlavor of FLAVORS) {
    const css = unwrapDocument(await compileArtifact(artifact.file, { ...defaults, flavor: targetFlavor, accentColor: selectedAccent, squareUI: "1", typography: "1" }));
    await mkdir(join(OUT, targetFlavor), { recursive: true });
    await writeFile(join(OUT, targetFlavor, `${slug}.css`), `${css.trimEnd()}\n`);
    listing.push({ slug, flavor: targetFlavor, accent: selectedAccent, bytes: css.length });
  }
}
// The generic fallback is the collection's own experimental artifact. Its domain list is
// release data, not a side effect of another build: `native/release/config.json` carries it,
// so a clean checkout (CI, an operator packaging a clone) can compile the native channel
// without running the Stylus build first. That failure is what Phase 23's remote CI caught:
// `experimental/generic.meta.json` is git-ignored, and every native gate assumed it existed.
const contract = JSON.parse(await readFile(join(ROOT, "native", "release", "config.json"), "utf8"));
const contractGeneric = contract.generic;
if (!contractGeneric?.domains?.length) throw new Error("native/release/config.json carries no generic fallback domains");
const genericDomain = argOf("--generic", "");
{
  const repoArtifact = join(ROOT, "experimental", "generic.user.css");
  const repoSidecar = join(ROOT, "experimental", "generic.meta.json");
  const freshGeneric = genericDomain || args.includes("--fresh-generic");
  const artifact = freshGeneric ? join(work, "generic.user.css") : repoArtifact;
  const sidecar = freshGeneric ? join(work, "generic.meta.json") : repoSidecar;
  // A sidecar this tree already has wins, because a developer may have generated another
  // domain list; the contract is the source of the list the committed
  // `native/generated/*\/generic.css` were built from, and stands in when it is absent.
  const repoMetadata = existsSync(repoSidecar) ? JSON.parse(await readFile(repoSidecar, "utf8")) : null;
  if (freshGeneric || !existsSync(repoArtifact) || !repoMetadata) {
    const metadata = genericDomain ? { domains: [genericDomain], accent: "mauve" } : repoMetadata ?? contractGeneric;
    await mkdir(join(ROOT, "experimental"), { recursive: true });
    await buildGeneric({ domains: metadata.domains, accent: metadata.accent, out: artifact, sidecar });
  }
  const genericMetadata = await readFile(sidecar, "utf8");
  const genericAccent = JSON.parse(genericMetadata).accent;
  if (dataDir) await writeFile(join(dataDir, "generic.json"), genericMetadata);
  const text = await readFile(artifact, "utf8");
  const defaults = selectionsFromArtifact(text);
  for (const targetFlavor of FLAVORS) {
    // The generic template relies on the collection-wide switches the build injects.
    const css = unwrapDocument(await compileArtifact(text, { ...defaults, flavor: targetFlavor, accentColor: genericAccent, squareUI: "1", typography: "1" }));
    await mkdir(join(OUT, targetFlavor), { recursive: true });
    await writeFile(join(OUT, targetFlavor, "generic.css"), `${css.trimEnd()}\n`);
    console.log(`  ${targetFlavor}/generic.css ${css.length} bytes (${genericDomain}, accent ${genericAccent})`);
  }
}
await rm(work, { recursive: true, force: true });

console.log(`build-css: routing.json carries ${routing.adapters.length} adapter(s), ${new Set(routing.adapters.flatMap((a) => a.domains)).size} domain(s)`);
console.log(`build-css: ${listing.length} compiled file(s) for ${targets.length} adapter(s) under ${OUT}/<flavor>/`);
for (const entry of listing) console.log(`  ${entry.flavor}/${entry.slug}.css ${entry.bytes} bytes (accent ${entry.accent})`);
