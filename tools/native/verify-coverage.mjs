// The production coverage and permission model, as a gate rather than as a paragraph.
//
// Three questions, all answered from the files that own the answers (no network, no browser,
// so it runs in CI's static job in well under a second):
//
//   permissions  every domain the routing table names — and every domain the generic
//                sheet declares — is covered by a pattern the extension declares, and no
//                declared pattern reaches a host the collection does not ship a sheet for.
//                The static set is the minimum antichain over those domains (`*.d` covers d
//                and its subdomains, so `*.www.reddit.com` is never a second entry), and
//                everything outside it is the optional opt-in, never a grant.
//   routing      routing.json is exactly what the adapters' own meta.json files say: same
//                slugs, domains, statuses, per-adapter flavor and accent. The generated
//                table is the single source of truth for the extension's permissions and
//                for the host's policy filter, so a drift here is a permission bug.
//   matrix       the classification is complete and honest: 17 adapters, each with a
//                status this build knows, a statusNote naming its evidence, a per-adapter
//                fixture, and one compiled sheet per flavour; the counts in
//                docs/native/coverage.md match the table this prints.
//
//   node tools/native/verify-coverage.mjs
//
// Evidence: docs/native/coverage.md (the matrix and the justification), and the per-adapter
// records in docs/evidence/<slug>/ plus src/sites/<slug>/meta.json's statusNote.

import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const STATUSES = ["supported", "partial", "experimental"];
const FLAVORS = ["latte", "frappe", "macchiato", "mocha"];

