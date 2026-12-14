// Repository lint: the dependency-free gate that runs before anything else.
//
//   node tools/lint.mjs
//
// Four static checks, all of them read-only (nothing is generated or written, so
// the gate is safe to run anywhere):
//
//   scripts  every .js and .mjs under build/ and tools/ passes `node --check`
//            (one child process per file, and the extension decides whether Node
//            parses it as ESM or as a CommonJS script)
//   json     every .json under src/, docs/, build/ and dist/, plus package.json,
//            parses with JSON.parse
//   meta     every src/sites/*/meta.json satisfies the adapter contract the build
//            and the generated artifacts rely on (see build/check.mjs)
//   links    every relative markdown link or image in docs/ points at a file or
//            directory that exists in the working tree
//
// A relative link target counts as resolved when it exists relative to the
// markdown file that holds it (markdown's own rule) or, failing that, relative to
// the repository root (the repository-relative form the docs also use).
//
// Dependency-free by design: JSON.parse, regular expressions and `node --check`.
// Exits 1 and lists every problem it found; otherwise prints one line with the
// counts of what it checked.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { STATES } from "./lib/compatibility.mjs";

const ROOT = join(import.meta.dirname, "..");
const failures = [];
const fail = (file, message) => failures.push(`${file}: ${message}`);

// --- tree walk ---------------------------------------------------------------

// Directories never descended into: installed dependencies and the tool cache.
const SKIP = new Set(["node_modules", ".cache"]);
// The script scan also ignores generated output and captured evidence
// (docs/evidence holds screenshots, not source).
const SCRIPT_SKIP = new Set([...SKIP, "dist", "evidence"]);

function walk(dir, skip = SKIP) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!skip.has(entry.name)) found.push(...walk(path, skip));
    } else if (entry.isFile()) {
      found.push(path);
    }
  }
  return found;
}

const rel = (path) => relative(ROOT, path) || path;
const read = (path) => readFileSync(path, "utf8");

// --- 1. every script parses --------------------------------------------------

const scripts = [...walk(join(ROOT, "build"), SCRIPT_SKIP), ...walk(join(ROOT, "tools"), SCRIPT_SKIP)]
  .filter((file) => /\.(?:mjs|js)$/.test(file))
  .sort();

let scriptsParsed = 0;
for (const file of scripts) {
  try {
    execFileSync(process.execPath, ["--check", file], { stdio: ["ignore", "ignore", "pipe"] });
    scriptsParsed += 1;
  } catch (error) {
    const lines = String(error.stderr ?? error.message)
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("at "));
    fail(rel(file), `does not parse: ${lines.find((line) => /Error\b/.test(line)) ?? lines.at(-1) ?? error.message}`);
  }
}

// --- 2. every JSON document parses -------------------------------------------

// Every JSON document the distribution ships or reads: the adapter metadata, the
// audit and evidence reports, the baseline lock, the generated artifacts, and the
// package manifest. A root that does not exist yet (dist/ before the first build)
// is simply empty.
const JSON_ROOTS = ["src", "docs", "build", "dist"].map((dir) => join(ROOT, dir));

const jsonFiles = [...JSON_ROOTS.filter(existsSync).flatMap((dir) => walk(dir)), join(ROOT, "package.json")]
  .filter((file) => file.endsWith(".json"))
  .sort();

let jsonParsed = 0;
for (const file of jsonFiles) {
  try {
    JSON.parse(read(file));
    jsonParsed += 1;
  } catch (error) {
    fail(rel(file), `is not valid JSON: ${error.message}`);
  }
}

// --- 3. the adapter metadata contract ----------------------------------------

const META_KEYS = ["name", "namespace", "match", "themeMode", "defaultFlavor", "defaultAccent", "status"];
const THEME_MODES = ["fixed", "auto"];
const VAR_TYPES = ["select", "checkbox"];
const SITES = join(ROOT, "src", "sites");

const metaFiles = readdirSync(SITES, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => join(SITES, entry.name, "meta.json"))
  .filter((file) => existsSync(file))
  .sort();

