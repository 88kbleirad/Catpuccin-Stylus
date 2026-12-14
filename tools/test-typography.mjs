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

async function reject(name, expected, { file, from, to, env = process.env }) {
  if (file) {
    const original = await readFile(join(root, file), "utf8");
    const changed = original.replace(from, to);
    assert.notEqual(changed, original, `mutation no longer applies: ${name}`);
    await writeFile(join(dir, file), changed);
  }
  const result = spawnSync(process.execPath, ["tools/verify-typography.mjs"], { cwd: dir, env, encoding: "utf8" });
  if (file) await cp(join(root, file), join(dir, file));
  assert.equal(result.status, 1, `${name}: ${result.stderr || result.stdout}`);
  assert.match(result.stderr, expected);
  console.log(`${name}: rejected (${result.stderr.match(expected)[0]})`);
}

try {
  for (const path of ["src", "build", "tools", "package.json", "docs/design/poc/typography.test", doc]) {
    await cp(join(root, path), join(dir, path), { recursive: true });
  }
  await symlink(join(root, "node_modules"), join(dir, "node_modules"));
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
