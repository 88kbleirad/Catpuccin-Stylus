#!/usr/bin/env node
// Two independent Firefox profiles against one daemon.
//
//   source "$POC_ROOT/env.sh"        # the runner's environment, daemon running
//   node tools/native/verify-profiles.mjs
//
// What it proves, in the order the Phase 16 brief asks for:
//
//   1. a second browser (its own profile, its own host, its own debug bridge) joins the
//      same daemon and reports the same committed revision;
//   2. a theme change made through the daemon reaches both, without a reload;
//   3. closing one browser leaves the other working and the daemon serving it;
//   4. a daemon restart preserves the selection, and the surviving browser converges on
//      the same generation and revision;
//   5. a relaunched profile converges on the newest revision too.
//
// It needs the environment run-firefox-go.sh wrote (POC_ROOT, FIREFOX, XDG_*,
// CATPPUCCIN_STYLUS_HOST_SOCKET) and starts the second browser itself, so nothing here
// touches the operator's profiles.
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { ROOT, checked, expect, expectTrue, note, section, sleep, waitFor } from "./lib/harness.mjs";

const POC_ROOT = process.env.POC_ROOT;
const FIREFOX = process.env.FIREFOX;
const hostA = process.env.CATPPUCCIN_STYLUS_HOST_SOCKET;
const binary = join(POC_ROOT ?? "", "bin", "catpuccin-stylus");
const daemonSocket = join(process.env.XDG_RUNTIME_DIR ?? "", "catpuccin-stylus", "control.sock");
const profileB = join(POC_ROOT ?? "", "profile-b");
const hostB = join(process.env.XDG_RUNTIME_DIR ?? "", "bridge-b.sock");

for (const [name, value] of Object.entries({ POC_ROOT, FIREFOX, CATPPUCCIN_STYLUS_HOST_SOCKET: hostA })) {
  if (!value) {
    console.error(`this gate needs ${name}; source the runner's env.sh first`);
    process.exit(2);
  }
}

const children = new Set();
const track = (child) => {
  children.add(child);
  return child;
};
// Each browser is started in its own process group: web-ext is only the parent, and
// Firefox — which is what has to go — is a grandchild.
function killGroup(child, signal) {
  if (!child) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      /* already gone */
    }
  }
}

process.on("exit", () => {
  for (const child of children) killGroup(child, "SIGKILL");
});

// The debug bridge is one JSON object per line; a fresh connection per question keeps the
// gate independent of the bridge's connection lifetime.
function askHost(socket, message, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const client = connect(socket);
    let buffer = "";
    const timer = setTimeout(() => {
      client.destroy();
      reject(new Error(`no answer on ${socket} within ${timeoutMs}ms`));
    }, timeoutMs);
    client.on("connect", () => client.write(`${JSON.stringify(message)}\n`));
    client.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      clearTimeout(timer);
      client.destroy();
      try {
        resolve(JSON.parse(buffer.slice(0, newline)));
      } catch (error) {
        reject(new Error(`the bridge answered with something that is not JSON: ${error.message}`));
      }
    });
    client.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function runCli(args) {
  return execFileSync(binary, args, {
    encoding: "utf8",
    env: { ...process.env, CATPPUCCIN_STYLUS_SOCKET: "" },
  });
}

function daemonStatus() {
  return JSON.parse(runCli(["status", "--json"]));
}

// stateOf is what the bridge's host currently believes it must paint.
async function stateOf(socket) {
  const reply = await askHost(socket, { type: "get-state" });
  if (reply.type !== "state") throw new Error(`get-state on ${socket} answered ${JSON.stringify(reply)}`);
  return reply;
}

