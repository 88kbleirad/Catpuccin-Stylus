// Generates the distribution artifacts from src/, next to the per-site artifacts
// of build/build.mjs:
//
//   dist/catppuccin.user.css   one UserCSS for every supported website
//   dist/stylus-backup.json    the same styles as a Stylus export (JSON)
//   dist/SHA256SUMS            sha256 of every file in dist/
//
// The unified artifact carries one metadata block for the whole collection, so
// an adapter's own switches are namespaced with its slug (`minimalLayout` ->
// `redditMinimalLayout`): under one metadata block two adapters that both named a
// switch `minimalLayout` would otherwise share one checkbox.
//
// `experimental/` gets the experiment's counterparts of the same three files,
// built from the adapters whose `meta.status` is `experimental` (build/build.mjs
// routes their per-site artifact there too). The stable set therefore cannot
// carry an unverified style: a reader who installs the collection gets the
// adapters that have been measured, a tester who wants the rest installs one file
// on purpose (docs/design/decisions/0013-experimental-distribution.md).
//
// Usage: node build/distribution.mjs

import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { build, documentBlock, EXPERIMENTAL_DIR, metadata, readLib, VERSION } from "./build.mjs";
import { RAW_EXPERIMENTAL_URL, RAW_URL, REPO_SLUG, REPO_URL } from "./repo.mjs";

const ROOT = join(import.meta.dirname, "..");
const DIST = join(ROOT, "dist");
const EXPERIMENTAL = EXPERIMENTAL_DIR;
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const sha1 = (text) => createHash("sha1").update(text).digest("hex");

// The style object Stylus reads: one metadata block for every website.
const UNIFIED = {
  name: "Catppuccin for the Web",
  namespace: `github.com/${REPO_SLUG}`,
  homepageURL: REPO_URL,
  supportURL: `${REPO_URL}/issues`,
  author: "Catpuccin-Stylus",
  license: "MIT",
  themeMode: "fixed",
  defaultFlavor: "mocha",
  // Three of the four ports hardcode blue in their baseline, x.com hardcodes
  // mauve; the unified artifact can only preselect one, so its default is blue
  // and the per-site artifact keeps mauve (README, "Configuration").
  defaultAccent: "blue",
};

const sitePrefix = (slug) => slug.split(".")[0];
const camel = (name) => name[0].toUpperCase() + name.slice(1);
const qualify = (slug, name) => `${sitePrefix(slug)}${camel(name)}`;

// An adapter's body references its switch variables directly (`when (@minimalLayout = 1)`);
// under the unified metadata block they carry the adapter's prefix.
const rewriteSwitchNames = (body, site) =>
  (site.meta.vars ?? []).reduce(
    (text, variable) => text.replace(new RegExp(`@${variable.name}(?![\\w-])`, "g"), `@${qualify(site.slug, variable.name)}`),
    body,
  );

const siteLabel = (meta) => meta.name.split(" ")[0];

