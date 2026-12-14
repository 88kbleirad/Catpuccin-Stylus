// Shared helpers for the validation tools: what Stylus would inject into a
// generated artifact, how to compile it, and how to run the result in a browser.
//
// Stylus takes the `@var` entries of the metadata block, resolves them to the
// current selections and injects them as Less variables before compiling. The
// gates reproduce that here so they test the same thing the extension does
// (including the collection-wide `squareUI` switch, which an adapter's meta.json
// does not mention because the build adds it).

import less from "less";

// Default selections of every `@var` in the artifact's metadata block.
export function selectionsFromArtifact(file) {
  const block = file.match(/\/\* ==UserStyle==([\s\S]*?)==\/UserStyle== \*\//)?.[1] ?? "";
  const selections = {};
  for (const [, type, name, raw] of block.matchAll(/@var\s+(\w+)\s+(\w+)\s+"[^"]*"\s+(\[[^\]]+\]|\S+)/g)) {
    if (type === "select") {
      const defaults = [...raw.matchAll(/"([^"*]+)\*"/g)].map((m) => m[1].split(":")[0]);
      if (defaults.length === 1) selections[name] = defaults[0];
    } else {
      selections[name] = raw.trim();
    }
  }
  return selections;
}

export async function compileArtifact(file, selections) {
  const source = Object.entries(selections)
    .map(([name, value]) => `@${name}: ${value};`)
    .join("\n");
  const { css } = await less.render(`${source}\n${file}`, { javascriptEnabled: false });
  return css;
}

// Stylus matches the scope itself and injects the inner rules; a browser cannot
// see `@-moz-document`, so browser fixtures get the block's contents. Brace
// counting is enough here: the generated CSS has no braces inside strings.
export function unwrapDocument(css) {
  const start = css.indexOf("@-moz-document");
  if (start === -1) return css;
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i).replace(/^ {2}/gm, "");
    }
  }
  return css;
}