function startBrowser(profile, hostSocket, label) {
  // web-ext refuses to run against a profile directory that does not exist yet (it copies
  // the profile before starting Firefox), so the gate creates it — which is also what the
  // runner does for the first browser.
  mkdirSync(profile, { recursive: true });
  const child = track(
    spawn("npm", ["exec", "--yes", "web-ext", "--", "run", "--source-dir", process.env.CATPPUCCIN_STYLUS_TEST_EXTENSION, "--firefox", FIREFOX, "--firefox-profile", profile, "--no-reload"], {
      env: { ...process.env, CATPPUCCIN_STYLUS_HOST_SOCKET: hostSocket, CATPPUCCIN_STYLUS_HOST_PROFILE: label },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    }),
  );
  const log = [];
  child.stdout.on("data", (chunk) => log.push(chunk.toString()));
  child.stderr.on("data", (chunk) => log.push(chunk.toString()));
  return { child, log: () => log.join("") };
}

// firefoxFor finds the browser that owns one debug bridge: the host names its socket in
// its environment, and its parent is the Firefox that started it. web-ext copies the
// profile into a temporary directory and starts the browser outside the process group it
// was given, so the group alone cannot identify it.
function firefoxFor(bridgeSocket) {
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      if (!readFileSync(`/proc/${entry}/cmdline`, "utf8").includes("catpuccin-stylus-host")) continue;
      if (!readFileSync(`/proc/${entry}/environ`, "utf8").includes(`CATPPUCCIN_STYLUS_HOST_SOCKET=${bridgeSocket}`)) continue;
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      const parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      if (parent > 1) return parent;
    } catch {
      /* the process went away between readdir and read */
    }
  }
  return null;
}

function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// hostsOn counts the hosts that name one bridge in their environment, which is what
// "this browser is gone" really means: Firefox re-spawns a host whenever its extension
// reconnects, so a removed socket file is not enough.
function hostsOn(bridgeSocket) {
  let count = 0;
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      if (!readFileSync(`/proc/${entry}/cmdline`, "utf8").includes("catpuccin-stylus-host")) continue;
      if (readFileSync(`/proc/${entry}/environ`, "utf8").includes(`CATPPUCCIN_STYLUS_HOST_SOCKET=${bridgeSocket}`)) count += 1;
    } catch {
      /* the process went away between readdir and read */
    }
  }
  return count;
}

// descendants lists a process and everything below it, so the gate can stop exactly the
// tree it started: npm → sh → web-ext → Firefox, whatever process group web-ext chose.
function descendants(root) {
  const children = new Map();
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      const parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(Number(entry));
    } catch {
      /* gone */
    }
  }
  const found = [];
  const queue = [root];
  while (queue.length) {
    const current = queue.shift();
    found.push(current);
    for (const child of children.get(current) ?? []) queue.push(child);
  }
  return found;
}

function signalTree(root, signal, except = new Set()) {
  for (const pid of descendants(root)) {
    if (pid === 1 || except.has(pid)) continue;
    try {
      process.kill(pid, signal);
    } catch {
      /* gone */
    }
  }
}

// stopBrowser stops one browser and proves it: this Firefox ignores a polite SIGTERM, so
// the gate escalates and waits until neither the browser process nor a host naming its
// bridge is left.
async function stopBrowser(child, bridgeSocket, label) {
  const firefox = firefoxFor(bridgeSocket);
  // The tree the gate started, its process group, and the browser the host pointed at: one
  // of the three always exists, and stopping all of them is what makes the wait settle.
  signalTree(child.pid, "SIGTERM");
  killGroup(child, "SIGTERM");
  for (const pid of [firefox]) {
    if (pid) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        /* gone */
      }
    }
  }
  await sleep(2000);
  signalTree(child.pid, "SIGKILL");
  killGroup(child, "SIGKILL");
  if (alive(firefox)) {
    try {
      process.kill(firefox, "SIGKILL");
    } catch {
      /* gone */
    }
  }
  await waitFor(`${label} to stop`, async () => !alive(firefox) && hostsOn(bridgeSocket) === 0, 20000, 100);
}

