// The shared palette view used by the fidelity check and by the audit tools.
//
// A port must compare equal to a baseline that reached the same colour through
// its own copy of the palette (`--ctp-base`, `--rd-mantle`, `--xm-surface0`, …)
// and to a baseline that used the modern colour syntax Less re-serialises. This
// module is the single place that decides what "the same declaration" means, so
// `build/check.mjs` (fidelity) and `tools/audit/*.mjs` (dispositions) cannot
// drift apart.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import postcss from "postcss";

const ROOT = join(import.meta.dirname, "..", "..");

const LIB = await readFile(join(ROOT, "src", "lib", "palette.less"), "utf8");
export const MOCHA = Object.fromEntries(
  [...LIB.match(/@mocha:\s*\{([^}]+)\}/)[1].matchAll(/@([\w]+):\s*(#[0-9a-f]{6})/g)].map(([, name, hex]) => [
    name,
    hex.toLowerCase(),
  ]),
);
if (Object.keys(MOCHA).length !== 26) throw new Error("could not read the 26 Mocha palette values from src/lib");

// Prefixes a baseline style used for its own copy of the shared palette. `ttm` is
// TikTok's (`--ttm-base`, …), `rd`/`ctp`/`cm` Reddit's and senglish.net's, `ced`
// dictionary.cambridge.org's (`--ced-base`, …), `xm` x.com's (`--xm-surface0`, …).
export const PALETTE_COPY_PREFIXES = ["rd", "ctp", "cm", "ttm", "ced", "xm"];
export const PALETTE_COPY_RE = new RegExp(`--(?:${PALETTE_COPY_PREFIXES.join("|")})-([\\w-]+)`);

// Names a baseline used for a palette colour without being one itself.
// `mid` is a hand-mixed grey (`#202032`, x.com's and TikTok's) the normalization
// below already folds into @surface0; `focus` is x.com's alias of Lavender.
export const PALETTE_ALIAS = { focus: "lavender", "comment-hover": "#232337", mid: "surface0" };
export const paletteValue = (name) => MOCHA[name] ?? MOCHA[PALETTE_ALIAS[name]] ?? PALETTE_ALIAS[name];

// The per-style palette copies (`--rd-base`, `--ctp-mauve`, …) become their Mocha
// colour, so a port that writes `@base` compares equal to a baseline that wrote
// `var(--rd-base)`.
export const resolvePaletteVars = (css) => {
  let out = css;
  // Two passes so an alias of an alias (`--cm-focus: var(--cm-lavender)`) resolves.
  for (let i = 0; i < 2; i += 1) {
    out = out.replace(new RegExp(`var\\(${PALETTE_COPY_RE.source}\\)`, "g"), (all, name) => paletteValue(name) ?? all);
  }
  return out;
};

export const normalizeValue = (value) =>
  value
    .replace(/\d+\.\d+/g, (n) => String(Number.parseFloat(n)))
    .replace(/\s+/g, " ")
    .trim();

export const declarations = (css) => {
  const set = new Set();
  postcss.parse(resolvePaletteVars(css)).walkDecls((decl) => {
    set.add(`${decl.prop}: ${normalizeValue(decl.value)}${decl.important ? " !important" : ""}`);
  });
  return set;
};

export const propertiesOf = (decls) => new Set([...decls].map((d) => d.slice(0, d.indexOf(":"))));

export const PROP = (text) => text.slice(0, text.indexOf(":"));

// Same information, keyed by selector group + property, so a merge can compare
// "what did each style say about this selector's property" instead of only
// "does this declaration exist somewhere".
// `resolve: false` keeps a baseline's own palette-copy variables
// (`var(--xm-mantle)`), which is how the migration audit counts a style's keys: two
// styles that reach the same colour through different spellings then count as two
// keys, and the disposition has to say so.
export function declarationIndex(css, { resolve = true } = {}) {
  const index = new Map();
  postcss.parse(resolve ? resolvePaletteVars(css) : css).walkRules((rule) => {
    const decls = [];
    rule.each((node) => {
      if (node.type === "decl") decls.push(`${node.prop}: ${normalizeValue(node.value)}${node.important ? " !important" : ""}`);
    });
    for (const selector of rule.selectors.map((s) => s.replace(/\s+/g, " ").trim())) {
      for (const decl of decls) {
        const key = `${selector}|${PROP(decl)}`;
        if (!index.has(key)) index.set(key, new Set());
        index.get(key).add(decl);
      }
    }
  });
  return index;
}

// A baseline declaration that only copied a palette colour into a private custom
// property. The port replaces those with the shared palette, so losing them is
// the point of the collection; every other loss needs a reason.
export function paletteCopy(text) {
  const m = text.match(new RegExp(`^${PALETTE_COPY_RE.source}: (#[0-9a-f]{6})( !important)?$`, "i"));
  return Boolean(m) && paletteValue(m[1]) === m[2];
}

// Value-only normalizations applied to a baseline before a diff, so the checks
// stay silent about the changes the ports document as deliberate. Fidelity is
// compared on the default flavor, so these are the Mocha values.
export const BASELINE_NORMALIZE = [
  [/#202032/g, "#313244"], // hand-mixed grey, not part of the official palette
  [/#262637/g, "#313244"],
];

// Less re-serialises a modern colour function (`rgb(17 17 27 / 85%)`) into its
// legacy form (`rgba(17, 17, 27, 0.85)`), so a baseline that uses the modern
// syntax has to be compared in the form a port's compiled output takes.
export const LEGACY_COLOUR = [
  [/\brgba?\(\s*(\d+)\s+(\d+)\s+(\d+)\s*\/\s*([\d.]+)%\s*\)/g, (all, r, g, b, a) => `rgba(${r}, ${g}, ${b}, ${Number(a) / 100})`],
  [/\bhsla?\(\s*([\d.]+)(?:deg)?\s+([\d.]+)%\s+([\d.]+)%\s*\/\s*([\d.]+)%\s*\)/g, (all, h, s2, l, a) => `hsla(${h}, ${s2}%, ${l}%, ${Number(a) / 100})`],
];

export const normalizeBaseline = (css) => {
  let out = css;
  for (const [pattern, replacement] of BASELINE_NORMALIZE) out = out.replace(pattern, replacement);
  for (const [pattern, replacement] of LEGACY_COLOUR) out = out.replace(pattern, replacement);
  return out;
};

// A baseline's declaration text -> the text the same declaration takes once its
// palette copy and modern colour syntax are resolved. An audit that reports "what
// the port did with this declaration" needs both sides of that mapping.
export function declarationResolution(css) {
  const map = new Map();
  postcss.parse(css).walkDecls((decl) => {
    const important = decl.important ? " !important" : "";
    const raw = `${decl.prop}: ${normalizeValue(decl.value)}${important}`;
    const resolved = `${decl.prop}: ${normalizeValue(resolvePaletteVars(normalizeBaseline(decl.value)))}${important}`;
    map.set(raw, resolved);
  });
  return map;
}