// The domains a style applies to, read off its `@-moz-document` matches. Only
// `domain("…")` is supported: a url-prefix or regexp match would need a different
// entry in the Stylus backup, and no adapter uses one yet.
export const domainsOf = (meta) =>
  meta.match.map((match) => {
    const domains = [...match.matchAll(/"([^"]+)"/g)].map(([, value]) => value);
    if (!/^domain\(/.test(match) || domains.length !== 1) {
      throw new Error(`the Stylus backup needs one plain domain("…") per match, got ${match}`);
    }
    return domains[0];
  });

const primaryDomain = (meta) => domainsOf(meta).find((domain) => !domain.startsWith("www.")) ?? domainsOf(meta)[0];

const listWords = (items) =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

// `set` is `stable` (the release set) or `experimental`; the site list is the
// adapters whose compatibility state belongs to that set, which is exactly who
// `build/build.mjs` wrote into that directory.
export async function unifiedArtifact({ outDir = DIST, set = "stable" } = {}) {
  const experimental = set === "experimental";
  // Compiled into a scratch directory: the per-site artifacts of both sets are
  // written by `build/build.mjs` alone, and this function must not drop the other
  // set's styles into the directory it owns.
  const scratch = await mkdtemp(join(tmpdir(), "catppuccin-bundle-"));
  const sites = await build({ outDir: scratch, split: false });
  await rm(scratch, { recursive: true, force: true });
  const selected = sites.filter((site) => experimental === (site.meta.status === "experimental"));
  const auto = selected.filter((site) => site.meta.themeMode === "auto");
  if (auto.length) {
    throw new Error(
      `the unified artifact has one flavor variable, so it cannot carry the prefers-color-scheme branch of ${auto
        .map((site) => site.slug)
        .join(", ")}; ship that adapter as its own style or give the unified metadata lightFlavor + darkFlavor`,
    );
  }

  const vars = selected.flatMap((site) =>
    (site.meta.vars ?? []).map((variable) => ({ ...variable, name: qualify(site.slug, variable.name), label: `${siteLabel(site.meta)}: ${variable.label}` })),
  );
  const blocks = selected.map((site) => documentBlock(site.meta, rewriteSwitchNames(site.body, site)));
  const description = `Soothing pastel theme for ${listWords(selected.map((site) => primaryDomain(site.meta)))} — four flavors, square corners, Maple Mono NF CN`;
  const name = experimental ? `${UNIFIED.name} (experimental)` : UNIFIED.name;
  const file = `${metadata({ ...UNIFIED, name, description, vars }, experimental ? "catppuccin-experimental" : "catppuccin", "user.css", experimental ? RAW_EXPERIMENTAL_URL : RAW_URL)}\n\n${await readLib()}\n\n${blocks.join("\n\n")}\n`;
  await writeFile(join(outDir, experimental ? "catppuccin-experimental.user.css" : "catppuccin.user.css"), file);
  return { file, sites: selected, vars };
}

// --- the Stylus backup -------------------------------------------------------

// Every front matter key and the two variable shapes, exactly as the extension
// parses them: `usercssData` and `sourceCode` are what make an import treat the
// entry as a UserCSS style rather than as plain code, and a checkbox default is a
// string there. The shape was read back from a real export of this artifact
// (docs/evidence/install/stylus-export.json).
export function parseStyle(file) {
  const block = file.match(/\/\* ==UserStyle==([\s\S]*?)==\/UserStyle== \*\//)?.[1] ?? "";
  const key = (name) => block.match(new RegExp(`^@${name}\\s+(.*)$`, "m"))?.[1]?.trim() ?? "";
  const vars = {};
  for (const [, type, name, label, raw] of block.matchAll(/@var\s+(\w+)\s+(\w+)\s+"([^"]+)"\s+(\[[^\]]+\]|\S+)/g)) {
    if (type === "select") {
      const options = [...raw.matchAll(/"([^"*:]+):([^"*]*?)(\*?)"/g)].map(([, value, text]) => ({ name: value, label: text, value }));
      const [fallback] = [...raw.matchAll(/"([^"*]+)\*"/g)].map(([, pair]) => pair.split(":")[0]);
      vars[name] = { type, label, name, value: null, default: fallback, options };
    } else {
      vars[name] = { type, label, name, value: null, default: raw.trim(), options: null };
    }
  }
  return {
    name: key("name"),
    namespace: key("namespace"),
    version: key("version"),
    description: key("description"),
    author: key("author"),
    license: key("license"),
    homepageURL: key("homepageURL"),
    supportURL: key("supportURL"),
    updateURL: key("updateURL"),
    preprocessor: key("preprocessor"),
    vars,
  };
}

// A stable identity per style name, so importing a later backup updates the style
// instead of adding a second copy of it.
const uuidv5 = (name) => {
  // The namespace the ids are derived from is the repository's own URL without
  // its scheme, so the styles keep one identity across renames of the file set.
  const bytes = createHash("sha1").update(`${REPO_URL.replace("https://", "")}:${name}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

// The install timestamp of the shipped entries is the release date of this
// version, so the file is byte-identical whenever it is rebuilt.
export async function releaseDate() {
  const changelog = await readFile(join(ROOT, "CHANGELOG.md"), "utf8").catch(() => "");
  const date = changelog.match(new RegExp(`^## \\[${VERSION.replace(/\./g, "\\.")}\\] - (\\d{4}-\\d{2}-\\d{2})`, "m"))?.[1];
  return date ? Date.parse(`${date}T00:00:00Z`) : 0;
}

const styleEntry = (file, { id, enabled, releasedAt }) => {
  const meta = parseStyle(file);
  return {
    _id: uuidv5(meta.name),
    _rev: releasedAt,
    author: meta.author,
    description: meta.description,
    enabled,
    id,
    installDate: releasedAt,
    name: meta.name,
    originalDigest: sha1(file),
    // Stylus recompiles `sourceCode` on import and fills `sections` itself; a
    // real export of an installed UserCSS style carries exactly this placeholder.
    sections: [{ code: "", domains: null }],
    sourceCode: file,
    updateUrl: meta.updateURL,
    url: meta.homepageURL,
    usercssData: meta,
  };
};

// The twice-imported collection: the unified style on, the per-site styles off, so
// importing the backup cannot apply two styles to one website.
export async function backup({ outDir = DIST, set = "stable" } = {}) {
  const experimental = set === "experimental";
  const unifiedFile = experimental ? "catppuccin-experimental.user.css" : "catppuccin.user.css";
  const unified = await readFile(join(outDir, unifiedFile), "utf8");
  // Only this set's per-site artifacts: `experimental/` holds nothing else, and a
  // stale file from a previous build must not slip into the stable backup.
  const sites = (await readdir(outDir)).filter((file) => file.endsWith(".user.less")).sort();
  const releasedAt = await releaseDate();
  const entries = [styleEntry(unified, { id: 1, enabled: true, releasedAt })];
  for (const [index, file] of sites.entries()) {
    entries.push(styleEntry(await readFile(join(outDir, file), "utf8"), { id: index + 2, enabled: false, releasedAt }));
  }
  // Element 0 of a Stylus export holds the user's settings and injection order.
  // This one carries an empty settings object on purpose: importing a released
  // backup must not rewrite a reader's extension preferences or style order.
  const file = `${JSON.stringify([{ settings: {} }, ...entries], null, 2)}\n`;
  await writeFile(join(outDir, "stylus-backup.json"), file);
  return { file, entries };
}

export async function checksums({ outDir = DIST } = {}) {
  const files = (await readdir(outDir)).sort();
  const lines = [];
  for (const file of files) {
    if (file === "SHA256SUMS") continue;
    lines.push(`${sha256(await readFile(join(outDir, file)))}  ${file}`);
  }
  await writeFile(join(outDir, "SHA256SUMS"), `${lines.join("\n")}\n`);
  return lines;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const stable = await unifiedArtifact({ outDir: DIST, set: "stable" });
  const { entries } = await backup({ outDir: DIST, set: "stable" });
  const lines = await checksums({ outDir: DIST });
  console.log(`dist/catppuccin.user.css  (${stable.sites.length} website(s), ${stable.file.length} bytes, version ${VERSION})`);
  console.log(`dist/stylus-backup.json  (${entries.length} style(s), ${entries.filter((entry) => entry.enabled).length} enabled)`);
  console.log(`dist/SHA256SUMS  (${lines.length} file(s))`);

  const experimental = await unifiedArtifact({ outDir: EXPERIMENTAL, set: "experimental" });
  if (experimental.sites.length === 0) {
    // No experimental adapter today: an empty bundle would be a style that themes
    // nothing, so the experiment publishes nothing at all.
    for (const file of ["catppuccin-experimental.user.css", "stylus-backup.json", "SHA256SUMS"]) {
      await rm(join(EXPERIMENTAL, file), { force: true });
    }
    console.log("experimental/ holds no adapter — nothing published");
  } else {
    const experimentalBackup = await backup({ outDir: EXPERIMENTAL, set: "experimental" });
    const experimentalLines = await checksums({ outDir: EXPERIMENTAL });
    console.log(
      `experimental/catppuccin-experimental.user.css  (${experimental.sites.length} website(s): ${experimental.sites
        .map((site) => site.slug)
        .join(", ")}, ${experimental.file.length} bytes)`,
    );
    console.log(`experimental/stylus-backup.json  (${experimentalBackup.entries.length} style(s))`);
    console.log(`experimental/SHA256SUMS  (${experimentalLines.length} file(s))`);
  }
}