async function waitForBridge(socket, browser, timeoutMs = 120000) {
  try {
    await waitFor(`the host bridge ${socket}`, async () => existsSync(socket), timeoutMs);
  } catch (error) {
    throw new Error(`${error.message}; the browser said:\n${(browser?.log() ?? "").split("\n").slice(-12).join("\n")}`);
  }
  await waitFor("the host to have a state", async () => {
    try {
      return (await stateOf(socket)).revision !== undefined;
    } catch {
      return false;
    }
  }, timeoutMs);
}

section("1. a second profile joins the same daemon");
{
  const before = daemonStatus();
  expectTrue("the daemon is the one the first browser uses", before.socket === daemonSocket, before.socket);
  const first = await stateOf(hostA);
  note(`profile A: ${first.flavor} at revision ${first.revision}, generation ${first.generation}`);

  const browserB = startBrowser(profileB, hostB, "profile-b");
  await waitForBridge(hostB, browserB);
  await waitFor("both profiles to reach the daemon's current revision", async () => {
    const current = daemonStatus();
    const [left, right] = await Promise.all([stateOf(hostA), stateOf(hostB)]);
    return left.revision === current.revision && right.revision === current.revision;
  }, 20000);
  const joined = await stateOf(hostA);
  const second = await stateOf(hostB);
  expect("both profiles report the same revision", second.revision, joined.revision);
  expect("both report the same generation", second.generation, joined.generation);
  expect("both report the same flavour", second.flavor, joined.flavor);
  await waitFor("two subscribed hosts", async () => daemonStatus().subscribers >= 2, 20000, 200);
  expectTrue("the daemon counts two subscribers", daemonStatus().subscribers >= 2, `${daemonStatus().subscribers}`);

  section("2. one change reaches both");
  runCli(["set", "latte"]);
  const revision = daemonStatus().revision;
  await waitFor("both hosts to carry the new revision", async () => {
    const [a, b] = await Promise.all([stateOf(hostA), stateOf(hostB)]);
    return a.revision === revision && b.revision === revision;
  }, 20000);
  const [a, b] = await Promise.all([stateOf(hostA), stateOf(hostB)]);
  expect("profile A carries the committed revision", a.revision, revision);
  expect("profile B carries it too", b.revision, revision);
  expect("profile A paints latte", a.flavor, "latte");
  expect("profile B paints latte", b.flavor, "latte");
  note("both hosts were pushed by the daemon, not polled by the gate");
  for (const flavor of ["mocha", "macchiato", "frappe", "latte"]) {
    runCli(["set", flavor]);
    const committed = daemonStatus().revision;
    await waitFor(`${flavor} in both profiles`, async () => {
      const [left, right] = await Promise.all([stateOf(hostA), stateOf(hostB)]);
      return left.revision === committed && right.revision === committed && left.flavor === flavor && right.flavor === flavor;
    }, 20000);
    expect(`both profiles paint ${flavor}`, `${(await stateOf(hostA)).flavor}/${(await stateOf(hostB)).flavor}`, `${flavor}/${flavor}`);
  }
  const settledRevision = daemonStatus().revision;

  section("3. closing one profile leaves the other alone");
  await stopBrowser(browserB.child, hostB, "profile B");
  await waitFor("the second host to go", async () => !existsSync(hostB), 30000, 100);
  await waitFor("one subscriber left", async () => daemonStatus().subscribers <= 1, 20000, 200);
  const survivor = await stateOf(hostA);
  expect("the surviving profile still answers", survivor.flavor, "latte");
  expect("…at the same revision", survivor.revision, settledRevision);
  runCli(["set", "frappe"]);
  await waitFor("the survivor to follow the daemon", async () => (await stateOf(hostA)).flavor === "frappe", 20000);
  expect("a change made with one profile closed still reaches the survivor", (await stateOf(hostA)).flavor, "frappe");

  section("4. a daemon restart preserves the state");
  const stateBefore = JSON.parse(readFileSync(join(process.env.XDG_STATE_HOME ?? "", "catpuccin-stylus", "state.json"), "utf8"));
  const pidFile = join(POC_ROOT, "daemon.pid");
  const oldPid = Number(readFileSync(pidFile, "utf8").trim());
  process.kill(oldPid, "SIGTERM");
  await waitFor("the old daemon to leave", async () => {
    try {
      process.kill(oldPid, 0);
      return false;
    } catch {
      return true;
    }
  }, 15000);
  await waitFor("its socket to go", async () => !existsSync(daemonSocket), 10000);

  const restarted = track(
    spawn(binary, ["daemon", "--socket", daemonSocket, "--state", join(process.env.XDG_STATE_HOME ?? "", "catpuccin-stylus", "state.json"), "--config", join(process.env.XDG_CONFIG_HOME ?? "", "catpuccin-stylus", "config.json"), "--flavors", join(process.env.XDG_DATA_HOME ?? "", "catpuccin-stylus", "flavors.json")], {
      env: { ...process.env, CATPPUCCIN_STYLUS_SOCKET: "" },
      stdio: ["ignore", "pipe", "pipe"],
      detached: false,
    }),
  );
  restarted.stdout.on("data", () => {});
  restarted.stderr.on("data", () => {});
  await waitFor("the new daemon to listen", async () => existsSync(daemonSocket), 15000);
  const afterRestart = await waitFor("the new daemon to answer", async () => {
    try {
      return daemonStatus();
    } catch {
      return null;
    }
  }, 20000);
  expect("the revision survived the restart", afterRestart.revision, stateBefore.revision);
  expect("the generation survived too", afterRestart.generation, stateBefore.generation);
  expect("the selection survived the restart", JSON.parse(runCli(["get", "--json"])).state.theme.flavor, "frappe");

  await waitFor("the surviving profile to re-subscribe", async () => {
    try {
      return (await stateOf(hostA)).flavor === "frappe";
    } catch {
      return false;
    }
  }, 30000);
  const reconverged = await stateOf(hostA);
  expect("the surviving profile converged on the same revision", reconverged.revision, stateBefore.revision);
  expect("…and the same generation", reconverged.generation, stateBefore.generation);

  section("5. a relaunched profile converges too");
  const relaunched = startBrowser(profileB, hostB, "profile-b");
  await waitForBridge(hostB, relaunched);
  const returned = await stateOf(hostB);
  expect("the relaunched profile reports the committed revision", returned.revision, stateBefore.revision);
  expect("…and the same flavour", returned.flavor, "frappe");
  runCli(["set", "macchiato"]);
  const latest = daemonStatus().revision;
  await waitFor("both profiles to reach the newest revision", async () => {
    const [left, right] = await Promise.all([stateOf(hostA), stateOf(hostB)]);
    return left.revision === latest && right.revision === latest;
  }, 20000);
  const [left, right] = await Promise.all([stateOf(hostA), stateOf(hostB)]);
  expect("profile A is at the newest revision", left.revision, latest);
  expect("profile B is at the newest revision", right.revision, latest);
  expect("both paint macchiato", `${left.flavor}/${right.flavor}`, "macchiato/macchiato");
  await stopBrowser(relaunched.child, hostB, "the relaunched profile");
  expect("closing the second browser left no host", hostsOn(hostB), 0);
  expectTrue("…and no bridge socket", existsSync(hostB) === false, "the bridge socket is gone");
  note("the second browser is stopped; the environment (daemon + first browser) is left as the runner started it");
  // Measured, not assumed: the gate proves what it can prove and says what it sees, so a
  // browser that outlives the stop cannot hide.
  const stragglers = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      if (readFileSync(`/proc/${entry}/cmdline`, "utf8").includes("catpuccin-stylus-host")) stragglers.push(Number(entry));
    } catch {
      /* gone */
    }
  }
  note(`${stragglers.length} host process(es) alive at the end of the gate (the supervised browser's is one of them)`);
}

console.log(`\nverify-profiles OK — ${checked()} assertion(s)`);
// The browsers this gate started are killed by the exit hook, but the event loop would
// otherwise wait for their pipes: an explicit exit is what makes the gate return.
process.exit(0);