#!/usr/bin/env node
// Registers the PoC's native messaging host with a Firefox profile owner.
//
//   node native/install.mjs [--home <dir>] [--host-path <file>] [--uninstall]
//
// Firefox only reads per-user host manifests from <home>/.mozilla/native-messaging-hosts/,
// so --home exists to keep the proof of concept and its tests inside a temporary
// HOME instead of the real one. --host-path registers a different executable (the Go
// host of Phase 16, or a symlink named catpuccin-stylus-host); without it the Node
// proof-of-concept host is registered, which is what Phase 13's runner expects.
// Nothing here needs root.
import { mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const HOST_NAME = "catpuccin_stylus";
const EXTENSION_ID = "catpuccin-stylus@local";
const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
};
const home = resolve(argOf("--home", homedir()));
const uninstall = args.includes("--uninstall");
const manifestPath = join(home, ".mozilla", "native-messaging-hosts", `${HOST_NAME}.json`);
const hostPath = resolve(argOf("--host-path", join(import.meta.dirname, "host", "catpuccin-stylus-host.mjs")));

if (uninstall) {
  await rm(manifestPath, { force: true });
  console.log(`removed ${manifestPath}`);
} else {
  await readFile(hostPath);
  const manifest = {
    name: HOST_NAME,
    description: "Catppuccin Stylus theme bridge (proof of concept)",
    path: hostPath,
    type: "stdio",
    allowed_extensions: [EXTENSION_ID],
  };
  await mkdir(join(home, ".mozilla", "native-messaging-hosts"), { recursive: true });
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`registered ${HOST_NAME} for ${EXTENSION_ID}`);
  console.log(`  manifest ${manifestPath}`);
  console.log(`  host     ${hostPath}`);
}
