// Machine-readable disposition of every declaration the four x.com baseline styles
// carry: for each id, what the shipped adapter does with each
// `(selector, property)` key, why, and which class of difference it is.
//
//   node tools/audit/x-consolidation.mjs           # verify docs/audit/x-consolidation.json is current
//   node tools/audit/x-consolidation.mjs --write   # refresh it
//
// The reference is id 74 (the shipped baseline of the previous port); the subject
// of the review is id 81, whose 1,202 keys absent from 74 are the ones
// docs/design/decisions/0012-x-consolidation.md reviews. Ids 34 and 62 are
// dispositioned the same way.
//
// Every key gets exactly one class (the taxonomy of the batch: native design
// token, component override, duplicate, cascade conflict, obsolete selector,
// layout modification, missing functionality, unverified declaration) and exactly
// one outcome (what the adapter carries in its place). The tool fails when a key
// has no class, when a rule matches nothing, or when an `adapted` outcome has no
// documented decision — so the JSON cannot silently go stale.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "../../build/build.mjs";
import { selectionsFromArtifact, compileArtifact, unwrapDocument } from "../lib/adapter.mjs";
import { declarationIndex, declarationResolution, declarations, normalizeBaseline, paletteCopy, PROP } from "../lib/palette.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const EXPORT = "stylus-2026-12-11-12-58.json";
const OUT = join(ROOT, "docs", "audit", "x-consolidation.json");
const META = join(ROOT, "src", "sites", "x.com", "meta.json");
const REFERENCE = 74;
const IDS = [34, 62, 74, 81];
const WRITE = process.argv.includes("--write");

