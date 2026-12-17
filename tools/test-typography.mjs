// Exercise the real gate against disposable sources. Never modify the checkout.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fontEnvironments } from "./lib/typography-fonts.mjs";

const root = join(import.meta.dirname, "..");
const dir = await mkdtemp(join(tmpdir(), "typography-negative-"));
const page = "docs/design/poc/typography.test/page.html";
const doc = "docs/design/typography.md";

const style = "docs/design/poc/typography.test/style.less";

async function run(name, { file, from, to, env = process.env }) {
  if (file) {
    const original = await readFile(join(root, file), "utf8");
    const changed = original.replace(from, to);
    assert.notEqual(changed, original, `mutation no longer applies: ${name}`);
    await writeFile(join(dir, file), changed);
  }
  const result = spawnSync(process.execPath, ["tools/verify-typography.mjs"], { cwd: dir, env, encoding: "utf8" });
  if (file) await cp(join(root, file), join(dir, file));
  return result;
}

async function reject(name, expected, mutation) {
  const result = await run(name, mutation);
  assert.equal(result.status, 1, `${name}: ${result.stderr || result.stdout}`);
  assert.match(result.stderr, expected);
  console.log(`${name}: rejected (${result.stderr.match(expected)[0]})`);
}

try {
  for (const path of ["src", "build", "tools", "package.json", "docs/design/poc/typography.test", doc]) {
    await cp(join(root, path), join(dir, path), { recursive: true });
  }
  await symlink(join(root, "node_modules"), join(dir, "node_modules"));
  // Liberation Mono lacks the CJK sample, so the site's second face must render it.
  const native = await run("native Maple fallback", {
    file: page,
    from: "</style>",
    to: '#cjk { font-family: "Liberation Mono", "Maple Mono NF CN", monospace; }</style>',
  });
  assert.equal(native.status, 0, native.stderr || native.stdout);
  for (const state of ["native", "off"]) {
    const row = native.stdout.split("\n").find((line) => line.startsWith(`installed/${state}:`));
    assert.match(row, /cjk=MapleMono-NF-CN-Regular\(6\)/);
  }
  console.log("native Maple fallback: preserved for all six CJK glyphs");
  await reject("disabled family override", /installed\/off\/code: family differs from native[^\n]+/, {
    file: style,
    from: "#lib.typography();",
    to: "#lib.typography();\ncode when (@typography = 0) { font-family: serif !important; }",
  });
  await reject("disabled face substitution", /installed\/off\/latin: rendered faces differ from native[^\n]+/, {
    file: style,
    from: "#lib.typography();",
    to: "#lib.typography();\n#latin when (@typography = 0) { font-weight: 700; }",
  });
  const { missing } = await fontEnvironments(dir);
  await reject("missing required font", /Maple Mono NF CN Regular unavailable in fc-list/, { env: missing });
  await reject("substituted face", /installed\/on\/latin: expected Maple Mono NF CN Regular, rendered [^\n]+/, {
    file: page,
    from: "</style>",
    to: "#latin { font-family: serif !important; }</style>",
  });
  await reject("switch stuck on", /font-family survives with the switch off/, {
    file: "src/lib/typography.less",
    from: ".typography() when (@typography = 1)",
    to: ".typography()",
  });
  await reject("proportional fallback", /missing\/on\/vietnamese: unexpected fallback [^\n]+/, {
    file: page,
    from: "</style>",
    to: '#vietnamese { font-family: "Maple Mono NF CN", serif !important; }</style>',
  });
  await reject("invalid reference", /reviewed reference measurements changed/, {
    file: doc,
    from: /\| `resolution` \| [^\n]+/,
    to: "| `resolution` | unavailable |",
  });
} finally {
  await rm(dir, { recursive: true, force: true });
}
