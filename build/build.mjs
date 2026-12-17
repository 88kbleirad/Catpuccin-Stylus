// Generates dist/<site>.user.less from src/lib + src/sites/<site>.
//
// Output layout (see docs/design/decisions/0001-foundation.md):
//   metadata block          generated from meta.json + the shared @var contract
//   shared library          inlined, so an installed style never fetches a URL
//   @-moz-document { ... }  site rules inside #catppuccin(@flavor)

import { readFile, writeFile, mkdir, readdir, rm } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "src");
const LIB = join(SRC, "lib");
const DIST = join(ROOT, "dist");

// The repository's own coordinates come from `build/repo.mjs`, the single place
// they are written down; `npm run verify:repo-identity` checks them against the
// git remote and scans every file that ships them
// (docs/design/decisions/0021-repository-identity.md).
//
// One raw root per artifact set: a style's `@updateURL` is the path it is
// published at, so a stable artifact polls `dist/` and an experimental one polls
// `experimental/` (`build/check.mjs` and `tools/release-check.mjs` enforce the
// pairing, `docs/design/decisions/0013-experimental-distribution.md`).
import {
  RAW_EXPERIMENTAL_URL,
  RAW_HOST,
  RAW_ROOT,
  RAW_URL,
  REPO_NAME,
  REPO_OWNER,
  REPO_SLUG,
  REPO_URL,
} from "./repo.mjs";
export { RAW_EXPERIMENTAL_URL, RAW_HOST, RAW_ROOT, RAW_URL, REPO_NAME, REPO_OWNER, REPO_SLUG, REPO_URL };

// The distribution's version is the single source of truth for every artifact's
// `@version` and for the Stylus backup (docs/distribution.md): a release bumps
// package.json and adds a CHANGELOG entry, nothing else.
export const VERSION = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8")).version;

// The two vocabularies the collection lets a user choose from, exported so the
// native side generates its own tables from them instead of restating either list
// (native/build/build-flavors.mjs writes them into native/shared/flavors.json).
export const FLAVORS = ["latte", "frappe", "macchiato", "mocha"];
export const ACCENTS = [
  "rosewater",
  "flamingo",
  "pink",
  "mauve",
  "red",
  "maroon",
  "peach",
  "yellow",
  "green",
  "teal",
  "sky",
  "sapphire",
  "blue",
  "lavender",
  "subtext0",
];

const FLAVOR_LABELS = {
  latte: "Latte",
  frappe: "Frappé",
  macchiato: "Macchiato",
  mocha: "Mocha",
};
const accentLabel = (value) => FLAVOR_LABELS[value] ?? (value === "subtext0" ? "Gray" : value[0].toUpperCase() + value.slice(1));

const options = (values, labels, def) =>
  values.map((v) => `"${v}:${labels(v)}${v === def ? "*" : ""}"`).join(", ");

const flavorOptions = (def) => options(FLAVORS, (v) => FLAVOR_LABELS[v], def);
const accentOptions = (def) => options(ACCENTS, accentLabel, def);

export function metadata(meta, slug, extension = "user.less", rawUrl = RAW_URL) {
  const raw = `${rawUrl}/${slug}.${extension}`;
  const keys = [
    ["@name", meta.name],
    ["@namespace", meta.namespace],
    ["@homepageURL", meta.homepageURL],
    ["@supportURL", meta.supportURL],
    ["@version", VERSION],
    ["@updateURL", raw],
    ["@downloadURL", raw],
    ["@description", meta.description],
    ["@author", meta.author],
    ["@license", meta.license],
  ];
  const width = Math.max(...keys.map(([k]) => k.length));

  const vars =
    meta.themeMode === "auto"
      ? [
          `@var select lightFlavor "Light Flavor" [${flavorOptions(meta.lightFlavor)}]`,
          `@var select darkFlavor  "Dark Flavor" [${flavorOptions(meta.darkFlavor)}]`,
        ]
      : [`@var select flavor "Flavor" [${flavorOptions(meta.defaultFlavor)}]`];
  vars.push(`@var select accentColor "Accent" [${accentOptions(meta.defaultAccent)}]`);
  // Standard collection switches, every artifact offers them
  // (src/lib/square.less, src/lib/typography.less).
  vars.push(`@var checkbox squareUI "Square UI" 1`);
  vars.push(`@var checkbox typography "Maple Mono typography" 1`);
  // Per-site switches (meta.json > vars): site behaviour the baseline offered by
  // copying the style, exposed as Stylus configuration instead.
  for (const v of meta.vars ?? []) vars.push(`@var ${v.type} ${v.name} "${v.label}" ${v.default}`);

  return [
    "/* ==UserStyle==",
    ...keys.map(([k, v]) => `${k.padEnd(width)} ${v}`),
    "",
    "@preprocessor less",
    ...vars,
    "==/UserStyle== */",
  ].join("\n");
}

