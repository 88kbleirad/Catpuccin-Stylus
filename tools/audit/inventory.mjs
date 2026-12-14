// Phase 0 baseline audit: parses the Stylus export and emits
// docs/audit/style-inventory.json plus a human summary on stdout.
//
//   node tools/audit/inventory.mjs [export.json] [--json <path>]
//
// Read-only with respect to the export and to src/. The inventory is the single
// source of the audit's numbers; the docs under docs/audit/ quote it.
//
// Classification rules (all evidence, no heuristics about intent):
//   remote          the style has url/updateUrl → installed from a URL, i.e.
//                   third-party UserCSS; its code lives in `sourceCode`
//   local           no url/updateUrl → authored in Stylus, code in sections
//   catalogued      the style declares UserCSS metadata (==UserStyle== / @var)
//
// Metrics are only computed for code that is plain CSS. A style installed from a
// URL with `@preprocessor less|stylus|uso` is reported with `analyzable: false`
// and its raw size instead of invented numbers.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import postcss from "postcss";

const ROOT = join(import.meta.dirname, "..", "..");
const args = process.argv.slice(2);
const flagValue = (flag) => {
  const i = args.indexOf(flag);
  return i === -1 ? null : (args[i + 1] ?? null);
};
const flagged = new Set([flagValue("--json"), flagValue("--markdown")].filter(Boolean));
const EXPORT = args.find((a) => !a.startsWith("--") && !flagged.has(a)) ?? "stylus-2026-12-11-12-58.json";
const JSON_OUT = flagValue("--json") ?? join(ROOT, "docs", "audit", "style-inventory.json");

