// Generates the experimental generic fallback: one UserCSS that themes the
// canvas, the ink, the links and the code surfaces of domains that have no
// dedicated adapter.
//
//   node build/generic.mjs <domain> [<domain>…] [--accent mauve] [--out experimental/generic.user.css]
//
// It is not part of `dist/`: the output goes to `experimental/` (gitignored) and
// a release never carries it. `npm run verify:generic` evaluates it, and
// docs/design/generic-fallback.md records the verdict.
//
// Interference is prevented before generation, not after: a requested domain that
// a dedicated adapter already covers — the same domain, a subdomain of it, or its
// parent — is refused with the adapter named, so the two styles can never both
// apply to one website. That is the whole guarantee; a generic style cannot
// detect at runtime whether a dedicated adapter is installed.

import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import less from "less";
import { readLib, REPO_URL, VERSION } from "./build.mjs";

const ROOT = join(import.meta.dirname, "..");
const SITES = join(ROOT, "src", "sites");
const OUT = join(ROOT, "experimental", "generic.user.css");
const SIDECAR = join(ROOT, "experimental", "generic.meta.json");

const FLAVORS = ["latte", "frappe", "macchiato", "mocha"];
const ACCENTS = ["rosewater", "flamingo", "pink", "mauve", "red", "maroon", "peach", "yellow", "green", "teal", "sky", "sapphire", "blue", "lavender", "subtext0"];

// The body every requested domain gets. Deliberately three colours and the shared
// typography: no radius reset (squaring an unknown interface is the fastest way
// to break one), no layout property, no `filter`, no `background-image`.
const BODY = `html,
body {
  background-color: @canvas !important;
  color: @ink !important;
}

a:link,
a:visited {
  color: @accent-ink !important;
}

::selection {
  background-color: fade(@accent, 35%) !important;
  color: @ink !important;
}

// The font policy is additive and text-surface only, like in every adapter.
#lib.typography();`;

export async function coveredDomains() {
  const covered = new Map();
  for (const entry of await readdir(SITES, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const meta = JSON.parse(await readFile(join(SITES, entry.name, "meta.json"), "utf8"));
    for (const match of meta.match) {
      const domain = match.match(/"([^"]+)"/)?.[1];
      if (domain) covered.set(domain, entry.name);
    }
  }
  return covered;
}

const overlaps = (requested, covered) =>
  requested === covered || requested.endsWith(`.${covered}`) || covered.endsWith(`.${requested}`);

export async function buildGeneric({ domains, accent = "mauve", out = OUT, sidecar = SIDECAR } = {}) {
  if (!domains?.length) throw new Error("at least one domain is required");
  const normalised = [...new Set(domains.map((domain) => domain.trim().toLowerCase()).filter(Boolean))];
  const covered = await coveredDomains();
  for (const domain of normalised) {
    for (const [adapterDomain, slug] of covered) {
      if (overlaps(domain, adapterDomain)) {
        throw new Error(`${domain} is covered by the ${slug} adapter (${adapterDomain}); a dedicated adapter wins over the generic fallback, so remove it from the request`);
      }
    }
  }

  const meta = {
    name: "Catppuccin generic fallback (experimental)",
    namespace: `${REPO_URL.replace("https://", "")}/generic`,
    description: `Experimental generic fallback for domains without a dedicated adapter (${normalised.join(", ")})`,
    homepageURL: REPO_URL,
    supportURL: `${REPO_URL}/issues`,
    author: "Catpuccin-Stylus",
    license: "MIT",
    defaultFlavor: "mocha",
    defaultAccent: accent,
  };

  const options = (values, def) => values.map((value) => `"${value}:${label(value)}${value === def ? "*" : ""}"`).join(", ");
  const LABELS = { latte: "Latte", frappe: "Frappé", macchiato: "Macchiato", mocha: "Mocha", subtext0: "Gray" };
  const label = (value) => LABELS[value] ?? value[0].toUpperCase() + value.slice(1);
  const vars = [
    `@var select flavor "Flavor" [${options(FLAVORS, meta.defaultFlavor)}]`,
    `@var select accentColor "Accent" [${options(ACCENTS, meta.defaultAccent)}]`,
  ];

  const keys = [
    ["@name", meta.name],
    ["@namespace", meta.namespace],
    ["@homepageURL", meta.homepageURL],
    ["@supportURL", meta.supportURL],
    ["@version", VERSION],
    ["@description", meta.description],
    ["@author", meta.author],
    ["@license", meta.license],
  ];
  const width = Math.max(...keys.map(([key]) => key.length));
  const metadata = ["/* ==UserStyle==", ...keys.map(([key, value]) => `${key.padEnd(width)} ${value}`), "", "@preprocessor less", ...vars, "==/UserStyle== */"].join("\n");

  const blocks = normalised.map(
    (domain) => `@-moz-document domain("${domain}") {
  #catppuccin(@flavor);
  #catppuccin(@flavor) {
    #lib.palette();
    #lib.semantics();

${BODY.split("\n").map((line) => (line.trim() === "" ? "" : `    ${line}`)).join("\n")}
  }
}`,
  );

  const file = `${metadata}\n\n${await readLib()}\n\n${blocks.join("\n\n")}\n`;
  // Compile every flavor once: a generic artifact that does not compile is worse
  // than none, and this is the only place a wrong token would show up.
  for (const flavor of FLAVORS) {
    await less.render(`@flavor: ${flavor};\n@accentColor: ${meta.defaultAccent};\n@typography: 1;\n${file}`);
  }

  await mkdir(join(out, ".."), { recursive: true });
  await writeFile(out, file);
  await writeFile(sidecar, `${JSON.stringify({ domains: normalised, accent, version: VERSION }, null, 2)}\n`);
  return { file, domains: normalised, meta };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rest = process.argv.slice(2);
  const arg = (name, fallback) => {
    const i = rest.indexOf(name);
    return i === -1 ? fallback : rest[i + 1];
  };
  const domains = rest.filter((value) => !value.startsWith("--") && value !== arg("--accent", "") && value !== arg("--out", ""));
  if (!domains.length) {
    console.error("usage: node build/generic.mjs <domain> [<domain>…] [--accent mauve] [--out experimental/generic.user.css]");
    process.exit(2);
  }
  let result;
  try {
    result = await buildGeneric({ domains, accent: arg("--accent", "mauve"), out: arg("--out", OUT) });
  } catch (error) {
    // Interference is refused, not warned about: say why in one line.
    console.error(`generic fallback refused: ${error.message}`);
    process.exit(2);
  }
  const { file, domains: built } = result;
  console.log(`experimental/generic.user.css — ${built.length} domain(s) (${built.join(", ")}), ${file.length} bytes, ${VERSION}`);
  console.log("this artifact is experimental and is not part of a release: see docs/design/generic-fallback.md");
}
