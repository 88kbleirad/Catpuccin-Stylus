// Scaffolds a new website adapter, so a port starts from the conventions
// instead of from a copy of another site's style.
//
//   node tools/new-site.mjs <slug> "<Name>" <domain> [more domains…]
//
// Creates src/sites/<slug>/{meta.json,style.less,tests/{fixture.html,expect.json}}
// and refuses to touch an existing directory. The scaffold compiles and passes
// its own test as-is (`npm run build && npm run check && npm run test:adapters`);
// the port itself, the live evidence and the compatibility status are the
// author's job — docs/design/adding-a-website.md walks through it.

import { mkdir, writeFile, readdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { REPO_SLUG, REPO_URL } from "../build/repo.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITES = join(ROOT, "src", "sites");

const [slug, name, ...domains] = process.argv.slice(2);
const usage = `usage: node tools/new-site.mjs <slug> "<Name>" <domain> [more domains…]

  slug     directory and artifact name, e.g. example.com → src/sites/example.com/ and dist/example.com.user.less
  Name     @name shown in Stylus, e.g. "Example Catppuccin"
  domains  one or more hosts the adapter may apply to, e.g. example.com www.example.com`;

if (!slug || !name || domains.length === 0) {
  console.error(usage);
  process.exit(2);
}
if (!/^[a-z0-9][a-z0-9.-]*$/.test(slug)) {
  console.error(`slug must be a host-shaped lowercase name (got "${slug}")`);
  process.exit(2);
}

const existing = await readdir(SITES).catch(() => []);
if (existing.includes(slug)) {
  console.error(`src/sites/${slug}/ already exists — pick another slug or edit that adapter`);
  process.exit(2);
}

const meta = {
  name,
  namespace: `github.com/${REPO_SLUG}/${slug}`,
  description: `Soothing pastel theme for ${domains[0]}`,
  homepageURL: REPO_URL,
  supportURL: `${REPO_URL}/issues`,
  author: "Catpuccin-Stylus",
  license: "MIT",
  themeMode: "fixed",
  defaultFlavor: "mocha",
  defaultAccent: "mauve",
  // Every adapter declares where it stands; docs/maintenance/compatibility.md
  // defines the states. A new port starts experimental until it is verified.
  status: "experimental",
  statusNote: "first pass, not verified on the live site yet",
  match: domains.map((domain) => `domain("${domain}")`),
};

const style = `// ${name} — first pass.
//
// Conventions (docs/design/architecture.md):
//   * this file is the adapter: rules only for ${domains[0]}, inside the
//     @-moz-document scope the build generates from meta.json
//   * a real port transcribes the baseline style's rules and declarations
//     verbatim, replaces its palette values with the shared tokens, and adds a
//     "baseline" pointer to meta.json so \`npm run check\` proves nothing was
//     lost (see src/sites/x.com/style.less and docs/design/decisions/)
//   * styles roles from #lib.semantics() instead of palette steps
//   * never restate a palette value, never set font-family: use the modules

#lib.scheme();
#lib.semantics();

html,
body {
  background-color: @canvas !important;
  color: @ink !important;
}

// The adapter's own rules go here: the classes and data attributes the site
// uses, written with the shared tokens.
:is(a, button) {
  color: @accent-ink !important;
}

::selection {
  background-color: fade(@accent, 35%);
  color: @ink;
}

#lib.square();
#lib.typography();
`;

const fixture = `<!doctype html>
<!-- The structures this adapter's selectors name, kept small. It is the page
     tools/test-adapter.mjs measures; the live pages are measured by the live
     gates recorded in docs/evidence/${slug}/. -->
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${domains[0]} fixture</title>
  </head>
  <body>
    <main>
      <h1>Heading</h1>
      <p>Body copy with a <a href="/page">link</a>.</p>
      <input type="text" placeholder="Input" />
      <button>Button</button>
      <pre>code sample</pre>
    </main>
  </body>
</html>
`;

// The scaffold's style paints the canvas, the ink and the links, so its test
// checks exactly that; extend both as the port grows.
const expect = {
  flavors: ["mocha", "latte"],
  checks: [
    { selector: "body", property: "background-color", equals: "@canvas" },
    { selector: "body", property: "color", equals: "@ink" },
    { selector: "a", property: "color", equals: "@accent-ink" },
    { selector: "input", property: "border-radius", equals: "0px" },
    { selector: "pre", property: "font-family", contains: "Maple Mono" },
  ],
};

await mkdir(join(SITES, slug, "tests"), { recursive: true });
await writeFile(join(SITES, slug, "meta.json"), JSON.stringify(meta, null, 2) + "\n");
await writeFile(join(SITES, slug, "style.less"), style);
await writeFile(join(SITES, slug, "tests", "fixture.html"), fixture);
await writeFile(join(SITES, slug, "tests", "expect.json"), JSON.stringify(expect, null, 2) + "\n");

console.log(`created src/sites/${slug}/{meta.json,style.less,tests/{fixture.html,expect.json}}`);
console.log(`
next steps (docs/design/adding-a-website.md)
  1. write the port in src/sites/${slug}/style.less with the shared tokens; copy
     the matching style out of the Stylus export verbatim when there is one, and
     add a "baseline" pointer to meta.json so \`npm run check\` proves nothing was
     lost
  2. extend src/sites/${slug}/tests/{fixture.html,expect.json} with the classes
     and data attributes the port targets, then run:
       npm run test:adapter -- ${slug}
  3. npm run build && npm run check && npm run verify:architecture
  4. npm run verify:live -- ${slug} https://${domains[0]}/ --flavor mocha,latte
     (JavaScript-rendered sites: npm run verify:live:rendered)
  5. set "status" in meta.json to the state the evidence supports
     (docs/maintenance/compatibility.md) and add the site to README.md`);
