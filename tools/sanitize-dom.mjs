// Sanitizes an HTML file for sharing as bug evidence: keeps the structure and the
// attributes that select a component, removes or redacts everything that is
// personal, executable or irrelevant.
//
//   node tools/sanitize-dom.mjs <input.html> [--out <file>] [--report <file>]
//        [--text keep|preview|redact]
//
// Removes: <script>, <style>, <link>, <iframe>, <noscript>, <meta> and their
// content, and HTML comments. Removes every on* attribute. Replaces the values of
// form controls (`value`, `checked`, `selected`). Replaces media URLs
// (`src`, `srcset`, `poster`, `data`) with `about:blank`, and strips the query and
// fragment from `href`. Redacts e-mail addresses, long hex/base64 blobs and
// token=/Bearer-looking values.
//
// Private data the page carries as *content*:
//   * attribute values of identifier-looking attributes (`data-user-id`,
//     `data-account`, `data-session`, any `*token*`/`*uuid*`/`*email*` name) become
//     `[redacted]`, while the attribute name stays (the shape is what a selector
//     needs);
//   * runs of five or more digits inside `id`, `for`, `href`, `data-*` and `*id*`
//     attribute values become `[digits]`, so `/user/1234567` and `id="post-99881"`
//     keep their shape without the identifier;
//   * inside text nodes: e-mail addresses, URLs, `@mentions` and runs of seven or
//     more digits are always redacted, and `--text` decides the rest:
//     `keep` (default) leaves the remaining text, `preview` collapses whitespace
//     and truncates every text node to 200 characters, `redact` replaces text
//     nodes with `[text]` — use it when a bug is about structure and colour only.
//
// Keeps: element structure, text (per `--text`), class/data-*/style attributes and
// attribute names — they are how a maintainer finds the rule that misses.
//
// Idempotent: sanitizing its own output produces a byte-identical file and a
// summary of zero removals.
//
// LIMITS, stated because they matter: this is a regex/token sanitizer, not an
// HTML parser. It is for sharing a page structure in an issue; it is not a
// security boundary, and its output must never be rendered as-is or trusted as
// sanitized for any other purpose. Read the result before you post it.

import { readFile, writeFile } from "node:fs/promises";

const [input, ...rest] = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = rest.indexOf(name);
  return i === -1 ? fallback : rest[i + 1];
};
if (!input) {
  console.error("usage: node tools/sanitize-dom.mjs <input.html> [--out <file>] [--report <file>]");
  process.exit(2);
}

const out = arg("--out", `${input}.sanitized.html`);
const report = arg("--report", `${input}.sanitized.json`);
const TEXT_MODE = arg("--text", "keep");
if (!["keep", "preview", "redact"].includes(TEXT_MODE)) {
  console.error(`--text must be keep, preview or redact (got ${TEXT_MODE})`);
  process.exit(2);
}
// An attribute is worth redacting when its name says what it holds; the name is
// kept because that is what a selector matches on. `id`/`for`/`href`/`data-*` keep
// their shape and only lose long digit runs (see `identifierDigits`).
// Only attribute-name characters: a greedy `.*` here would let one match swallow the
// next attribute (and its quote) and redact the wrong value.
const SENSITIVE_ATTRIBUTE =
  /^(?:data-[\w-]*(?:user|account|member|profile|session|token|auth|email|phone|ip|uuid|guid|device|order|customer|secret|password|ssn|address)[\w-]*)$/i;
const IDENTIFIER_ATTRIBUTE = /^(?:id|for|href|src|action|data-[\w-]*)$/i;
const original = await readFile(input, "utf8");
let html = original;
const removed = {};
const bump = (name, count) => {
  if (count) removed[name] = (removed[name] ?? 0) + count;
};

// Every rule goes through one engine, and a rule counts only the substitutions
// that actually changed something. That is what makes "nothing to remove" true on
// a second run over the sanitized file: a value that is already `[redacted]` or
// `about:blank` produces a substitution identical to its input and is not counted.
const apply = (name, pattern, replacement) => {
  const before = html;
  let hits = 0;
  html = html.replace(pattern, (...args) => {
    const matched = args[0];
    const next = typeof replacement === "function" ? replacement(...args) : replacement;
    if (next !== matched) hits += 1;
    return next;
  });
  if (html !== before && hits) bump(name, hits);
};