const indent = (text) =>
  text
    .trimEnd()
    .split("\n")
    .map((line) => (line.trim() === "" ? "" : `    ${line}`))
    .join("\n");

export function documentBlock(meta, siteBody) {
  const match = meta.match.join(",\n  ");
  if (meta.themeMode === "auto") {
    return `@-moz-document ${match} {
  :root {
    @media (prefers-color-scheme: light) {
      #catppuccin(@lightFlavor);
    }
    @media (prefers-color-scheme: dark) {
      #catppuccin(@darkFlavor);
    }
  }

  #catppuccin(@flavor) {
    #lib.palette();

${indent(siteBody)}
  }
}`;
  }
  return `@-moz-document ${match} {
  #catppuccin(@flavor);
  #catppuccin(@flavor) {
    #lib.palette();

${indent(siteBody)}
  }
}`;
}

// The whole shared library is inlined into every artifact, so an installed
// style never fetches a URL at runtime. Files are concatenated in name order;
// that order is irrelevant to Less, which resolves mixin and variable
// references lazily.
export const readLib = async () =>
  (
    await Promise.all((await readdir(LIB)).sort().map((f) => readFile(join(LIB, f), "utf8")))
  ).join("\n");

// `siteRoot`/`outDir` exist so tooling (the architecture gate, a scaffold
// preview) can build a fixture without touching dist/.
//
// With the default outDir the build *splits* by compatibility state: an
// `experimental` adapter's per-site artifact goes to `experimental/` instead of
// `dist/`, so the stable release set (and the unified style and the backup
// `build/distribution.mjs` derives from it) cannot carry an unverified style
// (docs/design/decisions/0013-experimental-distribution.md). A tool that passes
// its own outDir gets every adapter in that one directory, which is what the
// gates want: they still test all of them; `experimentalDir` asks for the same
// split at another root, which is how `tools/release-check.mjs` replays both sets
// to prove reproducibility.
export const EXPERIMENTAL_DIR = join(ROOT, "experimental");
export const dirFor = (meta, outDir, experimentalDir = null) =>
  meta.status === "experimental" && (outDir === DIST || experimentalDir) ? experimentalDir ?? EXPERIMENTAL_DIR : outDir;

export async function build({ siteRoot = join(SRC, "sites"), outDir = DIST, experimentalDir = null, only = null, split = true } = {}) {
  const lib = await readLib();
  const sites = (await readdir(siteRoot, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .filter((name) => !only || only.includes(name))
    .sort();

  // The split is by state: at the real root (`dist/`), or wherever a caller asked
  // for it by naming an `experimentalDir`.
  const experimentalRoot = experimentalDir ?? EXPERIMENTAL_DIR;
  const splitByState = split && (experimentalDir !== null || outDir === DIST);
  const built = [];
  for (const slug of sites) {
    const meta = JSON.parse(await readFile(join(siteRoot, slug, "meta.json"), "utf8"));
    const siteBody = await readFile(join(siteRoot, slug, "style.less"), "utf8");
    // The state decides the channel, not the directory a caller asked for: an
    // `experimental` adapter's metadata always points at `experimental/`.
    const file = `${metadata(meta, slug, "user.less", meta.status === "experimental" ? RAW_EXPERIMENTAL_URL : RAW_URL)}\n\n${lib}\n\n${documentBlock(meta, siteBody)}\n`;
    const dir = splitByState ? dirFor(meta, outDir, experimentalDir) : outDir;
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${slug}.user.less`), file);
    // An adapter that changed state leaves its artifact in the other directory: a
    // style that was verified and is now experimental (or the reverse) must not be
    // shipped by both sets, or by the set it left.
    if (splitByState) {
      await rm(join(dir === outDir ? experimentalRoot : outDir, `${slug}.user.less`), { force: true });
    }
    built.push({ slug, meta, file, body: siteBody, dir: join(siteRoot, slug), outDir: dir, experimental: meta.status === "experimental" });
  }
  // An adapter that is gone leaves its artifact behind, in whichever set it lived:
  // prune both directories down to the adapters of this build, so `npm run check`
  // can hold each set to exactly its own adapters.
  if (splitByState && outDir === DIST && !only) {
    for (const dir of [DIST, EXPERIMENTAL_DIR]) {
      for (const file of await readdir(dir).catch(() => [])) {
        if (!file.endsWith(".user.less")) continue;
        if (!built.some((entry) => `${entry.slug}.user.less` === file)) await rm(join(dir, file), { force: true });
      }
    }
  }
  return built;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const only = process.argv.indexOf("--only") === -1 ? null : process.argv.slice(process.argv.indexOf("--only") + 1);
  for (const { slug, meta, experimental } of await build({ only })) {
    const flavor = meta.themeMode === "auto" ? `${meta.lightFlavor}/${meta.darkFlavor}` : meta.defaultFlavor;
    console.log(`${experimental ? "experimental" : "dist"}/${slug}.user.less  (${meta.themeMode}, ${flavor}, accent ${meta.defaultAccent})`);
  }
}
