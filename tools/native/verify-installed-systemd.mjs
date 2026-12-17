#!/usr/bin/env node
// The installed gate always runs in a disposable delegated user unit and session bus.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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
// The checkout the release was built in must be unreachable from inside the unit,
// and a per-user unit cannot be relied on to make it so: where a distribution
// restricts unprivileged user namespaces (Ubuntu 26.04 ships
// kernel.apparmor_restrict_unprivileged_userns=1), systemd-executor enters the
// unprivileged_userns profile, loses CAP_SYS_ADMIN and silently skips the mount
// that InaccessiblePaths= installs — the unit still succeeds, the path stays
// readable and the gate's own probe answers false (Phase 23, remote CI). The mode
// bit is what the kernel enforces for this user in every process, so it carries
// the claim; the gate asserts the result, not this launcher.
const repositoryMode = statSync(repository).mode;
let hidden = false;
const hideRepository = () => { chmodSync(repository, 0o000); hidden = true; };
const revealRepository = () => { if (!hidden) return; chmodSync(repository, repositoryMode); hidden = false; };
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => { revealRepository(); process.exit(1); });
process.once("exit", revealRepository);
const gateDirectory = join(root, "gate");
mkdirSync(join(gateDirectory, "lib"), { recursive: true });
for (const path of ["verify-installed.mjs", "lib/harness.mjs", "lib/marionette.mjs", "lib/payload.mjs"])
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
// Whether the *host* user manager — the one a user's own session runs units in, and not
// the private manager this gate tests against — applies the service unit's file-system
// sandbox. The gate installs into its private manager, so this is the only place the
// platform's own answer is measured; Phase 23's defect (a unit that dies with 218
// EXIT_CAPABILITIES under the host manager) was invisible without it. It is recorded, not
// asserted: a container whose manager cannot create mount namespaces refuses the mounts
// for its own reasons, and the unit under test is the one the private manager runs
// (docs/native/security.md §4).
const sandboxObservation = `printf 'tmp=%s root=%s\\n' "$(awk '$5=="/tmp"{print "private"; exit}' /proc/self/mountinfo)" "$(awk '$5=="/"{print $6; exit}' /proc/self/mountinfo)"`;
const hostSandbox = (() => {
  const probe = spawnSync("systemd-run", [
    "--user", "--wait", "--collect", "--pipe",
    ...["PrivateTmp=yes", "ProtectSystem=strict", "ProtectHome=read-only", `ReadWritePaths=${root}`,
      "ProtectKernelTunables=yes", "ProtectKernelModules=yes", "ProtectControlGroups=yes", "ProtectClock=yes",
    ].map((property) => `--property=${property}`),
    "/bin/sh", "-c", sandboxObservation,
  ], { encoding: "utf8" });
  const observed = (probe.stdout ?? "").trim();
  if (probe.status === 0 && observed.includes("tmp=private") && observed.includes("root=ro"))
    return { set: "full", observed, exit: probe.status, reason: "" };
  // systemd-run prints the unit's result and, after it, a resource report whose last line
  // is `Memory peak: …`. The informative line names the service's exit status
  // (`… status=226/NAMESPACE`), so it is preferred over the report; a manager that refuses
  // before starting the process leaves no stdout at all, which is why the reason says what
  // was seen instead of claiming a sandbox was applied.
  const message = (probe.stderr ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const statusLine = message.find((line) => /status=\d+\/[A-Z]+/.test(line)) ?? message.at(-1) ?? "";
  return {
    set: "privileges",
    observed,
    exit: probe.status,
    reason: observed
      ? `the manager started the unit but applied no file-system mount (exit ${probe.status})`
      : statusLine.slice(0, 200) || `the probe unit produced no observation and no message from systemd-run (exit ${probe.status})`,
  };
})();
console.log(`INSTALLED_HOST_SANDBOX ${JSON.stringify(hostSandbox)}`);
const unit = `catpuccin-installed-${process.pid}-${Date.now()}.service`;
const environment = {
  HOME: home, XDG_RUNTIME_DIR: run, XDG_CONFIG_HOME: join(home, ".config"),
  XDG_STATE_HOME: join(home, ".local/state"), XDG_DATA_HOME: join(home, ".local/share"),
  XDG_CACHE_HOME: join(home, ".cache"), CATP_INSTALLED_ROOT: root, CATP_INSTALLED_UNIT: unit,
  CATP_RELEASE_ROOT: release, CATP_RELEASE_ARCHIVE: resolve(archive), CATP_REPOSITORY_PATH: repository,
  CATP_RELEASE_SHA256: createHash("sha256").update(readFileSync(archive)).digest("hex"),
  CATP_HOST_SANDBOX: hostSandbox.set,
};
for (const name of ["PATH", "LANG", "LC_ALL", "TMPDIR", "FIREFOX", "LD_LIBRARY_PATH", "FONTCONFIG_FILE", "FONTCONFIG_PATH", "CATP_SIGNED_XPI", "CATP_UNSIGNED_CONTROL", "CATP_SIGNATURE_PROBE"])
  if (process.env[name]) environment[name] = process.env[name];
if (process.env.NATIVE_EVIDENCE_DIR) environment.NATIVE_EVIDENCE_DIR = resolve(process.env.NATIVE_EVIDENCE_DIR);
const gate = join(gateDirectory, "verify-installed.mjs");
const args = ["--user", "--wait", "--collect", "--pipe", `--unit=${unit}`, "--property=Delegate=yes",
  `--working-directory=${root}`, "/usr/bin/env", "-u", "SYSTEMD_BUS_ADDRESS", "-u", "DBUS_SESSION_BUS_ADDRESS",
  ...Object.entries(environment).map(([name, value]) => `${name}=${value}`),
  "dbus-run-session", "--", process.execPath, gate];
const mode = (repositoryMode & 0o7777).toString(8).padStart(4, "0");
console.log(`INSTALLED_SYSTEMD_LAUNCH ${unit}: systemd-run --user --wait --collect --pipe --property=Delegate=yes; dbus-run-session; source checkout ${repository} mode ${mode} -> 0000 for the unit`);
let result;
hideRepository();
try {
  result = spawnSync("systemd-run", args, { stdio: "inherit" });
} finally {
  // The transient service has exited, so systemd has reaped its private manager,
  // session bus and any children before the isolated filesystem is removed.
  revealRepository();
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
    evidence.hostSandbox = hostSandbox;
    evidence.launchCleanup = cleanup;
    if (!clean) evidence.fullChain = "FAIL";
    writeFileSync(path, JSON.stringify(evidence, null, 2) + "\n");
  }
}
process.exitCode = result.error ? 2 : result.status === 0 && !clean ? 1 : result.status ?? 1;