const PALETTE_SOURCE = await readFile(join(ROOT, "src", "lib", "palette.less"), "utf8");
const FLAVORS = ["latte", "frappe", "macchiato", "mocha"];
const PALETTE = {}; // flavor -> token -> #hex
for (const flavor of FLAVORS) {
  const block = PALETTE_SOURCE.match(new RegExp(`@${flavor}:\\s*\\{([^}]+)\\}`));
  PALETTE[flavor] = Object.fromEntries(
    [...block[1].matchAll(/@([\w]+):\s*(#[0-9a-f]{6})/gi)].map(([, name, hex]) => [name, hex.toLowerCase()]),
  );
}
const MOCHA = PALETTE.mocha;
const TOKEN_OF_MOCHA_HEX = new Map(Object.entries(MOCHA).map(([name, hex]) => [hex, name]));
const FLAVOR_OF_HEX = new Map();
for (const flavor of FLAVORS) for (const hex of Object.values(PALETTE[flavor])) FLAVOR_OF_HEX.set(hex, flavor);

const rgb = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
const distance = (a, b) => {
  const [ar, ag, ab] = rgb(a);
  const [br, bg, bb] = rgb(b);
  return Math.round(Math.hypot(ar - br, ag - bg, ab - bb));
};
const nearestPalette = (hex) => {
  let best = { token: null, distance: Infinity };
  for (const [name, value] of Object.entries(MOCHA)) {
    const d = distance(hex, value);
    if (d < best.distance) best = { token: name, distance: d };
  }
  return best;
};

const raw = await readFile(join(ROOT, EXPORT), "utf8");
const sha256 = createHash("sha256").update(raw).digest("hex");
const parsed = JSON.parse(raw);
const settingsEntry = parsed.find((entry) => entry?.settings);
const styleEntries = parsed.filter((entry) => entry && typeof entry === "object" && "sections" in entry);

// --- per style ---------------------------------------------------------------

const arr = (value) => (Array.isArray(value) ? value : []);
const text = (value) => (typeof value === "string" ? value : "");

const CATPPUCCIN_PREFIX = /--(?:ctp|ctp-[\w-]+|catppuccin)[\w-]*/g;

function metrics(cssText, styleId) {
  const m = {
    bytes: cssText.length,
    rules: 0,
    declarations: 0,
    important: 0,
    importantPerRule: 0,
    selectors: 0,
    uniqueSelectors: 0,
    atRules: {},
    customProperties: 0,
    customPropertyPrefixes: {},
    hexColors: 0,
    uniqueHexColors: 0,
    catppuccinHits: 0,
    catppuccinTokens: [],
    flavorsSeen: [],
    nearPalette: [],
    offPaletteHexes: [],
    radiusDeclarations: 0,
    radiusZero: 0,
    fontFamilyDeclarations: 0,
    fontFamilies: [],
    fontFaceRules: 0,
    importRules: 0,
    externalUrls: [],
    universalSelectors: 0,
    hasSelectors: 0,
    classSubstringSelectors: 0,
    hashLikeClasses: [],
    displayNone: 0,
    outlineNone: 0,
    layoutDeclarations: 0,
    positionFixedAbsolute: 0,
    zIndexDeclarations: 0,
    parseError: null,
  };
  let root;
  try {
    root = postcss.parse(cssText);
  } catch (error) {
    m.parseError = error.message;
    return m;
  }
  const selectors = new Set();
  const hexes = new Set();
  const near = new Map();
  const hashLike = new Set();
  const fonts = new Set();
  const urls = new Set();
  const flavors = new Set();
  const tokens = new Set();

  root.walkRules((rule) => {
    m.rules += 1;
    selectors.add(rule.selector.replace(/\s+/g, " ").trim());
    if (/(^|[\s,])[*](?=[\s,{:.]|$)/.test(rule.selector)) m.universalSelectors += 1;
    if (/:has\(/.test(rule.selector)) m.hasSelectors += 1;
    if (/\[class[*^$|~]?=/.test(rule.selector)) m.classSubstringSelectors += 1;
    for (const match of rule.selector.matchAll(/\.([A-Za-z_-][\w-]*)/g)) {
      const cls = match[1];
      // Hashed/generated class names: a short prefix, then a digit-led token
      // (`.r-1roi411`), or a known framework prefix (`tiktok-…`, `css-…`).
      if (/^[a-z]{1,4}[-_]?[0-9][\w_-]{3,}$/i.test(cls) || /^(?:tiktok|tux|css|sc|jsx|svelte)-[0-9a-z]{3,}$/i.test(cls)) {
        hashLike.add(cls);
      }
    }
  });
  root.walkDecls((decl) => {
    m.declarations += 1;
    if (decl.important) m.important += 1;
    const prop = decl.prop;
    const value = decl.value.replace(/\s+/g, " ").trim();
    if (prop.startsWith("--")) {
      m.customProperties += 1;
      const prefix = prop.replace(/^--/, "").split("-").slice(0, 2).join("-");
      m.customPropertyPrefixes[prefix] = (m.customPropertyPrefixes[prefix] ?? 0) + 1;
    }
    for (const match of prop.matchAll(CATPPUCCIN_PREFIX)) tokens.add(match[0]);
    for (const match of value.matchAll(/#[0-9a-f]{3,8}\b/gi)) hexes.add(match[0].toLowerCase());
    if (prop === "border-radius" || /radius/i.test(prop)) {
      m.radiusDeclarations += 1;
      if (/^0(?:px)?$/.test(value)) m.radiusZero += 1;
    }
    if (prop === "font-family") {
      m.fontFamilyDeclarations += 1;
      fonts.add(value);
    }
    if (prop === "display" && value === "none") m.displayNone += 1;
    if (prop === "outline" && /^(none|0)\b/.test(value)) m.outlineNone += 1;
    if (/^(?:position)$/.test(prop) && /^(fixed|absolute)$/.test(value)) m.positionFixedAbsolute += 1;
    if (prop === "z-index") m.zIndexDeclarations += 1;
    if (/^(?:width|height|min-width|max-width|min-height|max-height|left|right|top|bottom|margin|padding|grid-template-columns)$/.test(prop)) {
      m.layoutDeclarations += 1;
    }
    for (const match of value.matchAll(/https?:\/\/[^\s"')]+/g)) urls.add(match[0]);
  });
  root.walkAtRules((atRule) => {
    const name = atRule.name.toLowerCase();
    m.atRules[name] = (m.atRules[name] ?? 0) + 1;
    if (name === "font-face") {
      m.fontFaceRules += 1;
      for (const match of atRule.toString().matchAll(/https?:\/\/[^\s"')]+/g)) urls.add(match[0]);
      for (const match of atRule.toString().matchAll(/font-family:\s*([^;]+)/g)) fonts.add(match[1].trim());
    }
    if (name === "import") {
      m.importRules += 1;
      for (const match of atRule.toString().matchAll(/https?:\/\/[^\s"')]+/g)) urls.add(match[0]);
    }
  });

  m.selectors = root.nodes.filter((n) => n.type === "rule").length;
  m.uniqueSelectors = selectors.size;
  m.hexColors = hexes.size;
  m.importRules = m.atRules.import ?? 0;
  m.importantPerRule = m.rules ? Number((m.important / m.rules).toFixed(1)) : 0;
  m.importantTextOccurrences = (cssText.match(/!important/g) ?? []).length;
  m.fontFamilies = [...fonts];
  m.externalUrls = [...urls];
  m.hashLikeClasses = [...hashLike].slice(0, 12);
  m.hashLikeClassCount = hashLike.size;
  m.offPaletteHexCount = 0;

  for (const hex of hexes) {
    // 3/4/8-digit values are counted as written; only 6-digit ones are compared
    // against the palette.
    if (!/^#[0-9a-f]{6}$/.test(hex)) continue;
    const flavor = FLAVOR_OF_HEX.get(hex);
    if (flavor) {
      flavors.add(flavor);
      if (flavor === "mocha") {
        m.catppuccinHits += 1;
        const token = TOKEN_OF_MOCHA_HEX.get(hex);
        if (token) near.set(token, (near.get(token) ?? 0) + 1);
      }
      continue;
    }
    const closest = nearestPalette(hex);
    if (closest.distance <= 24) near.set(`~${closest.token}(${closest.distance})`, (near.get(`~${closest.token}(${closest.distance})`) ?? 0) + 1);
    else m.offPaletteHexes.push(hex);
  }
  m.catppuccinTokens = [...tokens].sort();
  m.flavorsSeen = [...flavors].sort();
  m.paletteShades = Object.fromEntries([...near].sort());
  m.offPaletteHexCount = m.offPaletteHexes.length;
  m.offPaletteHexes = m.offPaletteHexes.slice(0, 20);
  return m;
}

const usercss = (entry) => (entry.usercssData && typeof entry.usercssData === "object" ? entry.usercssData : null);

function usercssVars(data) {
  // Stylus stores @var entries as an object keyed by variable name.
  const vars = data?.vars && typeof data.vars === "object" ? Object.values(data.vars) : [];
  return vars.map((v) => ({
    name: v.name ?? null,
    type: v.type ?? null,
    label: v.label ?? null,
    default: v.default ?? null,
    options: arr(v.options).map((o) => o?.name ?? o),
  }));
}

// Code installed from a URL states its scope inside the source (Stylus compiles
// the @-moz-document prelude itself), so the export's empty section scope says
// nothing about where such a style applies.
const DOCUMENT_RE = /@(?:-\w+-)?document\s+([^{]+)\{/g;
const SCOPE_FN_RE = /(url|url-prefix|domain|regexp)\s*\(\s*(["']?)([^"')]+)\2\s*\)/g;
function scopeFromSource(source) {
  const domains = new Set();
  const urlPrefixes = new Set();
  const regexps = new Set();
  const urls = new Set();
  for (const block of source.matchAll(DOCUMENT_RE)) {
    for (const fn of block[1].matchAll(SCOPE_FN_RE)) {
      const [, kind, , value] = fn;
      if (kind === "domain") domains.add(value);
      else if (kind === "url-prefix") urlPrefixes.add(value);
      else if (kind === "url") urls.add(value);
      else regexps.add(value);
    }
  }
  return { domains: [...domains], urlPrefixes: [...urlPrefixes], regexps: [...regexps], urls: [...urls] };
}

const LICENSE_RE = /\b(MIT|Apache-2\.0|Apache 2\.0|GPL-3\.0|GPLv3|CC0-1\.0|CC-BY-SA-4\.0|CC-BY-4\.0|MPL-2\.0|unlicense|OFL-1\.1|BSD-3-Clause)\b/i;
const ATTRIBUTION_RE = /(?:@license|license:|credit|author|based on|derived from|thanks to|originally)/i;

const styles = styleEntries
  .map((entry) => {
    const sections = arr(entry.sections);
    const sectionCode = sections.map((s) => text(s.code)).join("\n");
    const sourceCode = text(entry.sourceCode);
    const data = usercss(entry);
    const preprocessor = text(data?.preprocessor) || (/(@preprocessor\s+\w+)/.exec(sourceCode)?.[1]?.split(/\s+/)[1] ?? "");
    const scope = sections.map((section, index) => ({
      index,
      domains: arr(section.domains),
      urlPrefixes: arr(section.urlPrefixes),
      regexps: arr(section.regexps),
      url: text(section.url) || null,
      excludeDomains: arr(section.excludeDomains),
      excludeUrlPrefixes: arr(section.excludeUrlPrefixes),
      codeBytes: text(section.code).length,
    }));
    const remote = Boolean(entry.url || entry.updateUrl);
    const metadataText = sourceCode + "\n" + sectionCode;
    const analysable = !remote || !preprocessor || preprocessor === "default" || preprocessor === "css";
    const effective = remote ? sourceCode : sectionCode;
    const fromSource = remote ? scopeFromSource(sourceCode) : { domains: [], urlPrefixes: [], regexps: [], urls: [] };
    const sectionScope = {
      domains: [...new Set(scope.flatMap((s) => s.domains))],
      urlPrefixes: [...new Set(scope.flatMap((s) => s.urlPrefixes))],
      regexps: [...new Set(scope.flatMap((s) => s.regexps))],
      urls: [...new Set(scope.map((s) => s.url).filter(Boolean))],
    };
    return {
      id: entry.id,
      name: entry.name ?? "",
      enabled: Boolean(entry.enabled),
      order: entry.order ?? null,
      author: text(data?.author) || text(entry.author) || null,
      description: text(data?.description) || text(entry.description) || null,
      installDate: entry.installDate ?? null,
      updateDate: entry.updateDate ?? null,
      origin: remote ? "remote" : "local",
      url: entry.url ?? null,
      updateUrl: entry.updateUrl ?? null,
      installationUrl: entry.installationUrl ?? null,
      usercss: {
        present: Boolean(data),
        name: data?.name ?? null,
        namespace: data?.namespace ?? null,
        version: data?.version ?? null,
        license: data?.license ?? null,
        author: data?.author ?? null,
        homepageURL: data?.homepageURL ?? null,
        supportURL: data?.supportURL ?? null,
        preprocessor: preprocessor || null,
        vars: usercssVars(data),
      },
      declaresMetadataBlock: /==UserStyle==/.test(metadataText),
      licenseStringFound: LICENSE_RE.exec(metadataText)?.[0] ?? null,
      attributionCommentFound: ATTRIBUTION_RE.test(metadataText.slice(0, 4000)),
      scope,
      scopeSource: fromSource.domains.length || fromSource.urlPrefixes.length || fromSource.regexps.length ? "source" : "sections",
      scopeSummary: {
        domains: [...new Set([...sectionScope.domains, ...fromSource.domains])],
        urlPrefixes: [...new Set([...sectionScope.urlPrefixes, ...fromSource.urlPrefixes])],
        regexps: [...new Set([...sectionScope.regexps, ...fromSource.regexps])],
        urls: [...new Set([...sectionScope.urls, ...fromSource.urls])],
        unscopedSections: scope
          .filter((s) => !s.domains.length && !s.urlPrefixes.length && !s.regexps.length && !s.url && !remote)
          .map((s) => s.index),
      },
      code: {
        sectionsBytes: sectionCode.length,
        sourceCodeBytes: sourceCode.length,
        effectiveBytes: effective.length,
        kib: Number((effective.length / 1024).toFixed(1)),
        analyzed: analysable,
        reason: analysable ? null : `source is ${preprocessor}-preprocessed UserCSS; not parsed as CSS`,
      },
      metrics: analysable ? metrics(effective, entry.id) : null,
    };
  })
  .sort((a, b) => a.id - b.id);

// --- duplicates --------------------------------------------------------------

const normalisedLines = (style) => {
  const css = style.origin === "remote" ? "" : style.code.sectionsBytes > 0 ? styleUnparsed(style) : "";
  return new Set(
    css
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("/*") && !line.startsWith("*") && !line.startsWith("//")),
  );
};
// `normalisedLines` needs the raw text, which the mapping above does not keep;
// keep a small side table instead of re-reading the export.
const rawText = new Map(styleEntries.map((e) => [e.id, arr(e.sections).map((s) => text(s.code)).join("\n")]));
function styleUnparsed(style) {
  return rawText.get(style.id) ?? "";
}

const jaccard = (a, b) => {
  let shared = 0;
  for (const value of a) if (b.has(value)) shared += 1;
  return shared / (a.size + b.size - shared || 1);
};

const declSignatures = new Map();
for (const style of styles) {
  if (!style.metrics) continue;
  const source = style.origin === "remote" ? "" : styleUnparsed(style);
  const set = new Set();
  try {
    postcss.parse(source).walkDecls((decl) => set.add(`${decl.prop}: ${decl.value.replace(/\s+/g, " ").trim()}${decl.important ? " !important" : ""}`));
  } catch {
    /* ignore: reported per style */
  }
  declSignatures.set(style.id, set);
}

const localStyles = styles.filter((s) => s.origin === "local" && s.code.sectionsBytes > 0);
const duplicates = [];
for (let i = 0; i < localStyles.length; i += 1) {
  for (let j = i + 1; j < localStyles.length; j += 1) {
    const a = localStyles[i];
    const b = localStyles[j];
    const lines = jaccard(normalisedLines(a), normalisedLines(b));
    const decls = jaccard(declSignatures.get(a.id) ?? new Set(), declSignatures.get(b.id) ?? new Set());
    if (Math.max(lines, decls) >= 0.45) {
      duplicates.push({
        a: a.id,
        b: b.id,
        lineSimilarity: Number(lines.toFixed(2)),
        declarationSimilarity: Number(decls.toFixed(2)),
        sharedScope: a.scopeSummary.domains.filter((d) => b.scopeSummary.domains.includes(d)),
        bytes: a.code.sectionsBytes + b.code.sectionsBytes,
      });
    }
  }
}
duplicates.sort((x, y) => Math.max(y.lineSimilarity, y.declarationSimilarity) - Math.max(x.lineSimilarity, x.declarationSimilarity));

// --- scopes and conflicts ----------------------------------------------------

const scopeIndex = new Map(); // scope token -> ids
const addScope = (token, id) => scopeIndex.set(token, [...new Set([...(scopeIndex.get(token) ?? []), id])]);
for (const style of styles) {
  for (const domain of style.scopeSummary.domains) addScope(domain, style.id);
  for (const prefix of style.scopeSummary.urlPrefixes) addScope(prefix, style.id);
  for (const regexp of style.scopeSummary.regexps) addScope(`re:${regexp}`, style.id);
}

const declIndex = new Map(); // `${selector}|${prop}` -> [{id, value}]
for (const style of styles) {
  if (!style.metrics || style.origin === "remote") continue;
  const source = styleUnparsed(style);
  try {
    postcss.parse(source).walkRules((rule) => {
      const selector = rule.selector.replace(/\s+/g, " ").trim();
      rule.each((node) => {
        if (node.type !== "decl") return;
        const key = `${selector}|${node.prop}`;
        const entry = { id: style.id, value: `${node.value.replace(/\s+/g, " ").trim()}${node.important ? " !important" : ""}` };
        declIndex.set(key, [...(declIndex.get(key) ?? []), entry]);
      });
    });
  } catch {
    /* ignore */
  }
}

const conflicts = [];
for (const [key, entries] of declIndex) {
  const byValue = new Map();
  for (const entry of entries) byValue.set(entry.value, [...new Set([...(byValue.get(entry.value) ?? []), entry.id])]);
  if (byValue.size < 2) continue;
  const ids = [...new Set(entries.map((e) => e.id))];
  if (ids.length < 2) continue;
  // Only a conflict when every participating style can apply to one common
  // domain; two styles that never meet cannot fight over a declaration.
  const participants = styles.filter((s) => ids.includes(s.id));
  const shared = [...participants[0].scopeSummary.domains].filter((domain) =>
    participants.every((s) => s.scopeSummary.domains.includes(domain)),
  );
  if (!shared.length) continue;
  const [selector, prop] = key.split(/\|(?=[^|]*$)/);
  conflicts.push({
    selector,
    property: prop,
    ids,
    sharedDomains: shared,
    values: [...byValue].map(([value, who]) => ({ value, ids: who })).slice(0, 4),
  });
}
conflicts.sort((a, b) => b.ids.length - a.ids.length || a.property.localeCompare(b.property));

const scopeConflicts = new Map();
for (const conflict of conflicts) {
  const key = conflict.ids.join("+");
  const bucket = scopeConflicts.get(key) ?? { styles: conflict.ids, declarations: 0, examples: [] };
  bucket.declarations += 1;
  if (bucket.examples.length < 8) bucket.examples.push({ selector: conflict.selector.slice(0, 160), property: conflict.property, values: conflict.values });
  scopeConflicts.set(key, bucket);
}

// --- summary -----------------------------------------------------------------

const totals = {
  entries: parsed.length,
  styles: styles.length,
  enabled: styles.filter((s) => s.enabled).length,
  disabled: styles.filter((s) => !s.enabled).length,
  local: styles.filter((s) => s.origin === "local").length,
  remote: styles.filter((s) => s.origin === "remote").length,
  withCode: styles.filter((s) => s.code.effectiveBytes > 0).length,
  withConfig: styles.filter((s) => s.usercss.vars.length > 0).length,
  withMetadataBlock: styles.filter((s) => s.declaresMetadataBlock).length,
  withLicense: styles.filter((s) => s.usercss.license).length,
  withFontFamily: styles.filter((s) => (s.metrics?.fontFamilyDeclarations ?? 0) > 0).length,
  analyzable: styles.filter((s) => s.metrics).length,
  codeKib: Number((styles.reduce((sum, s) => sum + s.code.effectiveBytes, 0) / 1024).toFixed(1)),
  sectionCodeKib: Number((styles.reduce((sum, s) => sum + s.code.sectionsBytes, 0) / 1024).toFixed(1)),
  sourceCodeKib: Number((styles.reduce((sum, s) => sum + s.code.sourceCodeBytes, 0) / 1024).toFixed(1)),
  important: styles.reduce((sum, s) => sum + (s.metrics?.important ?? 0), 0),
  importantTextOccurrences: styles.reduce((sum, s) => sum + (s.metrics?.importantTextOccurrences ?? 0), 0),
  fontFaceRules: styles.reduce((sum, s) => sum + (s.metrics?.atRules?.["font-face"] ?? 0), 0),
  importRules: styles.reduce((sum, s) => sum + (s.metrics?.atRules?.import ?? 0), 0),
  unscopedSections: styles.reduce((sum, s) => sum + s.scopeSummary.unscopedSections.length, 0),
  stylesWithoutScope: styles.filter(
    (s) => !s.scopeSummary.domains.length && !s.scopeSummary.urlPrefixes.length && !s.scopeSummary.regexps.length && !s.scopeSummary.urls.length,
  ).map((s) => s.id),
};

const fontFamilies = [...new Set(styles.flatMap((s) => s.metrics?.fontFamilies ?? []))].sort();
const externalHosts = [...new Set(styles.flatMap((s) => s.metrics?.externalUrls ?? []).map((u) => {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
}))].sort();

const inventory = {
  source: { file: EXPORT, sha256, exportStyles: styleEntries.length, settingsEntry: Boolean(settingsEntry) },
  settings: settingsEntry?.settings
    ? Object.fromEntries(
        Object.entries(settingsEntry.settings).filter(([k]) =>
          /^(disableAll|exposeIframes|patchCsp|styleViaASS|styleViaXhr|urlInstaller|schemeSwitcher\.enabled|show-badge|newStyleAsUsercss)$/.test(k),
        ),
      )
    : {},
  totals,
  palette: {
    flavors: Object.keys(PALETTE),
    tokens: Object.keys(MOCHA).length,
    stylesUsingMochaValues: styles.filter((s) => (s.metrics?.catppuccinHits ?? 0) > 0).map((s) => s.id),
    stylesUsingOtherFlavorValues: styles.filter((s) => (s.metrics?.flavorsSeen ?? []).some((f) => f !== "mocha")).map((s) => s.id),
  },
  fontFamilies,
  externalHosts,
  styles,
  duplicates,
  scopes: {
    byDomain: [...scopeIndex].filter(([token]) => !token.startsWith("re:")).sort(([a], [b]) => a.localeCompare(b)),
    byRegexp: [...scopeIndex].filter(([token]) => token.startsWith("re:")).sort(([a], [b]) => a.localeCompare(b)),
    unscoped: styles.filter((s) => !s.scopeSummary.domains.length && !s.scopeSummary.urlPrefixes.length && !s.scopeSummary.regexps.length).map((s) => s.id),
  },
  conflicts: {
    total: conflicts.length,
    byPattern: [...scopeConflicts].map(([key, value]) => ({ key, ...value })).sort((a, b) => b.declarations - a.declarations),
    sample: conflicts.slice(0, 40),
  },
};

await mkdir(dirname(JSON_OUT), { recursive: true });
await writeFile(JSON_OUT, JSON.stringify(inventory, null, 2) + "\n");

// --- markdown fragments (docs/audit quotes these instead of retyping numbers) --

const scopeText = (style) => {
  const parts = [];
  if (style.scopeSummary.domains.length) parts.push(style.scopeSummary.domains.join(", "));
  if (style.scopeSummary.urlPrefixes.length) parts.push(`${style.scopeSummary.urlPrefixes.length} url-prefix(es)`);
  if (style.scopeSummary.regexps.length) parts.push(`${style.scopeSummary.regexps.length} regexp(s)`);
  if (!parts.length) parts.push("**none**");
  return style.scopeSource === "source" ? `${parts.join("; ")} *(from source)*` : parts.join("; ");
};

const markdown = {
  accounting: () => {
    const rows = styles.map((s) => {
      const m = s.metrics;
      return [
        s.id,
        s.name.replace(/\|/g, "\\|"),
        s.enabled ? "yes" : "no",
        s.origin,
        scopeText(s),
        s.code.kib,
        m?.rules ?? "—",
        m?.declarations ?? "—",
        m?.important ?? "—",
        m ? "plain CSS" : `source only (${s.usercss.preprocessor})`,
      ];
    });
    return toTable(["id", "name", "on", "origin", "scope", "KiB", "rules", "decls", "!imp", "code"], rows);
  },
  duplicates: () =>
    toTable(
      ["a", "b", "line sim.", "decl sim.", "shared scope", "KiB"],
      duplicates.map((d) => [d.a, d.b, d.lineSimilarity, d.declarationSimilarity, d.sharedScope.join(", ") || "— (see notes)", (d.bytes / 1024).toFixed(1)]),
    ),
  conflicts: () =>
    toTable(
      ["styles", "conflicting declarations", "example selector", "property"],
      inventory.conflicts.byPattern.map((p) => [
        p.styles.join(" + "),
        p.declarations,
        `\`${(p.examples[0]?.selector ?? "").slice(0, 70)}\``,
        p.examples[0]?.property ?? "",
      ]),
    ),
  risks: () =>
    toTable(
      ["id", "on", "!important", "!imp/rule", "rules", "`[class*=]`", "`:has()`", "hash-like classes", "`*`", "display:none", "outline:none"],
      styles
        .filter((s) => s.metrics)
        .sort((a, b) => b.metrics.important - a.metrics.important)
        .map((s) => [
          s.id,
          s.enabled ? "yes" : "no",
          s.metrics.important,
          s.metrics.importantPerRule,
          s.metrics.rules,
          s.metrics.classSubstringSelectors,
          s.metrics.hasSelectors,
          s.metrics.hashLikeClassCount,
          s.metrics.universalSelectors,
          s.metrics.displayNone,
          s.metrics.outlineNone,
        ]),
    ),
  scopes: () =>
    [
      toTable(
        ["scope", "styles"],
        inventory.scopes.byDomain.map(([token, ids]) => [token, ids.join(", ")]),
      ),
      "",
      "regexp scopes:",
      "",
      toTable(["regexp", "styles"], inventory.scopes.byRegexp.map(([token, ids]) => [`\`${token.replace(/^re:/, "")}\``, ids.join(", ")])),
      "",
      "sections without any scope (they apply to every page):",
      "",
      toTable(
        ["style", "section", "bytes", "enabled", "name"],
        styles
          .filter((s) => s.scopeSummary.unscopedSections.length)
          .flatMap((s) => s.scopeSummary.unscopedSections.map((index) => [s.id, index, s.scope[index].codeBytes, s.enabled ? "yes" : "no", s.name.replace(/\|/g, "\\|")])),
      ),
    ].join("\n"),
  palette: () =>
    toTable(
      ["id", "name", "Mocha hexes", "distinct hex", "off-palette", "`--ctp-*`", "flavors seen"],
      styles.map((s) => [
        s.id,
        s.name.replace(/\|/g, "\\|").slice(0, 40),
        s.metrics?.catppuccinHits ?? "—",
        s.metrics?.hexColors ?? "—",
        s.metrics?.offPaletteHexCount ?? "—",
        (s.metrics?.catppuccinTokens.length ?? 0) > 0 ? "yes" : "no",
        (s.metrics?.flavorsSeen ?? []).join(", ") || "—",
      ]),
    ),
};

function toTable(header, rows) {
  const widths = header.map((h, i) => Math.max(String(h).length, ...rows.map((r) => String(r[i] ?? "").length)));
  const line = (cells) => `| ${cells.map((c, i) => String(c ?? "").padEnd(widths[i])).join(" | ")} |`;
  return [line(header), `| ${widths.map((w) => "-".repeat(w)).join(" | ")} |`, ...rows.map(line)].join("\n");
}

const md = args.includes("--markdown") ? markdown[args[args.indexOf("--markdown") + 1]] : null;
if (md) {
  console.log(md());
  process.exit(0);
}

const pad = (v, w) => String(v).padStart(w);
console.log(`export ${EXPORT}  sha256 ${sha256.slice(0, 12)}…`);
console.log(
  `${totals.styles} styles (${totals.enabled} enabled), ${totals.local} local / ${totals.remote} remote, ` +
    `${totals.codeKib} KiB, ${totals.important} !important, ${totals.unscopedSections} unscoped sections, ${totals.withConfig} with @var`,
);
console.log("\nid  on  KiB   rules  decls  !imp  *sel  :has  radius  font  hex  ctp  hash  none  offPal  face  import  name");
for (const s of styles) {
  const m = s.metrics;
  console.log(
    `${pad(s.id, 3)} ${pad(s.enabled ? "y" : "n", 2)} ${pad(s.code.kib, 6)} ${pad(m?.rules ?? "-", 6)} ${pad(m?.declarations ?? "-", 6)} ` +
      `${pad(m?.important ?? "-", 5)} ${pad(m?.universalSelectors ?? "-", 5)} ${pad(m?.hasSelectors ?? "-", 5)} ${pad(m?.radiusDeclarations ?? "-", 7)} ` +
      `${pad(m?.fontFamilyDeclarations ?? "-", 5)} ${pad(m?.hexColors ?? "-", 4)} ${pad(m?.catppuccinHits ?? "-", 4)} ${pad(m?.hashLikeClassCount ?? "-", 5)} ` +
      `${pad(m?.displayNone ?? "-", 5)} ${pad(m?.offPaletteHexCount ?? "-", 6)} ${pad(m?.atRules?.["font-face"] ?? "-", 4)} ${pad(m?.atRules?.import ?? "-", 5)}  ${s.name.slice(0, 40)}${s.origin === "remote" ? "  [remote]" : ""}`,
  );
}
console.log(`\nwrote ${JSON_OUT.replace(ROOT + "/", "")}`);
