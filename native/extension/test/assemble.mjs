#!/usr/bin/env node
// Explicit opt-in assembly for browser gates; never used by the release packager.
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { RESOURCES } from "../resources.mjs";

const source = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export async function assembleTestExtension(out) {
  const destination = resolve(out);
  if (destination === source || source.startsWith(`${destination}/`)) throw new Error("test output must not replace extension sources");
  await mkdir(destination, { recursive: true });
  for (const resource of RESOURCES) await copyFile(join(source, resource), join(destination, resource));
  await copyFile(new URL("background-test.js", import.meta.url), join(destination, "background-test.js"));
  const manifest = JSON.parse(await readFile(join(destination, "manifest.json"), "utf8"));
  manifest.background.scripts.push("background-test.js");
  await writeFile(join(destination, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return destination;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 4 || process.argv[2] !== "--out") throw new Error("usage: node native/extension/test/assemble.mjs --out <directory>");
  console.log(await assembleTestExtension(process.argv[3]));
}