// 1. executable / irrelevant elements, with their content.
apply("script", /<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
apply("style", /<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
apply("noscript", /<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, "");
apply("iframe", /<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, "");
apply("iframe", /<iframe\b[^>]*>/gi, "");
apply("meta", /<meta\b[^>]*>/gi, "");
apply("link", /<link\b[^>]*>/gi, "");
apply("comments", /<!--[\s\S]*?-->/g, "");

// 2. inline event handlers.
apply("eventAttributes", /\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");

// 3. form values: the attribute stays (it shows there is a value), the value does not.
apply("formValues", /\svalue\s*=\s*(?:"(?!\[redacted\])[^"]*"|'(?!\[redacted\])[^']*')/gi, ' value="[redacted]"');
apply("formToggles", /\s(?:checked|selected)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, "");

// 4. URLs: media becomes opaque, links keep their path without query or fragment.
for (const attribute of ["src", "srcset", "poster", "data"]) {
  apply(
    "urlAttributes",
    new RegExp(`\\s${attribute}\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s>]+)`, "gi"),
    (matched) => (/\s(?:src|srcset|poster|data)\s*=\s*["']?about:blank/i.test(matched) ? matched : matched.replace(/=.*$/s, '="about:blank"')),
  );
}
apply(
  "hrefQueries",
  /\shref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
  (matched, double, single) => {
    const value = double ?? single ?? "";
    if (!value || /^(?:#|mailto:|about:blank)/i.test(value) || !/[?#]/.test(value)) return matched;
    return matched.replace(value, value.replace(/[?#].*$/, "") || "/");
  },
);

// 5. identifier-shaped attribute values: the name stays, the value loses what
// makes it personal (`data-user-id="99881"`, `/user/1234567`, `id="post-99881"`).
// A sensitive-named attribute loses its whole value; an identifier-shaped one keeps
// its shape and only the long digit runs go, so a selector still matches.
apply(
  "attributeValuesRedacted",
  new RegExp(`\\s(${SENSITIVE_ATTRIBUTE.source.slice(4, -2)})\\s*=\\s*"(?![^"]*\\[redacted\\])([^"]*)"`, "gi"),
  (matched, name) => ` ${name}="[redacted]"`,
);
apply(
  "identifierDigits",
  new RegExp(`\\s(${IDENTIFIER_ATTRIBUTE.source.slice(4, -2)})\\s*=\\s*"([^"]*)"`, "gi"),
  (matched, name, value) => {
    const digits = value.replace(/\d{5,}/g, "[digits]");
    return digits === value ? matched : ` ${name}="${digits}"`;
  },
);

// 6. text nodes: always the identifying shapes, then the mode decides the rest.
apply("textIdentifiers", />([^<>]+)</g, (matched, text) => {
  if (!/\S/.test(text)) return matched;
  const cleaned = text
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[email]")
    .replace(/\bhttps?:\/\/\S+/g, "[url]")
    .replace(/@[A-Za-z0-9_.-]{3,}/g, "[mention]")
    .replace(/\b\d{7,}\b/g, "[number]")
    .replace(/\b(?:\+?\d[\d ().-]{7,}\d)\b/g, "[number]");
  return cleaned === text ? matched : `>${cleaned}<`;
});
if (TEXT_MODE !== "keep") {
  apply(TEXT_MODE === "redact" ? "textNodesRedacted" : "textNodesTruncated", />([^<>]+)</g, (matched, text) => {
    if (!/\S/.test(text)) return matched;
    if (/^\[(?:text|redacted-text)\]$/.test(text.trim())) return matched;
    if (TEXT_MODE === "redact") return ">[text]<";
    const collapsed = text.replace(/\s+/g, " ").trim();
    if (collapsed.length <= 200 && collapsed === text) return matched;
    return `>${collapsed.length > 200 ? `${collapsed.slice(0, 200)}…` : collapsed}<`;
  });
}

// 7. personal and secret-looking values.
apply("emails", /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[redacted-email]");
apply("tokens", /\b(?:Bearer|token|access_token|refresh_token|api[_-]?key|session)["'\s:=]+[A-Za-z0-9._~+/=-]{8,}/gi, "[redacted-token]");
apply("blobs", /\b[A-Fa-f0-9]{32,}\b/g, "[redacted-blob]");
apply("blobs", /\b[A-Za-z0-9+/]{40,}={0,2}\b/g, "[redacted-blob]");

const after = html;
await writeFile(out, after);
const summary = {
  input,
  output: out,
  bytesBefore: Buffer.byteLength(original),
  bytesAfter: Buffer.byteLength(after),
  removed: Object.fromEntries(Object.entries(removed).sort(([a], [b]) => a.localeCompare(b))),
};
await writeFile(report, `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify(summary));
if (!Object.keys(summary.removed).length) console.log(`sanitize-dom OK — nothing to remove (${out})`);
else console.log(`sanitize-dom OK — ${Object.values(summary.removed).reduce((sum, n) => sum + n, 0)} change(s) in ${Object.keys(summary.removed).length} categor(ies); review ${out} before posting it`);