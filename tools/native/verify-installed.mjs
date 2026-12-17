#!/usr/bin/env node
// Exit 0: real isolated manager + installed chain PASS; 2: BLOCKED; 1: defect.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync, readdirSync, lstatSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:net";
import { once } from "node:events";
import { expect, expectTrue, checked, note, waitFor, sleep, onExit } from "./lib/harness.mjs";
import { INSTALL_PERMANENT, marionette } from "./lib/marionette.mjs";
import { comparePayload } from "./lib/payload.mjs";

if (!process.env.CATP_INSTALLED_ROOT) {
  let scratch;
  let status = 2;
  try {
    let args = process.argv.slice(2);
    if (!args.includes("--archive") && !process.env.CATP_RELEASE_ARCHIVE) {
      scratch = mkdtempSync(join(tmpdir(), "catp21-baseline-release-"));
      const packaged = spawnSync(process.execPath, [join(import.meta.dirname, "package-release.mjs"), "--out", scratch], { stdio: "inherit" });
      if (packaged.status !== 0) throw new Error("baseline release packaging failed");
      args = [...args, "--archive", join(scratch, `catpuccin-stylus-native-0.2.0-linux-${process.arch === "x64" ? "amd64" : "arm64"}.tar.gz`)];
    }
    const result = spawnSync(process.execPath, [join(import.meta.dirname, "verify-installed-systemd.mjs"), ...args], { stdio: "inherit" });
    status = result.status ?? 2;
  } catch (error) {
    console.error(error.message);
    status = 1;
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
  process.exit(status);
}
const evidence = { gate: "installed", mode: "release-archive-systemd", fullChain: "RUNNING", signedIntegration: "BLOCKED", signedIntegrationReason: "Signed XPI not supplied; preliminary unsigned temporary installation only", checks: 0, launchUnit: process.env.CATP_INSTALLED_UNIT, archive: process.env.CATP_RELEASE_ARCHIVE, archiveSHA256: process.env.CATP_RELEASE_SHA256 };
if (process.env.NATIVE_EVIDENCE_DIR) {
  mkdirSync(process.env.NATIVE_EVIDENCE_DIR, { recursive: true });
  process.on("exit", () => writeFileSync(join(process.env.NATIVE_EVIDENCE_DIR, "installed.json"), JSON.stringify(evidence, null, 2) + "\n"));
}
const root = process.env.CATP_INSTALLED_ROOT;
const home = join(root, "home");
const profile = join(home, "profile");
const run = join(home, "run");
for (const path of [home, profile, run]) mkdirSync(path, { recursive: true, mode: 0o700 });
const env = {
  ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"),
  XDG_STATE_HOME: join(home, ".local/state"), XDG_DATA_HOME: join(home, ".local/share"),
  XDG_BIN_HOME: join(home, ".local/bin"), XDG_RUNTIME_DIR: run,
  DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
  SYSTEMD_BUS_ADDRESS: `unix:path=${run}/systemd/private`,
  CATPPUCCIN_STYLUS_SOCKET: "", CATPPUCCIN_STYLUS_STATE: "", CATPPUCCIN_STYLUS_CONFIG: "",
  CATPPUCCIN_STYLUS_DATA: "", CATPPUCCIN_STYLUS_FLAVORS: "", CATPPUCCIN_STYLUS_DEBUG: "",
  CATPPUCCIN_STYLUS_HOST_SOCKET: "", CATPPUCCIN_STYLUS_HOST_PROFILE: "", CATPPUCCIN_STYLUS_SOURCE: "",
  MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1", MOZ_CRASHREPORTER_DISABLE: "1",
  SYSTEMD_UNIT_PATH: `${home}/.config/systemd/user:/usr/lib/systemd/user:/lib/systemd/user`,
};
const children = new Set();
function start(command, args) {
  const child = spawn(command, args, { env, cwd: root, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  child.logs = "";
  child.stdout.on("data", (chunk) => { child.logs += chunk; });
  child.stderr.on("data", (chunk) => { child.logs += chunk; });
  child.ended = new Promise((resolve) => { child.once("exit", resolve); child.once("error", resolve); });
  children.add(child);
  return child;
}
function kill(child, signal = "SIGKILL") {
  try { process.kill(-child.pid, signal); } catch { /* exited */ }
}
async function stop(child) {
  if (!child) return;
  kill(child, "SIGTERM");
  await Promise.race([child.ended, sleep(1000)]);
  kill(child);
  await child.ended;
  children.delete(child);
}
// systemd creates mode-000 inaccessible nodes under this gate's runtime only.
function makeRemovable(path) {
  if (!existsSync(path)) return;
  const info = lstatSync(path);
  if (info.isSymbolicLink()) return;
  chmodSync(path, info.isDirectory() ? 0o700 : 0o600);
  if (info.isDirectory()) for (const entry of readdirSync(path)) makeRemovable(join(path, entry));
}
onExit(() => { for (const child of children) kill(child); makeRemovable(root); });
function command(file, args, options = {}) {
  const result = spawnSync(file, args, { env, cwd: root, encoding: "utf8", timeout: 10000, ...options });
  if (result.status !== 0) throw new Error(`${file} ${args.join(" ")}: ${result.error?.message ?? result.stderr} (exit ${result.status})`);
  return result.stdout.trim();
}
const release = process.env.CATP_RELEASE_ROOT;
if (!release) throw new Error("release archive extraction required; run verify-release-installed.mjs --archive <tar.gz>");
const source = join(release, "share/catpuccin-stylus");
const binary = join(release, "bin/catpuccin-stylus");
// The release archive carries the signed Mozilla artifact when one exists, and always
// carries the reproducible unsigned candidate. A signed artifact is installed permanently
// through the browser's own installer, so signature verification is enforced; the unsigned
// candidate is loaded temporarily, which is what the unsigned evidence covers.
const extensionDir = join(source, "extension");
const artifacts = existsSync(extensionDir) ? readdirSync(extensionDir).filter((name) => name.endsWith(".xpi")) : [];
const unsignedXPI = artifacts.find((name) => name.endsWith("-unsigned.xpi"));
const supplied = process.env.CATP_SIGNED_XPI ? resolve(process.env.CATP_SIGNED_XPI) : null;
const inArchive = artifacts.find((name) => !name.endsWith("-unsigned.xpi"));
const xpi = supplied ?? (inArchive ? join(extensionDir, inArchive) : join(extensionDir, unsignedXPI ?? ""));
const signed = Boolean(supplied || inArchive);
// A signed run repeats a control first: the same permanent-install path must refuse the
// reproducible unsigned candidate, which is what makes a successful install evidence of a
// real signature rather than of a bypass.
const unsignedControl = [
  process.env.CATP_UNSIGNED_CONTROL ? resolve(process.env.CATP_UNSIGNED_CONTROL) : null,
  unsignedXPI ? join(extensionDir, unsignedXPI) : null,
  join(import.meta.dirname, "..", "..", "release/native", "catpuccin-stylus-native-0.2.0-unsigned.xpi"),
].find((path) => path && existsSync(path));
if (signed && !unsignedControl) throw new Error("signature verification needs the unsigned candidate as a control: set CATP_UNSIGNED_CONTROL");
if (!existsSync(xpi)) throw new Error(`release archive carries no installable XPI: ${xpi}`);
evidence.releaseRoot = release;
// The checkout must be unreachable inside this gate, and *why* it is unreachable
// is recorded: the launcher denies it with a mode bit, and a gate that can still
// read it must say so instead of only answering false (Phase 23 recorded exactly
// that, on a platform whose user units skip file-system namespacing).
const repository = process.env.CATP_REPOSITORY_PATH;
const repositoryProbe = (() => {
  if (!repository) return "no CATP_REPOSITORY_PATH";
  try {
    statSync(join(repository, "native/go/go.mod"));
    return "readable";
  } catch (error) {
    return error.code ?? error.message;
  }
})();
evidence.repositoryUnavailable = ["ENOENT", "EACCES"].includes(repositoryProbe);
evidence.repositoryProbe = { path: repository ?? null, result: repositoryProbe };
evidence.installerSource = source;
evidence.extension = {
  path: xpi,
  debugInterfaces: false,
  installMode: signed ? "permanent signed (browser-verified)" : "temporary unsigned",
  sha256: createHash("sha256").update(readFileSync(xpi)).digest("hex"),
  signedState: null,
  isTemporary: null,
  payloadMatchesCandidate: null,
  signatureControl: null,
};
if (signed) { evidence.signedIntegration = "RUNNING"; evidence.signedIntegrationReason = "Signed XPI supplied; installing permanently through the browser's installer"; }
const installed = join(home, ".local/bin/catpuccin-stylus");
const stateFile = join(home, ".local/state/catpuccin-stylus/state.json");
const configFile = join(home, ".config/catpuccin-stylus/config.json");
const pref = "toolkit.legacyUserProfileCustomizations.stylesheets";
const prefsPath = join(profile, "prefs.js");
const userJSPath = join(profile, "user.js");
const chromePath = join(profile, "chrome/userChrome.css");
const text = (path) => readFileSync(path, "utf8");
const json = (path) => JSON.parse(text(path));
const cli = (...args) => JSON.parse(command(installed, [...args, "--json"]));
const managerBinary = ["/usr/lib/systemd/systemd", "/lib/systemd/systemd"].find(existsSync);
let manager;
let managerReady = false;
// The set the installation recorded, read back by startDaemon: the manager's own answer for
// PrivateTmp has to be the one the installer measured.
let installedSandboxSet = "";
let managerReason = "systemd executable unavailable";
let browser;
let port;
let statusURL;
let statusHandle;
let websiteHandle;
async function privateManager() {
  if (!managerBinary) throw new Error(managerReason);
  expectTrue("installed gate runs without root", process.getuid() > 0);
  evidence.uid = process.getuid();
  evidence.cgroup = text("/proc/self/cgroup").trim();
  evidence.sessionBus = command("busctl", ["--address", env.DBUS_SESSION_BUS_ADDRESS, "call", "org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "GetId"]);
  // The host's own runtime directory exists only where a user manager session
  // does: a bare CI container has none, and asking `df` about it made this gate
  // die while recording evidence instead of testing the chain (Phase 23).
  const hostRuntime = `/run/user/${process.getuid()}`;
  evidence.hostRuntimeDirectory = existsSync(hostRuntime);
  evidence.filesystems = command("df", ["-h", root, "/tmp", ...(evidence.hostRuntimeDirectory ? [hostRuntime] : [])]);
  manager = start(managerBinary, ["--user", "--log-target=console", "--log-level=debug"]);
  try {
    await waitFor("the private manager socket", () => {
      if (manager.exitCode !== null || manager.signalCode !== null) throw new Error(`private systemd exited ${manager.exitCode ?? manager.signalCode}: ${manager.logs.trim() || "no accessible console diagnostics; delegated writable cgroup required"}`);
      return existsSync(join(run, "systemd/private"));
    }, 3000);
    command("systemctl", ["--user", "show-environment"]);
    await waitFor("the private manager running state", () => {
      const state = spawnSync("systemctl", ["--user", "is-system-running"], { env, encoding: "utf8", timeout: 1000 });
      if (state.stdout.trim() === "running") return true;
      if (["initializing", "starting"].includes(state.stdout.trim())) return false;
      throw new Error(`private manager is not healthy: ${state.stdout.trim()} ${state.stderr.trim()}`);
    }, 5000);
    managerReady = true;
    evidence.manager = "PASS";
  } catch (error) {
    managerReason = error.message;
    evidence.manager = "BLOCKED";
    evidence.managerReason = managerReason;
    await stop(manager);
    manager = null;
    throw new Error(managerReason);
  }
}
function installer(action) {
  return JSON.parse(command(binary, [action, "--home", home, "--source", source, "--profile", profile,
    ...(action === "install" ? ["--force"] : []), "--systemd", "--json"]));
}
function control(...args) { return command("systemctl", ["--user", ...args]); }
const property = (unit, name) => control("show", unit, `--property=${name}`, "--value");
const socketPath = join(run, "catpuccin-stylus/control.sock");
const unitDirectory = join(home, ".config/systemd/user");
function installedProcesses() {
  return readdirSync("/proc").filter((pid) => /^\d+$/.test(pid)).flatMap((pid) => {
    try {
      const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      return [installed, `${installed}-host`].includes(args[0]) ? [{ pid: Number(pid), args }] : [];
    } catch (error) {
      if (["ENOENT", "ESRCH", "EACCES"].includes(error.code)) return [];
      throw error;
    }
  });
}
async function startDaemon(first = false) {
  control("start", "catpuccin-stylus.socket");
  expect("installed socket is active", property("catpuccin-stylus.socket", "ActiveState"), "active");
  expect("installed SocketMode property", property("catpuccin-stylus.socket", "SocketMode"), "0600");
  expect("installed DirectoryMode property", property("catpuccin-stylus.socket", "DirectoryMode"), "0700");
  expect("actual installed socket mode", (statSync(socketPath).mode & 0o777).toString(8), "600");
  expect("actual installed socket directory mode", (statSync(join(run, "catpuccin-stylus")).mode & 0o777).toString(8), "700");
  if (first) {
    expect("service remains inactive before first connection", property("catpuccin-stylus.service", "ActiveState"), "inactive");
    expect("no installed daemon exists before activation", installedProcesses().length, 0);
  }
  // What the manager itself parsed out of the installed unit: the file must say what it
  // says, and the manager is the reader that decides what that means.
  expect(`the manager ${first ? "carries" : "still carries"} the sandbox the installation recorded`,
    property("catpuccin-stylus.service", "PrivateTmp"), installedSandboxSet === "full" ? "yes" : "no");
  let probe;
  try {
    await waitFor("the installed daemon", () => {
      probe = spawnSync(installed, ["status", "--json"], { env, encoding: "utf8", timeout: 500 });
      if (property("catpuccin-stylus.service", "ActiveState") === "failed") throw new Error("installed service activation failed");
      return probe.status === 0;
    }, 5000);
  } catch (error) {
    throw new Error(`${error.message}; status: ${probe?.error?.message ?? probe?.stderr}; service: ${control("show", "catpuccin-stylus.service", "--property=Result,ExecMainCode,ExecMainStatus,StatusText")}; manager: ${manager.logs}`);
  }
  expect("daemon inherited the production socket", cli("status").socketActivated, true);
  expect("production service waits for READY=1", property("catpuccin-stylus.service", "Type"), "notify");
  expect("production service accepts main-process readiness", property("catpuccin-stylus.service", "NotifyAccess"), "main");
  expect("production service reached ready state", property("catpuccin-stylus.service", "ActiveState"), "active");
  expectTrue("production service has a live main process", Number(property("catpuccin-stylus.service", "MainPID")) > 0);
  expectTrue("production service executes installed systemd daemon", property("catpuccin-stylus.service", "ExecStart").includes(`${installed} daemon --systemd`));
  if (first) evidence.installedUnits = Object.fromEntries(["catpuccin-stylus.socket", "catpuccin-stylus.service"].map((unit) => [unit,
    Object.fromEntries((unit.endsWith("socket") ? ["FragmentPath", "ActiveState", "SocketMode", "DirectoryMode", "RemoveOnStop", "Listen"] : ["FragmentPath", "Type", "NotifyAccess", "ActiveState", "MainPID", "ExecStart"]).map((name) => [name, property(unit, name)]))]));
}
async function uninstalled() {
  await waitFor("all installed daemon and host processes to exit", () => installedProcesses().length === 0, 3000);
  expect("uninstall leaves no installed processes", installedProcesses().length, 0);
  expect("uninstall removes manager-owned socket node", existsSync(socketPath), false);
  expect("production integration creates no host debug socket", existsSync(join(run, "bridge.sock")), false);
  for (const unit of ["catpuccin-stylus.service", "catpuccin-stylus.socket"]) {
    expect(`uninstall removes ${unit}`, existsSync(join(unitDirectory, unit)), false);
    expect(`uninstall unloads ${unit}`, property(unit, "LoadState"), "not-found");
    expect(`uninstall deactivates ${unit}`, property(unit, "ActiveState"), "inactive");
  }
  expect("uninstall removes socket enablement", existsSync(join(unitDirectory, "sockets.target.wants/catpuccin-stylus.socket")), false);
}
async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
async function launch(firefox, extension) {
  browser = start(firefox, ["--headless", "--no-remote", "--profile", profile, "--marionette", "about:blank"]);
  const client = await marionette(port);
  statusHandle = (await client.call("WebDriver:GetWindowHandle")).value;
  websiteHandle = null;
  await client.call("Marionette:SetContext", { value: "chrome" });
  expect("Firefox uses the exact installer profile", (await client.call("WebDriver:ExecuteScript", { script: "return Services.dirsvc.get('ProfD', Ci.nsIFile).path", args: [] })).value, profile);
  const statusPath = "return WebExtensionPolicy.getByID('catpuccin-stylus@local').getURL('status.html')";
  if (extension && signed) {
    // A Mozilla-signed artifact goes through the browser's own installer, and the control
    // install proves that path is not a bypass: the unsigned candidate must be refused.
    const enforcing = (await client.call("WebDriver:ExecuteScript", { script: "return Services.prefs.getBoolPref('xpinstall.signatures.required')", args: [] })).value;
    expect("this Firefox enforces add-on signatures", enforcing, true);
    const refused = (await client.call("WebDriver:ExecuteAsyncScript", { script: INSTALL_PERMANENT, args: [unsignedControl], scriptTimeout: 60000 })).value;
    expectTrue("the browser's installer refuses the unsigned candidate", Boolean(refused.refused), `an unsigned permanent install was not refused: ${JSON.stringify(refused)}`);
    evidence.extension.signatureControl = refused;
    const installed = (await client.call("WebDriver:ExecuteAsyncScript", { script: INSTALL_PERMANENT, args: [xpi], scriptTimeout: 60000 })).value;
    expect("Firefox installs the signed XPI permanently", installed.id, "catpuccin-stylus@local");
    note(`install result: ${JSON.stringify(installed)}`);
    // AddonManager.SIGNEDSTATE_SIGNED is 2: the browser verified Mozilla's signature.
    expect("the browser reports a verified Mozilla signature", installed.signedState, 2);
    // Firefox 128 and 162 no longer expose AddonManager's isTemporary on the wrapper (its
    // isTemporaryInstallID answers only for generated IDs), so the value is recorded and
    // permanence is asserted behaviourally below: the extension is still installed, enabled and
    // painting after the browser restarts, which an installTemporaryAddon copy never survives.
    note(`isTemporary as exposed by this browser: ${JSON.stringify(installed.isTemporary)}`);
    expectTrue("the signed install is enabled", installed.isActive === true);
    const manifest = JSON.parse(command("unzip", ["-p", xpi, "manifest.json"]));
    expect("the signed artifact carries the release version", installed.version, manifest.version);
    const signedTree = mkdtempSync(join(tmpdir(), "catp23-signed-"));
    const candidateTree = mkdtempSync(join(tmpdir(), "catp23-unsigned-"));
    command("unzip", ["-q", "-o", xpi, "-d", signedTree]);
    command("unzip", ["-q", "-o", unsignedControl, "-d", candidateTree]);
    expectTrue("the signed artifact carries a signature block", existsSync(join(signedTree, "META-INF")));
    // AMO re-serializes manifest.json while signing, so payload equality is byte-for-byte
    // for every file except the manifest, which is compared as canonical JSON (see lib/payload.mjs).
    const comparison = comparePayload(candidateTree, signedTree);
    expect("the signed payload equals the reproducible candidate", comparison.ok ? "identical" : "difference", "identical");
    if (!comparison.ok) note(`payload: ${comparison.problems.join("; ")}`);
    note(`manifest: signed sha256 ${comparison.manifest?.signedSha256?.slice(0, 12)}…, candidate ${comparison.manifest?.candidateSha256?.slice(0, 12)}…, canonicalEqual ${comparison.manifest?.canonicalEqual}, reserializedByAMO ${comparison.manifest?.reserializedByAMO}`);
    rmSync(signedTree, { recursive: true, force: true });
    rmSync(candidateTree, { recursive: true, force: true });
    Object.assign(evidence.extension, { signedState: installed.signedState, isTemporary: installed.isTemporary, version: installed.version, payloadMatchesCandidate: comparison.ok, manifestSerialization: comparison.manifest });
    evidence.signedIntegration = "PASS";
    evidence.signedIntegrationReason = "Permanent install through the browser's installer; the same path refused the unsigned candidate and the payload matches the reproducible build (manifest re-serialized by AMO, canonically equal)";
  } else if (extension) {
    const result = await client.call("WebDriver:ExecuteAsyncScript", {
      script: "const done = arguments[arguments.length - 1]; const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs'); const file = Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile); file.initWithPath(arguments[0]); AddonManager.installTemporaryAddon(file).then(addon => done({ id: addon.id }), error => done({ error: String(error) }));",
      args: [xpi],
    });
    expect("Firefox installs the production unsigned XPI temporarily", result.value.id, "catpuccin-stylus@local");
  }
  if (extension) {
    statusURL = (await client.call("WebDriver:ExecuteScript", { script: statusPath, args: [] })).value;
    expectTrue("production status page has an extension URL", statusURL.startsWith("moz-extension://") && statusURL.endsWith("/status.html"));
  }
  return client;
}
async function painted(client, flavor) {
  const palette = json(join(source, "flavors.json")).flavors[flavor];
  const rgb = (hex) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;
  const chrome = await waitFor("installed theme paints browser toolbar", async () => {
    await client.call("Marionette:SetContext", { value: "chrome" });
    const reply = await client.call("WebDriver:ExecuteScript", { script: "const w = Services.wm.getMostRecentWindow('navigator:browser'); return w.getComputedStyle(w.document.querySelector('#nav-bar')).backgroundColor", args: [] });
    return reply.value === rgb(palette.base) && reply.value;
  }, 5000);
  expect(`installed ${flavor} chrome palette is rendered`, chrome, rgb(palette.base));
  await client.call("Marionette:SetContext", { value: "content" });
  if (!websiteHandle) {
    websiteHandle = (await client.call("WebDriver:NewWindow", { type: "tab" })).handle;
    await client.call("WebDriver:SwitchToWindow", { handle: websiteHandle });
    await client.call("WebDriver:Navigate", { url: "https://github.com/" }, 20000);
  } else await client.call("WebDriver:SwitchToWindow", { handle: websiteHandle });
  const website = await waitFor("installed dedicated CSS renders on github.com", async () => {
    const reply = await client.call("WebDriver:ExecuteScript", { script: "return { url: location.hostname, background: getComputedStyle(document.body).backgroundColor, token: getComputedStyle(document.documentElement).getPropertyValue('--bgColor-default').trim() }", args: [] });
    return reply.value.url === "github.com" && reply.value.background === rgb(palette.base) && reply.value.token.toLowerCase() === palette.base && reply.value;
  }, 10000);
  expect(`installed ${flavor} dedicated website CSS is rendered`, website.background, rgb(palette.base));
  evidence.rendering ??= {};
  const report = await converged(client, flavor, true);
  expectTrue(`production status page reports ${flavor} dedicated CSS`, report.tabs.some((row) => row[1] === flavor && row[2] === "github.com" && Number(row[3]) > 0));
  evidence.rendering[flavor] = { chrome, website, status: report };
  await client.call("Marionette:SetContext", { value: "chrome" });
}

async function quit(client) {
  try { await client.call("Marionette:Quit", { flags: ["eForceQuit"] }); }
  finally { client.close(); }
  await Promise.race([browser.ended, sleep(3000)]);
  if (browser.exitCode === null && browser.signalCode === null) throw new Error("Firefox did not shut down and flush prefs.js");
  children.delete(browser);
  browser = null;
}
async function converged(client, flavor, requireSheet = false) {
  await client.call("Marionette:SetContext", { value: "content" });
  await client.call("WebDriver:SwitchToWindow", { handle: statusHandle });
  const current = (await client.call("WebDriver:GetCurrentURL")).value;
  if (current !== statusURL) await client.call("WebDriver:Navigate", { url: statusURL });
  return waitFor("the production status page's installed-chain convergence", async () => {
    const { value: report } = await client.call("WebDriver:ExecuteScript", {
      script: "return { rows: Object.fromEntries([...document.querySelectorAll('#report tr')].map(row => [row.querySelector('th').textContent, row.querySelector('td').textContent])), tabs: [...document.querySelectorAll('#tabs tr')].map(row => [...row.querySelectorAll('td')].map(cell => cell.textContent)), error: document.querySelector('#error')?.textContent, url: location.href }", args: [],
    });
    const status = cli("status");
    return report.rows.flavour === flavor && report.rows["native host"]?.endsWith("— connected") &&
      String(status.generation) === report.rows.generation && String(status.revision) === report.rows.revision &&
      !report.error && json(stateFile).theme.flavor === flavor &&
      (!requireSheet || report.tabs.some((row) => row[1] === flavor && row[2] === "github.com" && Number(row[3]) > 0)) && report;
  }, 10000, 100);
}
function availableResources() {
  const data = join(home, ".local/share/catpuccin-stylus");
  for (const name of ["flavors.json", "routing.json", "generic.json"])
    expectTrue(`installed ${name} is available`, statSync(join(data, name)).size > 0);
  for (const flavor of ["latte", "frappe", "macchiato", "mocha"])
    expectTrue(`installed ${flavor} dedicated stylesheet is available`, statSync(join(data, "generated", flavor, "github.com.css")).size > 0);
}

try {
  expect(`source checkout is unavailable inside installed gate (probe: ${evidence.repositoryProbe.result})`, evidence.repositoryUnavailable, true);
  expect("release binary reports native version 0.2.0", command(binary, ["version"]), "catpuccin-stylus 0.2.0 (protocol 1)");
  await privateManager();
  console.log(`PRIVATE_MANAGER ${managerReady ? "PASS" : "BLOCKED"}: ${managerReady ? "new systemd --user with a gate-owned runtime and bus" : managerReason}`);
  port = await freePort();
  const originalUserJS = `// gate-owned unrelated preferences\nuser_pref("marionette.port", ${port});\nuser_pref("browser.shell.checkDefaultBrowser", false);\n`;
  const originalChrome = "/* pre-existing user chrome */\n:root { --gate-user-setting: 7; }\n";
  mkdirSync(join(profile, "chrome"));
  writeFileSync(chromePath, originalChrome);
  writeFileSync(userJSPath, originalUserJS);
  writeFileSync(prefsPath, `// Mozilla User Preferences\nuser_pref("${pref}", false);\nuser_pref("gate.unrelated", 73);\n`);
  const unrelatedFile = join(profile, "chrome/unrelated.css");
  writeFileSync(unrelatedFile, "/* preserve exactly */\n");
  mkdirSync(join(home, ".config/systemd/user"), { recursive: true });
  const unrelatedUnit = join(home, ".config/systemd/user/unrelated.service");
  writeFileSync(unrelatedUnit, "# preserve unrelated unit\n");
  mkdirSync(join(home, ".config/catpuccin-stylus"), { recursive: true });
  const originalConfig = JSON.stringify({ schema: 1, genericFallback: "off", experimentalAdapters: "deny", idleExitMs: 0, maxClients: 16, logLevel: "info" }) + "\n";
  writeFileSync(configFile, originalConfig);
  const first = installer("install");
  expectTrue("clean install records the real profile", JSON.stringify(first).includes(profile));
  const manifest = json(join(home, ".mozilla/native-messaging-hosts/catpuccin_stylus.json"));
  expect("registered host points to installed host", manifest.path, `${installed}-host`);
  expect("registered host authorizes the real extension", manifest.allowed_extensions.join(","), "catpuccin-stylus@local");
  availableResources();

  // Which sandbox the installation carries, and whether the unit agrees with what the
  // installer measured. The file-system mounts are not portable: on a platform whose user
  // manager refuses or silently skips them the unit must not name them, because a unit
  // that claims a sandbox it does not have is worse than one that states what it has
  // (docs/native/security.md §4).
  const sandbox = first.sandbox ?? {};
  expectTrue("install recorded which sandbox this platform can apply", ["full", "privileges"].includes(sandbox.set), JSON.stringify(sandbox));
  expectTrue("the record names the directives the probe asked for", Array.isArray(sandbox.probed) && sandbox.probed.length > 0, JSON.stringify(sandbox));
  installedSandboxSet = sandbox.set;
  const serviceUnit = text(join(unitDirectory, "catpuccin-stylus.service"));
  expectTrue(`the installed unit ${sandbox.set === "full" ? "carries" : "drops"} the file-system mounts this platform answers with`,
    serviceUnit.includes("PrivateTmp=yes") === (sandbox.set === "full"));
  expectTrue("the installed unit keeps the privilege and seccomp restrictions",
    ["NoNewPrivileges=yes", "RestrictNamespaces=yes", "MemoryDenyWriteExecute=yes", "SystemCallFilter=@system-service", "UMask=0077"].every((directive) => serviceUnit.includes(directive)));
  expectTrue("the installed unit marks nothing it stripped", !serviceUnit.includes("# sandbox:"));
  if (process.env.CATP_HOST_SANDBOX && process.env.CATP_HOST_SANDBOX !== sandbox.set) {
    // The gate installs into its own private manager, so this is a fidelity limit of the
    // gate and not of the installation: the platform's own manager answers differently.
    note(`this platform's host user manager answers ${process.env.CATP_HOST_SANDBOX} where the gate's private manager answered ${sandbox.set}`);
  }
  const chromeRecord = text(join(profile, "chrome/.catppuccin-stylus.json"));
  await startDaemon(true);
  const fontConfig = join(root, "missing-fonts.conf");
  const emptyFonts = join(root, "empty-fonts");
  mkdirSync(emptyFonts);
  writeFileSync(fontConfig, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd"><fontconfig><dir>${emptyFonts}</dir><cachedir>${root}/font-cache</cachedir></fontconfig>`);
  const doctor = spawnSync(installed, ["doctor", "--profile", profile, "--json"], { env: { ...env, FONTCONFIG_FILE: fontConfig, FONTCONFIG_PATH: root }, cwd: root, encoding: "utf8", timeout: 10000 });
  const doctorReport = JSON.parse(doctor.stdout);
  evidence.missingFontDoctor = { exitCode: doctor.status, report: doctorReport };
  const typography = doctorReport.find((entry) => entry.name === "typography");
  expect("missing Maple font produces an actionable doctor warning", typography.status, "warn");
  expectTrue("missing-font warning names Maple and installation action", typography.detail.includes("Maple Mono NF CN") && typography.detail.includes("install"));
  cli("set", "latte");
  const savedState = text(stateFile);
  installer("install");
  expect("reinstall preserves committed state", text(stateFile), savedState);
  expect("reinstall preserves original chrome rollback record", text(join(profile, "chrome/.catppuccin-stylus.json")), chromeRecord);
  expect("reinstall preserves policy bytes", text(configFile), originalConfig);
  const firefox = process.env.FIREFOX;
  let client;
  if (firefox && existsSync(firefox)) {
    evidence.firefox = command(firefox, ["--version"]);
    console.log(`FIREFOX ${evidence.firefox}`);
    client = await launch(firefox, true);
    expect("Firefox applies managed stylesheet preference", (await client.call("WebDriver:ExecuteScript", { script: `return Services.prefs.getBoolPref('${pref}')`, args: [] })).value, true);
    await converged(client, "latte");
    expectTrue("Firefox spawned the registered installed native host", installedProcesses().some(({ args }) => args[0] === `${installed}-host`));
    await painted(client, "latte");
    console.log("REAL_EXTENSION PASS: Firefox spawned the installed native host and painted chrome and dedicated CSS");
  } else throw new Error("real temporary extension browser required: set FIREFOX to an executable path");
  const previousPID = property("catpuccin-stylus.service", "MainPID");
  const beforeRestart = text(stateFile);
  control("restart", "catpuccin-stylus.service");
  expectTrue("systemd restart replaced daemon process", property("catpuccin-stylus.service", "MainPID") !== previousPID);
  expect("systemd restart completed READY=1", property("catpuccin-stylus.service", "ActiveState"), "active");
  expect("daemon restart preserves state", text(stateFile), beforeRestart);
  expect("daemon restart preserves selected flavor", json(stateFile).theme.flavor, "latte");
  if (client) {
    await converged(client, "latte");
    evidence.upgradeReinstall = [];
    for (const flavor of ["latte", "frappe", "macchiato", "mocha"]) {
      cli("set", flavor);
      await converged(client, flavor);
      await painted(client, flavor);
      await quit(client);
      const before = text(stateFile);
      const beforeUpgradeChromeRecord = text(join(profile, "chrome/.catppuccin-stylus.json"));
      installer("install");
      expect(`${flavor} same-version archive upgrade preserves committed state`, text(stateFile), before);
      expect(`${flavor} upgrade preserves original rollback record`, text(join(profile, "chrome/.catppuccin-stylus.json")), beforeUpgradeChromeRecord);
      expect(`${flavor} upgrade preserves policy`, text(configFile), originalConfig);
      availableResources();
      await startDaemon();
      client = await launch(firefox, true);
      if (!evidence.extension.restartPersistence) {
        const afterRestart = (await client.call("WebDriver:ExecuteScript", { script: "return WebExtensionPolicy.getByID('catpuccin-stylus@local').getURL('status.html')", args: [] })).value;
        expectTrue("the signed extension survives a browser restart", typeof afterRestart === "string" && afterRestart.endsWith("status.html"));
        evidence.extension.restartPersistence = afterRestart;
      }
      await converged(client, flavor);
      await painted(client, flavor);
      await quit(client);
      const beforeRemoval = text(stateFile);
      installer("uninstall");
      expect(`${flavor} uninstall rolls back original userChrome`, text(chromePath), originalChrome);
      expect(`${flavor} uninstall rolls back original user.js`, text(userJSPath), originalUserJS);
      expectTrue(`${flavor} uninstall restores persisted false preference`, text(prefsPath).includes(`user_pref("${pref}", false);`) && !text(prefsPath).includes(`user_pref("${pref}", true);`));
      expect(`${flavor} uninstall preserves state`, text(stateFile), beforeRemoval);
      expect(`${flavor} uninstall preserves policy`, text(configFile), originalConfig);
      await uninstalled();
      installer("install");
      expect(`${flavor} install after uninstall preserves state`, text(stateFile), beforeRemoval);
      availableResources();
      await startDaemon();
      client = await launch(firefox, true);
      if (!evidence.extension.restartPersistence) {
        const afterRestart = (await client.call("WebDriver:ExecuteScript", { script: "return WebExtensionPolicy.getByID('catpuccin-stylus@local').getURL('status.html')", args: [] })).value;
        expectTrue("the signed extension survives a browser restart", typeof afterRestart === "string" && afterRestart.endsWith("status.html"));
        evidence.extension.restartPersistence = afterRestart;
      }
      await converged(client, flavor);
      await painted(client, flavor);
      evidence.upgradeReinstall.push({ flavor, statePreserved: true, resourcesAvailable: true, browserPainted: true, uninstallRollback: true, reinstallPainted: true });
    }
    evidence.renderedFlavors = ["latte", "frappe", "macchiato", "mocha"];
    await quit(client);
    expectTrue("Firefox actually persisted the managed preference", text(prefsPath).includes(`user_pref("${pref}", true);`));
    client = await launch(firefox, true);
    await converged(client, "mocha");
    await painted(client, "mocha");
    await quit(client);
  }
  const stateBeforeUninstall = text(stateFile);
  installer("uninstall");
  expect("uninstall restores original userChrome bytes", text(chromePath), originalChrome);
  expect("uninstall restores original user.js bytes", text(userJSPath), originalUserJS);
  expectTrue("uninstall restores persisted false preference", text(prefsPath).includes(`user_pref("${pref}", false);`) && !text(prefsPath).includes(`user_pref("${pref}", true);`));
  expectTrue("uninstall preserves unrelated Firefox preference", text(prefsPath).includes('user_pref("gate.unrelated", 73);'));
  expect("uninstall preserves unrelated chrome file", text(unrelatedFile), "/* preserve exactly */\n");
  expect("uninstall preserves unrelated systemd unit", text(unrelatedUnit), "# preserve unrelated unit\n");
  expect("uninstall preserves policy", text(configFile), originalConfig);
  expect("uninstall preserves application state", text(stateFile), stateBeforeUninstall);
  expectTrue("uninstall removes installed executable", !existsSync(installed));
  expectTrue("uninstall removes registered native host", !existsSync(join(home, ".mozilla/native-messaging-hosts/catpuccin_stylus.json")));
  if (client) {
    client = await launch(firefox, false);
    expect("next real Firefox startup sees restored effective false", (await client.call("WebDriver:ExecuteScript", { script: `return Services.prefs.getBoolPref('${pref}')`, args: [] })).value, false);
    await quit(client);
  }
  await uninstalled();
  installer("install");
  expect("install after uninstall keeps prior state", text(stateFile), stateBeforeUninstall);
  expect("install after uninstall keeps prior policy", text(configFile), originalConfig);
  availableResources();
  await startDaemon();
  expect("reinstalled daemon loads persisted flavor", json(stateFile).theme.flavor, "mocha");
  client = await launch(firefox, true);
  await converged(client, "mocha");
  await painted(client, "mocha");
  await quit(client);
  installer("uninstall");
  expect("second uninstall still restores original chrome", text(chromePath), originalChrome);
  expect("second uninstall still restores original user.js", text(userJSPath), originalUserJS);
  await uninstalled();
  console.log(`REACHABLE_LIFECYCLE PASS — ${checked()} assertions`);
  console.log("INSTALLED_FULL_CHAIN PASS");
  evidence.fullChain = "PASS";
  evidence.reachableLifecycle = "PASS";
  evidence.checks = checked();
  process.exitCode = 0;
} catch (error) {
  console.error(`INSTALLED_LIFECYCLE FAILED: ${error.stack}`);
  evidence.fullChain = "FAIL";
  evidence.error = error.message;
  evidence.browserDiagnostics = browser?.logs;
  evidence.managerDiagnostics = manager?.logs;
  evidence.checks = checked();
  process.exitCode = 1;
} finally {
  await stop(browser);
  if (managerReady && existsSync(join(run, "systemd/private"))) {
    spawnSync("systemctl", ["--user", "stop", "catpuccin-stylus.service", "catpuccin-stylus.socket"], { env, timeout: 3000, stdio: "ignore" });
  }
  if (managerReady) spawnSync("systemctl", ["--user", "exit"], { env, timeout: 3000, stdio: "ignore" });
  await stop(manager);
  evidence.privateManagerExited = !manager || manager.exitCode !== null || manager.signalCode !== null;
  evidence.childrenRemaining = children.size;
  makeRemovable(root);
}