// --- the taxonomy ------------------------------------------------------------
// One rule per class of difference. A rule owns the keys whose selector and
// property match; every additional or conflicting key of every id has to match
// exactly one, which is what makes "all meaningful differences reviewed" checkable
// instead of claimed.
// Order matters: the first matching rule owns the key.
const RULES = [
  {
    id: "radius-token",
    class: "square-policy",
    selectors: /^(:root|html|body|body \*)$/,
    properties: /^--x-radius-m$/,
    reason: "X's own radius token, zeroed through #lib.square-tokens() (switch-guarded) so the utility classes that read it are square even where a selector of ours does not match",
    evidence: "docs/design/square-ui.md route 1; id 81 section 02",
  },
  {
    id: "token-native",
    class: "native-design-token",
    selectors: /^(:root|html|body|body \*)$/,
    properties: /^--(x|tw|color)-/,
    reason: "a variable of X's own token layers (--x-* semantic/primitives/ramps, the Jetfuel --color-* triplets, the Tailwind --tw-* ring and shadow). The adapter maps each by role from the palette; the tint families keep their palette hue so a like stays red and a repost green",
    evidence: "id 81 header (303 --x-* variables, 213 theme-dependent) + the live values its author read; the mapping is in src/sites/x.com/style.less section 01",
  },
  {
    id: "palette-copy-name",
    class: "duplicate-palette-copy",
    selectors: /^(:root|html|body|body \*)$/,
    properties: /^--xm-/,
    reason: "the baseline's own copy of the palette under its private names (--xm-base, --xm-surface0, …). The adapter re-declares the names its rules use, with the shared tokens as values, so one flavor variable reaches the whole style",
    evidence: "src/sites/x.com/style.less, the --xm-* block after section 01; tools/lib/palette.mjs resolves the same names when it compares a baseline with a port",
  },
  {
    id: "scheme",
    class: "color-scheme-policy",
    selectors: /./,
    properties: /^color-scheme$/,
    reason: "the baseline pinned color-scheme to dark; the adapter lets the shared engine set it from the flavor (#lib.scheme()), so latte gets a light browser chrome and mocha a dark one",
    evidence: "docs/design/decisions/0007-palette-engine.md; ids 74/81 both declared `color-scheme: dark !important`",
  },
  {
    id: "canvas",
    class: "component-override",
    selectors: /^(html|body|#react-root)$/,
    properties: /^(background-color|color|scrollbar-color)$/,
    reason: "the page canvas, ink and scrollbar: the adapter declares them on html/body from @base/@text/@mantle, which is what every baseline did (ids 74/81 with !important, id 34 without)",
    evidence: "src/sites/x.com/style.less, the html/body rule before section 01 and section 2.1",
  },
  {
    id: "inputs",
    class: "component-override",
    selectors: /^(input|textarea|select|\[role="textbox"\]|\[contenteditable\])/,
    properties: /^(background-color|color|caret-color|outline|outline-offset|opacity)$/,
    reason: "the input group (login fields, composer, DM box): only the ink, the caret and the focus outline are set; the background stays transparent because the wrapper paints it",
    evidence: "id 81 section 03.1, measured on x.com/i/flow/login (2 inputs, 1 dialog)",
  },
  {
    id: "placeholder",
    class: "component-override",
    selectors: /::placeholder$/,
    properties: /^(color|opacity)$/,
    reason: "placeholders keep their own colour (Subtext0) and are forced opaque, because browsers fade them and the faded step is unreadable on the dark canvas",
    evidence: "id 81 section 03.1",
  },
  {
    id: "overlays",
    class: "component-override",
    selectors: /^(:root:root )?(\[role="(dialog|alertdialog|menu|listbox|tooltip)"\]|\[data-testid="(Dropdown|sheetDialog)"\]|\[class\*="xds-)/,
    properties: /^(background-color|color|box-shadow|border-color)$/,
    reason: "dialogs, alert dialogs, menus, list boxes, tooltips and the XDS modal/sheet classes. Escalated to (0,2,0) because X's login flow paints these with a literal #fff through one utility class: one class with !important would beat a plain [role=dialog]",
    evidence: "id 81 section 03.2 (XDS `.group/xds-modal` + `.bg-modal` measured with a literal background)",
  },
  {
    id: "overlay-states",
    class: "component-override",
    selectors: /^\[role="(menuitem|option|tooltip)"\]/,
    properties: /^(background-color|color)$/,
    reason: "menu item / option hover and selection: a translucent wash over whatever surface the popup is on (fade(@text, 8%)), which is the same token --x-hover-subtle feeds",
    evidence: "id 81 sections 03.2/03.3",
  },
  {
    id: "x-components",
    class: "component-override",
    selectors: /^(?!\[data-testid\^="UserAvatar-Container"\])(\[data-testid|form\[role="search"\]|header\[role="banner"\]|main\[role="main"\]|article\[|\[role="tablist"\]|\.public-DraftEditor|\[role="progressbar"\]|div:has|body:has)/,
    properties: /./,
    reason: "the page-level overrides of the previous port (ids 74/62): the components X's token layer does not reach — the search box, the composer, the post text, the timeline rows, the side columns, the action buttons, the tab strip, the media viewer, the progress track. Colours and border colours only; no rule sets a size, a position or an overflow",
    evidence: "src/sites/x.com/style.less section 02 (transcribed from ids 74/62, which measured them on the live app)",
  },
  {
    id: "inline-style-matchers",
    class: "component-override",
    selectors: /^\[style\*=/,
    properties: /./,
    reason: "X paints many elements through the `style` attribute with its own themes' raw rgb values, so these are matched by value instead of by a hashed class. Id 62's variant painted a mauve background behind text-only elements; id 74's fix (colour only) is what the adapter carries",
    evidence: "ids 74 section 12x (v3.2.0 FIX-B) and 62's five extra keys (docs/audit/x-consolidation.json)",
  },
  {
    id: "atomic-classes",
    class: "component-override",
    selectors: /^\.r-/,
    properties: /./,
    reason: "the atomic `r-*` classes the app still emitted when the baseline was written. `.r-16y2uox` is flex-grow and is deliberately not matched",
    evidence: "id 74 section 14x (cross-checked against a userscript and a notebook scrape by the baseline author)",
  },
  {
    id: "avatar-radius",
    class: "square-policy",
    selectors: /^\[data-testid\^="UserAvatar-Container"\]/,
    properties: /^border-radius$/,
    reason: "id 62 kept avatars and progress rings round. The square policy of the winning baseline (and of the collection) squares every box; the images keep their pixels, only the clipping box changes, and the squareUI switch governs it",
    evidence: "docs/design/square-ui.md; id 62's five extra keys",
  },
  {
    id: "component-radius",
    class: "square-policy",
    selectors: /^(?!(\*|:root:root|::-webkit))/,
    properties: /^border-radius$/,
    reason: "a radius declaration for a named component (the lists in ids 62 and 74). The shared engine's reset covers every element and pseudo-element, so no per-component list is carried and the squareUI switch governs all of it",
    evidence: "docs/design/square-ui.md; #lib.square-hard() in src/sites/x.com/style.less section 04",
  },
  {
    id: "states",
    class: "component-override",
    selectors: /^(\[role="(button|tab|separator)"\]|\[disabled\]|button|hr|::selection|:where|:focus-visible)/,
    properties: /^(color|border-color|background-color|outline|outline-color|outline-offset|background)$/,
    reason: "the states that do not depend on X's own class names: disabled controls (ink only, never opacity), the keyboard focus ring, the text selection tint and the separators",
    evidence: "id 81 sections 03.3-03.4",
  },
  {
    id: "scrollbars",
    class: "component-override",
    selectors: /^(::-webkit-scrollbar|html$)/,
    properties: /^(background-color|scrollbar-color)$/,
    reason: "scrollbars: colour only. No width or height is set, because a width on ::-webkit-scrollbar changes the content box of every scroll container and breaks X's virtualised timeline",
    evidence: "id 81 section 03.5",
  },
  {
    id: "control-accent",
    class: "component-override",
    selectors: /^input\[type="(checkbox|radio)"\]$/,
    properties: /^accent-color$/,
    reason: "native checkbox and radio take the accent colour, like every other artifact in the collection",
    evidence: "id 81 section 04",
  },
  {
    id: "radius-reset",
    class: "square-policy",
    selectors: /^(:root:root ?)?(\*|$|::)/,
    properties: /^border-radius$/,
    reason: "the zero-radius reset, moved to the shared engine (#lib.square-hard()) so the collection-wide squareUI switch governs it, and so the XDS utility radii with !important are outranked",
    evidence: "docs/design/square-ui.md route 3; id 81 section 04 (same escalation, same reason)",
  },
];

// Properties whose value the adapter deliberately computes instead of copying,
// with the reason. The tool fails when a key takes an `adapted` outcome whose
// property is missing here, so no adaptation can be undocumented.
const DECISIONS = {
  "--x-btn-brand": "X's brand action resolves to @accent (mauve by default, the value id 74 hardcoded): the accent switch reaches X's primary buttons",
  "--x-btn-primary": "the primary action resolves to @accent, like --x-btn-brand (id 81 corrected its own Text value to the brand colour in section 02b)",
  "--x-fg-brand": "brand ink resolves to @accent",
  "--x-fg-subscribe": "the Subscribe/Premium ink resolves to @accent",
  "--x-brand-subtle": "a brand wash keeps the baseline's alpha and follows the accent: fade(@accent, 12%)",
  "--x-brand-wash": "a brand wash keeps the baseline's alpha and follows the accent: fade(@accent, 15%)",
  "--x-bg-subscribe": "the Subscribe/Premium background follows the accent with the baseline's alpha",
  "--x-border-active": "the active border follows the accent (id 81 used its Lavender focus alias, id 74 Mauve)",
  "--x-shadow-focus": "the focus ring follows the accent, so the active border and the focus ring are the same colour",
  "--tw-ring-color": "the Tailwind ring colour is the focus ring: the accent",
  "--color-brand": "the Jetfuel brand colour is the same family as --x-btn-brand: the accent",
  "--color-blue-200": "the Jetfuel triplet is computed from @sapphire with round(), where id 81 hardcoded the floored hue (198 vs 198.7)",
  "caret-color": "the caret follows the accent (id 74's own rule); id 81 fixed it to Blue on the same four selectors",
  outline: "the focus outline is 2px of the accent at a -2px offset inside the control (id 81 used its Lavender focus alias, which is not the accent once the accent moves)",
  "accent-color": "the native checkbox and radio take the accent colour, like every other artifact in the collection",
};

// The brand / primary-action family always resolves to the accent, so its keys are
// `adapted` by policy even where the accent happens to equal a value a baseline
// hardcoded (mauve, id 74's choice).
const BRAND_FAMILY = /^--(x-(btn-brand|btn-primary|fg-brand|fg-subscribe|brand-subtle|brand-wash|bg-subscribe|border-active|shadow-focus)|tw-ring-color|color-brand)$/;

// --- input -------------------------------------------------------------------

const failures = [];
const fail = (message) => failures.push(message);

const styleOf = (id) => exportStyles.find((entry) => entry.id === id);
const codeOf = (id) => styleOf(id).sections.map((section) => section.code ?? "").join("\n");
const exportStyles = JSON.parse(await readFile(join(ROOT, EXPORT), "utf8"));
const meta = JSON.parse(await readFile(META, "utf8"));
const dropped = meta.baseline.dropped ?? [];
const dropReason = (texts) => {
  for (const entry of dropped) if (texts.some((text) => new RegExp(entry.pattern).test(text))) return entry.reason;
  return null;
};

// The adapter as it ships, on the default flavor and accent (Mocha + mauve), which
// is the configuration the fidelity check compares the baselines on.
const [artifact] = await build({ only: ["x.com"] });
const selections = { ...selectionsFromArtifact(artifact.file) };
const artifactCss = unwrapDocument(await compileArtifact(artifact.file, selections));
const artifactIndex = declarationIndex(artifactCss);
const artifactDecls = declarations(artifactCss);

// Two views of the same styles. `raw` is what the migration audit counts (a
// baseline's own palette-copy spelling is preserved, so `var(--xm-base)` and
// `#1e1e2e` are two different keys); `resolved` is what the fidelity check and
// this disposition compare, because the port reaches the colour through a token.
const raw = Object.fromEntries(IDS.map((id) => [id, declarationIndex(codeOf(id), { resolve: false })]));
const indexes = Object.fromEntries(IDS.map((id) => [id, declarationIndex(normalizeBaseline(codeOf(id)))]));
const reference = raw[REFERENCE];
const resolvedReference = indexes[REFERENCE];
const resolution = Object.fromEntries(IDS.map((id) => [id, declarationResolution(codeOf(id))]));

const ruleOf = (selector, property) =>
  RULES.find((rule) => rule.selectors.test(selector) && rule.properties.test(property));

const rows = [];
const ruleUse = new Map(RULES.map((rule) => [rule.id, 0]));
const decisionsUsed = new Set();
const classCounts = {};
const outcomeCounts = {};
const unclassified = [];
let spellingCount = 0;

// One row per *declaration* (selector + property + value), which is the unit
// `npm run check` accounts for and the unit the migration audit counts, so the
// subject's rows add up to the 93/190/1202 of docs/audit/migration-inventory.json.
for (const id of IDS) {
  for (const [key, rawValues] of raw[id]) {
    const selector = key.slice(0, key.lastIndexOf("|"));
    const property = key.slice(key.lastIndexOf("|") + 1);
    const rawReference = reference.get(key);
    const resolvedValues = indexes[id].get(key) ?? rawValues;
    // From here on the comparison is the resolved one: what the port actually paints.
    const carried = artifactIndex.get(key);
    const rule = ruleOf(selector, property);
    if (!rule) unclassified.push(`${id}: ${key}`);
    else ruleUse.set(rule.id, ruleUse.get(rule.id) + 1);

    for (const text of rawValues) {
    // Is this declaration new relative to the reference (a key or a value the
    // reference does not have), or a value it disagrees about?
    const relation =
      id === REFERENCE ? "reference" : !rawReference ? "additional" : rawReference.has(text) ? "identical" : "cascade-conflict";
    // A declaration the raw view calls new or conflicting, but whose resolved form
    // the reference also reaches, is a spelling difference (the baseline's own
    // palette-copy name in place of the hex), not a difference in what is painted.
    const resolved = resolution[id].get(text) ?? text;
    const spelling =
      (relation === "additional" || relation === "cascade-conflict") && Boolean(resolvedReference?.get(key)?.has(resolved));

    const valueText = [resolved];
    const surviving = valueText.filter((value) => artifactDecls.has(value));
    // Which other style of the merge does the adapter follow for this key? The
    // merged styles disagree often, so "carried as written", "carried from another
    // id of the merge" and "carried in a computed form the palette engine needs"
    // are three different outcomes with three different justifications.
    const follows = IDS.filter((other) => {
      const otherValues = indexes[other].get(key);
      return other !== id && carried && otherValues && [...otherValues].some((value) => carried.has(value));
    });
    // The same style declared this property more than once (id 81 corrects its own
    // section 02 in 02b/02c): the port carries the correction, which is the same
    // style's own later word on the property.
    const ownCorrection = [...(indexes[id].get(key) ?? [])].some((value) => value !== resolved && carried?.has(value));
    let outcome;
    if (carried?.has(resolved)) outcome = "folded";
    else if (BRAND_FAMILY.test(property) && carried && DECISIONS[property]) outcome = "adapted";
    else if (ownCorrection) outcome = "superseded-by-correction";
    else if (follows.length) outcome = `resolved-to-${follows.join("/")}`;
    // The adapter carries a value for this key, but not this baseline's: the
    // palette engine computed it (an accent, a palette hue, a derived triplet).
    else if (carried) outcome = "adapted";
    else if (surviving.length) outcome = "folded-elsewhere";
    else if (paletteCopy(resolved)) outcome = "palette-copy";
    else outcome = "not-carried";

    let reasonId = null;
    let reason = null;
    if (outcome === "adapted") {
      if (!DECISIONS[property]) fail(`${id}: ${key} is adapted with no documented decision`);
      reasonId = `decision:${property}`;
      reason = DECISIONS[property] ?? null;
      decisionsUsed.add(property);
    } else if (outcome === "not-carried") {
      const excuse = dropReason([resolved]);
      if (!excuse) fail(`${id}: ${key} is not carried and no baseline.dropped entry explains it`);
      reasonId = "meta:baseline.dropped";
      reason = excuse;
    } else if (outcome === "superseded-by-correction") {
      reasonId = "style-self-correction";
      reason = "the baseline declares this property twice and corrects itself; the port carries its own later value (id 81 sections 02b/02c), which is why the earlier one is not present";
    } else if (outcome.startsWith("resolved-to-")) {
      reasonId = "merge-conflict";
      reason = `the merged styles disagree on this key; the port carries the value of id ${outcome.slice("resolved-to-".length)} (meta.json > baseline.winner, docs/design/decisions/0012-x-consolidation.md)`;
    }
    if (outcome === "folded-elsewhere") {
      reasonId = "same-declaration-other-selector";
      reason = "the declaration text survives under another (escalated) selector of the same rule group";
    }

    const className = spelling ? "duplicate-spelling" : rule?.class ?? "unclassified";
    if (spelling) spellingCount += 1;
    classCounts[className] = (classCounts[className] ?? 0) + 1;
    outcomeCounts[outcome] = (outcomeCounts[outcome] ?? 0) + 1;
    rows.push([id, selector, property, resolved, rule?.id ?? null, relation, outcome, reasonId, spelling ? 1 : 0]);
    }
  }
}

// Every key needs a class, a rule that matches nothing is a stale claim about the
// export, and a documented decision that no key takes is a stale claim about the port.
for (const key of unclassified) fail(`${key} matches no rule of the taxonomy`);
for (const [id, count] of ruleUse) if (count === 0) fail(`rule ${id} matches no key of any x.com baseline style`);
for (const property of Object.keys(DECISIONS)) if (!decisionsUsed.has(property)) fail(`the decision for ${property} is never used`);

// --- report ------------------------------------------------------------------

const subject = 81;
const subjectRows = rows.filter((row) => row[0] === subject);
// Row layout: [id, selector, property, value, rule, relation-to-the-reference, outcome, reason, spelling].
const byRelation = (relation) => subjectRows.filter((row) => row[5] === relation).length;
const ruleTable = RULES.map((rule) => ({
  id: rule.id,
  class: rule.class,
  selectors: String(rule.selectors),
  properties: String(rule.properties),
  keys: ruleUse.get(rule.id),
  reason: rule.reason,
  evidence: rule.evidence,
}));

const report = {
  note: "Disposition of every declaration of the four x.com baseline styles against the shipped adapter (src/sites/x.com/style.less). Generated by tools/audit/x-consolidation.mjs --write; `npm run audit:gate` fails when it is stale. The `rows` array is `[id, selector, property, rule, relation-to-74, outcome, reason-id]`; reasons are in `rules`, `decisions` and the adapter's baseline.dropped list.",
  reference: REFERENCE,
  subject,
  ids: IDS,
  totals: {
    keys: rows.length,
    subject: {
      keys: subjectRows.length,
      identicalToReference: byRelation("identical"),
      cascadeConflicts: byRelation("cascade-conflict"),
      additional: byRelation("additional"),
      sameColourAsReferenceUnderAnotherSpelling: spellingCount,
    },
    note: "identicalToReference / cascadeConflicts / additional are counted exactly the way docs/audit/migration-inventory.json counts them (one row per declaration, a baseline's own palette-copy spelling preserved), so the three add up to its 93 + 190 + 1202 of 1485 declarations. Of the rows the raw view calls new or conflicting, `sameColourAsReferenceUnderAnotherSpelling` reach a value the reference also reaches: they are a spelling difference, not a difference in what is painted",
    byClass: classCounts,
    byOutcome: outcomeCounts,
  },
  rules: ruleTable,
  decisions: Object.fromEntries([...decisionsUsed].sort().map((property) => [property, DECISIONS[property]])),
  rows,
};

const json = `${JSON.stringify(report, null, 1)}\n`;
const previous = WRITE ? null : await readFile(OUT, "utf8").catch(() => null);
if (WRITE) {
  await writeFile(OUT, json);
  console.log(`x-consolidation: wrote ${rows.length} key disposition(s) to docs/audit/x-consolidation.json`);
} else if (previous !== json) {
  fail("docs/audit/x-consolidation.json is stale — run: npm run audit:x-consolidation");
}

if (failures.length) {
  console.error(`x-consolidation FAILED (${failures.length})`);
  for (const failure of failures.slice(0, 40)) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  `x-consolidation OK — id ${subject} vs ${REFERENCE}: ${byRelation("identical")} identical, ${byRelation("cascade-conflict")} conflict(s), ${byRelation("additional")} additional key(s) (${spellingCount} of them the same colour spelled through the baseline's own palette copy); classes: ${Object.entries(classCounts).map(([name, count]) => `${count} ${name}`).join(", ")}`,
);
