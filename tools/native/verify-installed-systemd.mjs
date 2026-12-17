#!/usr/bin/env node
// The installed gate always runs in a disposable delegated user unit and session bus.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The production service has PrivateTmp=yes: its installed executable and state
// must live outside /tmp and /var/tmp.
const archiveArgument = process.argv.indexOf("--archive");
const archive = archiveArgument >= 0 ? process.argv[archiveArgument + 1] : process.env.CATP_RELEASE_ARCHIVE;
if (!archive || !existsSync(archive)) {
  console.error("release archive required: --archive dist/native/catpuccin-stylus-native-0.2.0-linux-amd64.tar.gz");
  process.exit(2);
}
const root = mkdtempSync(join(homedir(), ".catp21-installed-"));
const toolDirectory = dirname(fileURLToPath(import.meta.url));
const repository = resolve(toolDirectory, "../..");
const gateDirectory = join(root, "gate");
mkdirSync(join(gateDirectory, "lib"), { recursive: true });
for (const path of ["verify-installed.mjs", "lib/harness.mjs", "lib/marionette.mjs"])
  copyFileSync(join(toolDirectory, path), join(gateDirectory, path));
const release = join(root, "release");
mkdirSync(release);
const extracted = spawnSync("tar", ["-xzf", resolve(archive), "-C", release], { encoding: "utf8" });
if (extracted.status !== 0) {
  console.error(extracted.stderr || extracted.error);
  rmSync(root, { recursive: true, force: true });
  process.exit(1);
}
const home = join(root, "home");
const run = join(home, "run");
for (const path of [home, run]) mkdirSync(path, { recursive: true, mode: 0o700 });
const unit = `catpuccin-installed-${process.pid}-${Date.now()}.service`;
const environment = {
  HOME: home, XDG_RUNTIME_DIR: run, XDG_CONFIG_HOME: join(home, ".config"),
  XDG_STATE_HOME: join(home, ".local/state"), XDG_DATA_HOME: join(home, ".local/share"),
  XDG_CACHE_HOME: join(home, ".cache"), CATP_INSTALLED_ROOT: root, CATP_INSTALLED_UNIT: unit,
  CATP_RELEASE_ROOT: release, CATP_RELEASE_ARCHIVE: resolve(archive), CATP_REPOSITORY_PATH: repository,
  CATP_RELEASE_SHA256: createHash("sha256").update(readFileSync(archive)).digest("hex"),
};
for (const name of ["PATH", "LANG", "LC_ALL", "TMPDIR", "FIREFOX", "LD_LIBRARY_PATH", "FONTCONFIG_FILE", "FONTCONFIG_PATH", "CATP_SIGNED_XPI", "CATP_UNSIGNED_CONTROL", "CATP_SIGNATURE_PROBE"])
  if (process.env[name]) environment[name] = process.env[name];
if (process.env.NATIVE_EVIDENCE_DIR) environment.NATIVE_EVIDENCE_DIR = resolve(process.env.NATIVE_EVIDENCE_DIR);
const gate = join(gateDirectory, "verify-installed.mjs");
const args = ["--user", "--wait", "--collect", "--pipe", `--unit=${unit}`, "--property=Delegate=yes",
  `--property=InaccessiblePaths=${repository}`,
  `--working-directory=${root}`, "/usr/bin/env", "-u", "SYSTEMD_BUS_ADDRESS", "-u", "DBUS_SESSION_BUS_ADDRESS",
  ...Object.entries(environment).map(([name, value]) => `${name}=${value}`),
  "dbus-run-session", "--", process.execPath, gate];
console.log(`INSTALLED_SYSTEMD_LAUNCH ${unit}: systemd-run --user --wait --collect --pipe --property=Delegate=yes; dbus-run-session`);
let result;
try {
  result = spawnSync("systemd-run", args, { stdio: "inherit" });
} finally {
  // The transient service has exited, so systemd has reaped its private manager,
  // session bus and any children before the isolated filesystem is removed.
  rmSync(root, { recursive: true, force: true });
}
const unloaded = spawnSync("systemctl", ["--user", "show", unit, "--property=LoadState", "--value"], { encoding: "utf8" });
const cleanup = { transientUnit: unit, transientLoadState: unloaded.stdout.trim(), privateTreeRemoved: !existsSync(root) };
const clean = cleanup.transientLoadState === "not-found" && cleanup.privateTreeRemoved;
console.log(`INSTALLED_SYSTEMD_CLEANUP ${clean ? "PASS" : "FAIL"}: ${JSON.stringify(cleanup)}`);
if (environment.NATIVE_EVIDENCE_DIR) {
  const path = join(environment.NATIVE_EVIDENCE_DIR, "installed.json");
  if (existsSync(path)) {
    const evidence = JSON.parse(readFileSync(path, "utf8"));
    evidence.launchCleanup = cleanup;
    if (!clean) evidence.fullChain = "FAIL";
    writeFileSync(path, JSON.stringify(evidence, null, 2) + "\n");
  }
}
process.exitCode = result.error ? 2 : result.status === 0 && !clean ? 1 : result.status ?? 1;