const failures = [];
const fail = (scope, message) => failures.push(`${scope}: ${message}`);
let checked = 0;
const expect = (label, actual, expected) => {
  checked += 1;
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(label, `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  }
};
const expectTrue = (label, value, detail = "") => {
  checked += 1;
  if (!value) fail(label, detail || String(value));
};

const readJSON = async (...parts) => JSON.parse(await readFile(join(ROOT, ...parts), "utf8"));
const exists = async (...parts) => {
  try {
    await stat(join(ROOT, ...parts));
    return true;
  } catch {
    return false;
  }
};

// A declared pattern's host field, and the one rule the extension itself implements: a domain
// covers itself and every subdomain (native/extension/background.js hostMatches).
const domainOf = (pattern) => {
  if (pattern === "https://*/*") return "*";
  const match = /^https:\/\/(\*\.)?([^/*]+)\/\*$/.exec(pattern);
  return match ? match[2] : null;
};
const covers = (domain, host) => host === domain || host.endsWith(`.${domain}`);

// --- permissions ---------------------------------------------------------------

const routing = await readJSON("native", "shared", "routing.json");
const generic = await readJSON("experimental", "generic.meta.json");
const manifest = await readJSON("native", "extension", "manifest.json");

const adapterDomains = [...new Set(routing.adapters.flatMap((entry) => entry.domains))].sort();
const fallbackDomains = [...new Set(generic.domains)].sort();
const needed = [...adapterDomains, ...fallbackDomains];

const declared = (manifest.host_permissions ?? []).map(domainOf);
const optional = (manifest.optional_host_permissions ?? []).map(domainOf);

expectTrue("every declared pattern is https://*.<domain>/*", declared.every((d) => d !== null), JSON.stringify(manifest.host_permissions));
expectTrue("every optional pattern is https://*.<domain>/*", optional.every((d) => d !== null), JSON.stringify(manifest.optional_host_permissions));

// Every host the collection ships a sheet for is reachable without a prompt.
const uncovered = needed.filter((host) => !declared.some((domain) => domain && covers(domain, host)));
expectTrue("every adapter and fallback domain is covered by a declared pattern", uncovered.length === 0, uncovered.join(", "));

// And no declared pattern reaches past the collection's own surface: a pattern is legitimate
// only if it covers no host that no adapter (or the generic sheet) names.
const overreach = declared.filter((domain) => domain === null || !needed.includes(domain));
expectTrue("no declared pattern reaches a host no adapter or fallback names", overreach.length === 0, overreach.join(", "));

// The static set is minimal: a pattern another declared pattern already covers buys nothing.
const minimal = declared.filter((domain) => !declared.some((other) => other !== domain && other && domain && covers(other, domain)));
expect("the declared set is the minimum antichain (no pattern is subsumed by another)", declared.length, minimal.length);

// Least privilege: nothing broad is granted, nothing extra is asked for.
expectTrue("the extension does not request `tabs`", !(manifest.permissions ?? []).includes("tabs"), JSON.stringify(manifest.permissions));
expectTrue("no declared pattern is the whole web", !declared.includes("*") && !declared.includes(""), JSON.stringify(declared));
if (!(manifest.host_permissions ?? []).some((pattern) => pattern === "*://*/*" || pattern === "<all_urls>")) {
  checked += 1;
} else {
  fail("permissions", "host_permissions asks for every origin");
}
expect("the optional opt-in is exactly the fallback's breadth", optional, ["*"]);

// --- routing matches the adapters ----------------------------------------------

const adapterMeta = new Map();
for (const entry of await readdir(join(ROOT, "src", "sites"), { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const slug = entry.name;
  const meta = await readJSON("src", "sites", slug, "meta.json").catch(() => null);
  if (meta?.match) adapterMeta.set(slug, meta);
}

const domainsOf = (meta) => [...new Set((meta.match ?? []).flatMap((entry) => [...entry.matchAll(/domain\("([^"]+)"\)/g)].map((m) => m[1])))].sort();
const fromMeta = [...adapterMeta.entries()]
  .map(([slug, meta]) => ({ slug, domains: domainsOf(meta), status: meta.status, flavor: meta.defaultFlavor, accent: meta.defaultAccent }))
  .sort((a, b) => a.slug.localeCompare(b.slug));
const fromRouting = routing.adapters
  .map((entry) => ({ slug: entry.slug, domains: [...entry.domains].sort(), status: entry.status, flavor: entry.flavor, accent: entry.accent }))
  .sort((a, b) => a.slug.localeCompare(b.slug));
expect("routing.json is exactly src/sites/*/meta.json (slug, domains, status, flavor, accent)", fromRouting, fromMeta);
expect("the routing table and the adapters agree on the domain count", adapterDomains.length, [...new Set(fromMeta.flatMap((a) => a.domains))].length);

// --- the classification matrix --------------------------------------------------

const counts = Object.fromEntries(STATUSES.map((status) => [status, fromRouting.filter((a) => a.status === status).length]));
expect("every status is one this build knows", fromRouting.filter((a) => !STATUSES.includes(a.status)).map((a) => a.slug), []);
expect("17 adapters, classified", [fromRouting.length, counts], [17, { supported: 8, partial: 3, experimental: 6 }]);

for (const adapter of fromRouting) {
  const meta = adapterMeta.get(adapter.slug);
  expectTrue(`${adapter.slug}: carries a statusNote naming its evidence`, Boolean(meta?.statusNote && meta.statusNote.trim().length > 40), "meta.json statusNote");
  expectTrue(`${adapter.slug}: has a per-adapter fixture`, await exists("src", "sites", adapter.slug, "tests", "fixture.html"), "src/sites/<slug>/tests/fixture.html");
  for (const flavor of FLAVORS) {
    expectTrue(`${adapter.slug}: ${flavor} sheet is compiled`, await exists("native", "generated", flavor, `${adapter.slug}.css`), `native/generated/${flavor}/${adapter.slug}.css`);
  }
}
for (const flavor of FLAVORS) {
  expectTrue(`${flavor}: the generic fallback sheet is compiled`, await exists("native", "generated", flavor, "generic.css"), `native/generated/${flavor}/generic.css`);
}

// The doc states the same numbers, so a reclassification cannot leave it behind.
const coverageDoc = await readFile(join(ROOT, "docs", "native", "coverage.md"), "utf8").catch(() => "");
expectTrue("docs/native/coverage.md exists", coverageDoc.length > 0, "docs/native/coverage.md");
for (const adapter of fromRouting) {
  expectTrue(`coverage.md lists ${adapter.slug}`, coverageDoc.includes(`\`${adapter.slug}\``), "the adapter's row");
}
expectTrue(
  `coverage.md states the classification (${counts.supported} supported, ${counts.partial} partial, ${counts.experimental} experimental)`,
  coverageDoc.includes(`${counts.supported} supported`) && coverageDoc.includes(`${counts.partial} partial`) && coverageDoc.includes(`${counts.experimental} experimental`),
  "the summary line",
);

// --- what the matrix says -------------------------------------------------------

const rows = fromRouting.map((adapter) => {
  const meta = adapterMeta.get(adapter.slug);
  const verified = /live-verified|measured live|verify:live/.test(meta.statusNote) ? "themed" : "not measured live";
  return `${adapter.status.padEnd(12)} ${adapter.slug.padEnd(26)} ${adapter.domains.join(", ").padEnd(44)} ${verified}`;
});
console.log("status       adapter                    domains                                      surface");
for (const row of rows) console.log(row);
console.log(`\npermissions: ${declared.length} static pattern(s) + ${optional.length} optional; ${needed.length} host(s) the collection ships a sheet for`);

if (failures.length) {
  console.error(`\nverify-coverage FAILED (${failures.length} of ${checked})`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  `\nverify-coverage OK — ${checked} assertion(s): ${counts.supported} supported, ${counts.partial} partial, ${counts.experimental} experimental; ` +
    `${declared.length} declared pattern(s) cover ${needed.length} domain(s) and their subdomains; the opt-in is ${manifest.optional_host_permissions.join(", ")}`,
);