for (const file of metaFiles) {
  const name = rel(file);
  let meta;
  try {
    meta = JSON.parse(read(file));
  } catch (error) {
    fail(name, `is not valid JSON: ${error.message}`);
    continue;
  }

  for (const key of META_KEYS) if (!(key in meta)) fail(name, `meta.json has no \`${key}\``);

  if (!(Array.isArray(meta.match) && meta.match.length > 0 && meta.match.every((m) => typeof m === "string"))) {
    fail(name, "meta.json `match` must be a non-empty array of strings");
  }

  if (!THEME_MODES.includes(meta.themeMode)) {
    fail(name, `meta.json \`themeMode\` must be one of ${THEME_MODES.join(", ")} (got ${JSON.stringify(meta.themeMode)})`);
  } else if (meta.themeMode === "auto") {
    for (const key of ["lightFlavor", "darkFlavor"]) {
      if (!(key in meta)) fail(name, `meta.json \`themeMode\` is "auto" but \`${key}\` is missing`);
    }
  }

  if (!STATES.includes(meta.status)) {
    fail(name, `meta.json \`status\` must be one of ${STATES.join(", ")} (got ${JSON.stringify(meta.status)}); docs/maintenance/compatibility.md defines them`);
  } else if (meta.status !== "supported" && !meta.statusNote) {
    fail(name, `meta.json \`status\` is "${meta.status}" but \`statusNote\` is missing`);
  }

  if (meta.defaultFlavor !== "mocha") {
    fail(name, `meta.json \`defaultFlavor\` must be "mocha", the collection default (build/check.mjs): got ${JSON.stringify(meta.defaultFlavor)}`);
  }

  if (meta.vars !== undefined) {
    if (!Array.isArray(meta.vars)) {
      fail(name, "meta.json `vars` must be an array");
    } else {
      meta.vars.forEach((variable, i) => {
        if (!VAR_TYPES.includes(variable?.type)) {
          fail(name, `meta.json vars[${i}].type must be one of ${VAR_TYPES.join(", ")} (got ${JSON.stringify(variable?.type)})`);
        }
      });
    }
  }
}

// --- 4. the relative markdown links in docs/ resolve -------------------------

// `[text](target "title")` / `![alt](<target with spaces>)`: balanced parentheses
// inside the target are allowed one level deep.
const LINK = /!?\[[^\]]*\]\(\s*(<[^>\n]*>|(?:[^()\s]|\([^()]*\))*?)(?:\s+"[^"\n]*")?\s*\)/g;
// A target that leaves the repository: an absolute URL (any scheme) or an
// in-page anchor. Those are never checked.
const EXTERNAL = /^(?:[a-z][\w+.-]*:|\/\/|#)/i;
const decode = (text) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

const markdown = walk(join(ROOT, "docs"))
  .filter((file) => file.endsWith(".md"))
  .sort();

let linksResolved = 0;
for (const file of markdown) {
  for (const [, raw] of read(file).matchAll(LINK)) {
    let target = raw.trim();
    if (target.startsWith("<") && target.endsWith(">")) target = target.slice(1, -1);
    if (!target || EXTERNAL.test(target)) continue;
    // The fragment and the query never name a file.
    const path = decode(target.split(/[?#]/)[0]);
    if (!path) continue;
    if (existsSync(resolve(dirname(file), path)) || existsSync(resolve(ROOT, path))) {
      linksResolved += 1;
    } else {
      fail(rel(file), `broken markdown link target: ${target}`);
    }
  }
}

// --- report ------------------------------------------------------------------

if (failures.length) {
  console.error(`lint failed — ${failures.length} problem(s):`);
  for (const problem of failures.sort()) console.error(`  - ${problem}`);
  process.exitCode = 1;
} else {
  console.log(
    `lint OK — ${scriptsParsed} script(s) parsed, ${jsonParsed} JSON file(s) parsed, ` +
      `${metaFiles.length} meta.json file(s) checked, ${linksResolved} markdown link(s) resolved`,
  );
}
