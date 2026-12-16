#!/usr/bin/env node
// Exit 0: real isolated manager + installed chain PASS; 2: BLOCKED; 1: defect.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, readdirSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { connect, createServer } from "node:net";
import { once } from "node:events";
import { ROOT, buildBinary, tempTree, expect, expectTrue, checked, waitFor, sleep, onExit } from "./lib/harness.mjs";
import { marionette } from "./lib/marionette.mjs";

const evidence = { gate: "installed", fullChain: "RUNNING", checks: 0 };
if (process.env.NATIVE_EVIDENCE_DIR) {
  mkdirSync(process.env.NATIVE_EVIDENCE_DIR, { recursive: true });
  process.on("exit", () => writeFileSync(join(process.env.NATIVE_EVIDENCE_DIR, "installed.json"), JSON.stringify(evidence, null, 2) + "\n"));
}
const root = tempTree("catp20-installed-");
const home = join(root, "home");
const profile = join(home, "profile");
const run = join(home, "run");
for (const path of [home, profile, run]) mkdirSync(path, { recursive: true, mode: 0o700 });
const env = {
  ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"),
  XDG_STATE_HOME: join(home, ".local/state"), XDG_DATA_HOME: join(home, ".local/share"),
  XDG_BIN_HOME: join(home, ".local/bin"), XDG_RUNTIME_DIR: run,
  DBUS_SESSION_BUS_ADDRESS: `unix:path=${run}/bus`,
  SYSTEMD_BUS_ADDRESS: `unix:path=${run}/systemd/private`,
  CATPPUCCIN_STYLUS_SOCKET: "", CATPPUCCIN_STYLUS_STATE: "", CATPPUCCIN_STYLUS_CONFIG: "",
  CATPPUCCIN_STYLUS_DATA: "", CATPPUCCIN_STYLUS_FLAVORS: "", CATPPUCCIN_STYLUS_DEBUG: "1",
  CATPPUCCIN_STYLUS_HOST_SOCKET: join(run, "bridge.sock"), CATPPUCCIN_STYLUS_HOST_PROFILE: "installed-gate",
  MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1", MOZ_CRASHREPORTER_DISABLE: "1",
  SYSTEMD_UNIT_PATH: `${home}/.config/systemd/user:/usr/lib/systemd/user:/lib/systemd/user`,
};
const children = new Set();
function start(command, args) {
  const child = spawn(command, args, { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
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
  const result = spawnSync(file, args, { env, encoding: "utf8", timeout: 10000, ...options });
  if (result.status !== 0) throw new Error(`${file} ${args.join(" ")}: ${result.error?.message ?? result.stderr} (exit ${result.status})`);
  return result.stdout.trim();
}
const binary = buildBinary();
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
let managerReason = "systemd executable unavailable";
let daemon;
let browser;
let port;
const blocked = [];
async function privateManager() {
  if (!managerBinary) return;
  manager = start(managerBinary, ["--user", "--log-target=console"]);
  try {
    await waitFor("the private manager socket", () => {
      if (manager.exitCode !== null || manager.signalCode !== null) throw new Error(`private systemd exited ${manager.exitCode ?? manager.signalCode}: ${manager.logs.trim() || "no accessible console diagnostics; delegated writable cgroup required"}`);
      return existsSync(join(run, "systemd/private"));
    }, 3000);
    command("systemctl", ["--user", "show-environment"]);
    managerReady = true;
    evidence.manager = "PASS";
  } catch (error) {
    managerReason = error.message;
    evidence.manager = "BLOCKED";
    evidence.managerReason = managerReason;
    await stop(manager);
    manager = null;
  }
}
function installer(action) {
  return JSON.parse(command(binary, [action, "--home", home, "--source", ROOT, "--profile", profile,
    ...(action === "install" ? ["--force"] : []), ...(managerReady ? ["--systemd"] : []), "--json"]));
}
function control(...args) { return command("systemctl", ["--user", ...args]); }
async function startDaemon() {
  if (managerReady) control("start", "catpuccin-stylus.socket");
  else daemon = start(installed, ["daemon"]);
  await waitFor("the installed daemon", () => spawnSync(installed, ["status", "--json"], { env, encoding: "utf8", timeout: 500 }).status === 0, 5000);
}
function host(message) {
  return new Promise((resolve, reject) => {
    const socket = connect(env.CATPPUCCIN_STYLUS_HOST_SOCKET);
    const timer = setTimeout(() => { socket.destroy(); reject(new Error("host reply timeout")); }, 3000);
    let buffer = "";
    socket.on("error", reject);
    socket.on("connect", () => socket.write(JSON.stringify(message) + "\n"));
    socket.on("data", (chunk) => {
      buffer += chunk;
      if (!buffer.includes("\n")) return;
      clearTimeout(timer);
      socket.end();
      try { resolve(JSON.parse(buffer.split("\n")[0])); } catch (error) { reject(error); }
    });
    socket.on("close", () => clearTimeout(timer));
  });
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
  await client.call("Marionette:SetContext", { value: "chrome" });
  expect("Firefox uses the exact installer profile", (await client.call("WebDriver:ExecuteScript", { script: "return Services.dirsvc.get('ProfD', Ci.nsIFile).path", args: [] })).value, profile);
  if (extension) {
    const result = await client.call("WebDriver:ExecuteAsyncScript", {
      script: "const done = arguments[arguments.length - 1]; const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs'); const file = Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile); file.initWithPath(arguments[0]); AddonManager.installTemporaryAddon(file).then(addon => done({ id: addon.id }), error => done({ error: String(error) }));",
      args: [join(ROOT, "native/extension")],
    });
    expect("Firefox installs the real temporary extension", result.value.id, "catpuccin-stylus@local");
  }
  return client;
}
async function painted(client, flavor) {
  const palette = json(join(ROOT, "native/shared/flavors.json")).flavors[flavor];
  const rgb = (hex) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;
  await waitFor("installed theme paints browser toolbar", async () => {
    await client.call("Marionette:SetContext", { value: "chrome" });
    const reply = await client.call("WebDriver:ExecuteScript", { script: "const w = Services.wm.getMostRecentWindow('navigator:browser'); return w.getComputedStyle(w.document.querySelector('#nav-bar')).backgroundColor", args: [] });
    return reply.value === rgb(palette.base);
  }, 5000);
  expectTrue(`installed ${flavor} chrome palette is rendered`, true);
  await client.call("Marionette:SetContext", { value: "content" });
  await client.call("WebDriver:Navigate", { url: "https://github.com/" }, 20000);
  await waitFor("installed dedicated CSS renders on github.com", async () => {
    const state = await host({ type: "debug-tab-state" });
    const record = state.injected?.find((entry) => entry.slug === "github.com" && entry.flavor === flavor && entry.bytes > 0);
    if (!record) return false;
    const reply = await client.call("WebDriver:ExecuteScript", { script: "return { url: location.hostname, background: getComputedStyle(document.body).backgroundColor, token: getComputedStyle(document.documentElement).getPropertyValue('--bgColor-default').trim() }", args: [] });
    return reply.value.url === "github.com" && reply.value.background === rgb(palette.base) && reply.value.token.toLowerCase() === palette.base;
  }, 10000);
  expectTrue(`installed ${flavor} dedicated website CSS is rendered`, true);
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
async function converged(flavor) {
  return waitFor("the real extension's installed-chain convergence", async () => {
    if (!existsSync(env.CATPPUCCIN_STYLUS_HOST_SOCKET)) return false;
    // A socket node can outlive its previous host during a browser restart.
    // Only connection establishment is a readiness condition; reply errors fail.
    let extension;
    try { extension = await host({ type: "debug-tab-state" }); }
    catch (error) {
      if (error.code === "ECONNREFUSED" || error.code === "ENOENT") return false;
      throw error;
    }
    const status = cli("status");
    return extension.type === "debug" && !extension.error && extension.generation === status.generation && extension.revision === status.revision &&
      json(stateFile).theme.flavor === flavor && extension;
  }, 10000, 50);
}

try {
  await privateManager();
  if (!managerReady) blocked.push(`actual installed systemd chain: ${managerReason}`);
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
  expectTrue("installed host manifest points to installed host", json(join(home, ".mozilla/native-messaging-hosts/catpuccin_stylus.json")).path.startsWith(join(home, ".local/bin/")));
  const chromeRecord = text(join(profile, "chrome/.catppuccin-stylus.json"));
  await startDaemon();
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
    await converged("latte");
    await painted(client, "latte");
    console.log("REAL_EXTENSION PASS: Firefox spawned the installed native host and painted chrome and dedicated CSS");
  } else blocked.push("real temporary extension browser: set FIREFOX to an executable path");
  if (managerReady) control("restart", "catpuccin-stylus.service");
  else { await stop(daemon); daemon = null; await startDaemon(); }
  expect("daemon restart preserves selected flavor", json(stateFile).theme.flavor, "latte");
  if (client) {
    await converged("latte");
    cli("set", "frappe");
    await converged("frappe");
    await painted(client, "frappe");
    await quit(client);
    expectTrue("Firefox actually persisted the managed preference", text(prefsPath).includes(`user_pref("${pref}", true);`));
    client = await launch(firefox, true);
    await converged("frappe");
    await quit(client);
  } else {
    writeFileSync(prefsPath, text(prefsPath).replace(`user_pref("${pref}", false);`, `user_pref("${pref}", true);`));
    console.log("PREF_PERSISTENCE SIMULATED: no browser PASS claimed");
  }
  const stateBeforeUninstall = text(stateFile);
  if (!managerReady) { await stop(daemon); daemon = null; }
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
  if (managerReady) expect("uninstall stops installed socket", spawnSync("systemctl", ["--user", "is-active", "catpuccin-stylus.socket"], { env, encoding: "utf8" }).status, 3);
  installer("install");
  expect("install after uninstall keeps prior state", text(stateFile), stateBeforeUninstall);
  expect("install after uninstall keeps prior policy", text(configFile), originalConfig);
  await startDaemon();
  expect("reinstalled daemon loads persisted flavor", json(stateFile).theme.flavor, client ? "frappe" : "latte");
  if (!managerReady) { await stop(daemon); daemon = null; }
  installer("uninstall");
  expect("second uninstall still restores original chrome", text(chromePath), originalChrome);
  expect("second uninstall still restores original user.js", text(userJSPath), originalUserJS);
  console.log(`REACHABLE_LIFECYCLE PASS — ${checked()} assertions`);
  console.log(`INSTALLED_FULL_CHAIN ${blocked.length ? "BLOCKED" : "PASS"}${blocked.length ? ": " + blocked.join("; ") : ""}`);
  evidence.fullChain = blocked.length ? "BLOCKED" : "PASS";
  evidence.reachableLifecycle = "PASS";
  evidence.checks = checked();
  evidence.blocked = blocked;
  process.exitCode = blocked.length ? 2 : 0;
} catch (error) {
  console.error(`INSTALLED_LIFECYCLE FAILED: ${error.stack}`);
  evidence.fullChain = "FAIL";
  evidence.error = error.message;
  evidence.checks = checked();
  process.exitCode = 1;
} finally {
  await stop(browser);
  await stop(daemon);
  if (managerReady && existsSync(join(run, "systemd/private"))) {
    spawnSync("systemctl", ["--user", "stop", "catpuccin-stylus.service", "catpuccin-stylus.socket"], { env, timeout: 3000, stdio: "ignore" });
  }
  await stop(manager);
  makeRemovable(root);
}
