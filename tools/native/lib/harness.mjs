// Shared plumbing for the Phase 15 gates, which drive the production binary rather
// than the Phase 14 prototype.
//
// The prototype keeps its own harness under native/exp/lib so that the evidence files
// in docs/native/evidence/phase-14 stay reproducible against the code they were
// produced from; this one follows the product and may grow with it.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { connect } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const ROOT = join(import.meta.dirname, "..", "..", "..");
export const GO_DIR = join(ROOT, "native", "go");
export const FLAVORS = join(ROOT, "native", "shared", "flavors.json");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export { sleep };

// --- cleanup safety net -------------------------------------------------------

const children = new Set();
const hooks = [];
const trees = new Set();
let installed = false;
const installCleanup = () => {
  if (installed) return;
  installed = true;
  process.on("exit", () => {
    for (const hook of hooks.splice(0)) {
      try {
        hook();
      } catch {
        /* an exit handler must not throw */
      }
    }
    for (const child of children) {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    }
    // The temporary trees go last, after the children that write into them: a daemon
    // killed after its tree was removed would put the tree back.
    for (const tree of trees) removeTree(tree);
  });
};
installCleanup();

// removeTree takes the tree this process made and tolerates one that is already gone: a
// gate may have removed it, and the way out must not fail on that. It takes exactly one
// path, so no glob can ever reach a directory this process did not create.
const removeTree = (tree) => {
  try {
    rmSync(tree, { recursive: true, force: true });
  } catch {
    /* best effort on the way out */
  }
};

// tempTree makes a private tree under $TMPDIR and registers it for removal on exit, which
// is what keeps a gate from leaving a sandbox behind. mkdtemp names it, so the path is
// always one this process created: the operator's own directory (POC_ROOT) is never
// passed here. The prefix is part of the path a gate prints while it runs.
export function tempTree(prefix) {
  const tree = mkdtempSync(join(tmpdir(), prefix));
  trees.add(tree);
  return tree;
}

export function onExit(hook) {
  hooks.push(hook);
}

export const track = (child) => {
  children.add(child);
  return child;
};

// --- assertions ---------------------------------------------------------------

let checks = 0;
export const expect = (label, actual, expected) => {
  if (String(actual) !== String(expected)) throw new Error(`${label}: got ${actual}, expected ${expected}`);
  checks += 1;
  console.log(`  ok ${label.padEnd(54)} ${actual}`);
};
export const expectTrue = (label, value, detail = "") => expect(label, value === true ? "true" : `false${detail ? ` (${detail})` : ""}`, "true");
export const expectMatch = (label, value, pattern) => {
  const match = String(value).match(pattern);
  if (!match) throw new Error(`${label}: ${JSON.stringify(String(value).slice(0, 200))} does not match ${pattern}`);
  checks += 1;
  console.log(`  ok ${label.padEnd(54)} ${match[0].slice(0, 60)}`);
};
export const checked = () => checks;
export const note = (line) => console.log(`  -- ${line}`);
export const section = (title) => console.log(`\n${title}`);

export async function waitFor(what, predicate, timeoutMs = 5000, stepMs = 20) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs}ms waiting for ${what}`);
    await sleep(stepMs);
  }
}

// --- binary -------------------------------------------------------------------

// One static binary per gate run: the module cache and the network are off, so the
// build is reproducible and costs nothing to repeat.
export function buildBinary() {
  const out = join(tempTree("catp15-bin-"), "catpuccin-stylus");
  execFileSync("go", ["-C", GO_DIR, "build", "-trimpath", "-ldflags", "-s -w", "-o", out, "./cmd/catpuccin-stylus"], {
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, GOFLAGS: "-mod=mod", GOPROXY: "off", GOTOOLCHAIN: "local", CGO_ENABLED: "0" },
  });
  return out;
}

// sandbox points every XDG variable at a temporary tree, so the gate exercises the
// daemon's own path resolution and never touches the operator's files.
export function sandbox(prefix = "catp15-") {
  const root = tempTree(prefix);
  const box = {
    root,
    home: join(root, "home"),
    config: join(root, "config"),
    state: join(root, "state"),
    data: join(root, "data"),
    run: join(root, "run"),
  };
  for (const dir of [box.home, box.config, box.state, box.data, box.run]) mkdirSync(dir, { mode: 0o700, recursive: true });
  box.configFile = join(box.config, "catpuccin-stylus", "config.json");
  box.stateFile = join(box.state, "catpuccin-stylus", "state.json");
  box.stateDir = join(box.state, "catpuccin-stylus");
  box.socketDir = join(box.run, "catpuccin-stylus");
  box.socket = join(box.socketDir, "control.sock");
  box.dataDir = join(box.data, "catpuccin-stylus");
  return box;
}

export const envFor = (box, extra = {}) => ({
  ...process.env,
  HOME: box.home,
  XDG_CONFIG_HOME: box.config,
  XDG_STATE_HOME: box.state,
  XDG_DATA_HOME: box.data,
  XDG_RUNTIME_DIR: box.run,
  CATPPUCCIN_STYLUS_SOCKET: "",
  CATPPUCCIN_STYLUS_STATE: "",
  CATPPUCCIN_STYLUS_CONFIG: "",
  CATPPUCCIN_STYLUS_DATA: "",
  CATPPUCCIN_STYLUS_FLAVORS: "",
  ...extra,
});

export function spawnDaemon(binary, box, { args = [], env = {} } = {}) {
  const child = track(
    spawn(binary, ["daemon", "--flavors", FLAVORS, ...args], { env: envFor(box, env), stdio: ["ignore", "pipe", "pipe"] }),
  );
  const logs = [];
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  return { child, logs: () => logs.join("") };
}

// runCli drives the terminal client, which is a deliverable in its own right.
export function runCli(binary, box, args, { env = {}, input } = {}) {
  const result = spawnSync(binary, args, { env: envFor(box, env), encoding: "utf8", input });
  return { code: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

export const mode = (path) => statSync(path).mode & 0o777;

export async function stop(child, signal = "SIGTERM") {
  children.delete(child);
  if (child.exitCode !== null || child.signalCode !== null) return;
  const ended = new Promise((resolve) => child.once("exit", resolve));
  child.kill(signal);
  const finished = await Promise.race([ended.then(() => true), sleep(2000).then(() => false)]);
  if (!finished) {
    child.kill("SIGKILL");
    await Promise.race([ended, sleep(1000)]);
  }
}

// waitForPath waits for the socket node without connecting: a connection is what
// activates a socket unit, so a gate that counts processes before the first client must
// not probe.
export async function waitForPath(path, timeoutMs = 5000) {
  return waitFor(`the path ${path}`, async () => existsSync(path), timeoutMs, 10);
}

// waitForDaemon waits until something answers, which is what tells a live socket apart
// from a node a crash left behind.
export async function waitForDaemon(path, timeoutMs = 8000) {
  return waitFor(`a daemon on ${path}`, async () => {
    const probe = openClient(path);
    try {
      const reply = await probe.request("status", {}, { timeoutMs: 300 });
      probe.close();
      return reply.ok === true;
    } catch {
      probe.close();
      return false;
    }
  }, timeoutMs);
}

// --- protocol client ----------------------------------------------------------

export function openClient(socketPath) {
  const socket = connect(socketPath);
  let buffer = "";
  let nextID = 0;
  const pending = new Map();
  const eventHandlers = new Set();
  const lineHandlers = new Set();
  const events = [];

  socket.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (!line.trim()) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      for (const handler of lineHandlers) handler(parsed);
      if (parsed.event) {
        events.push(parsed);
        for (const handler of eventHandlers) handler(parsed);
        continue;
      }
      const waiter = pending.get(parsed.id);
      if (waiter) {
        pending.delete(parsed.id);
        clearTimeout(waiter.timer);
        waiter.resolve(parsed);
      }
    }
  });
  socket.on("error", () => {});

  const api = {
    socket,
    events,
    raw(line) {
      socket.write(`${line}\n`);
    },
    request(method, params = {}, { v = 1, id, source = "cli", line, timeoutMs = 5000 } = {}) {
      const requestID = id ?? `t${++nextID}`;
      const body = line ?? JSON.stringify({ v, id: requestID, method, source, ...(params === undefined ? {} : { params }) });
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(requestID);
          reject(new Error(`no reply for ${method} (${requestID}) within ${timeoutMs}ms`));
        }, timeoutMs);
        pending.set(requestID, { resolve, timer });
        socket.write(`${body}\n`);
      });
    },
    onEvent(handler) {
      eventHandlers.add(handler);
      return () => eventHandlers.delete(handler);
    },
    waitLine(predicate, timeoutMs = 4000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          off();
          reject(new Error(`no inbound line matched within ${timeoutMs}ms`));
        }, timeoutMs);
        const off = api.onLine((line) => {
          if (!predicate(line)) return;
          clearTimeout(timer);
          off();
          resolve(line);
        });
      });
    },
    onLine(handler) {
      lineHandlers.add(handler);
      return () => lineHandlers.delete(handler);
    },
    lastEvent() {
      return events.at(-1) ?? null;
    },
    close() {
      socket.destroy();
    },
  };
  return api;
}

export const readState = (box) => JSON.parse(readFileSync(box.stateFile, "utf8"));
export const exists = (path) => existsSync(path);

// --- systemd ------------------------------------------------------------------

// The user manager is reached through $XDG_RUNTIME_DIR/bus, so a shell that sourced the
// Firefox runner's environment (which points XDG_RUNTIME_DIR at a temporary sandbox)
// would make every systemctl call fail — and this gate would report SKIPPED instead of
// testing anything. Ask the standard per-uid directory when the inherited one has no bus.
const USER_RUNTIME = (() => {
  const standard = `/run/user/${typeof process.getuid === "function" ? process.getuid() : 1000}`;
  const inherited = process.env.XDG_RUNTIME_DIR;
  if (inherited && existsSync(join(inherited, "bus"))) return inherited;
  if (existsSync(join(standard, "bus"))) return standard;
  return inherited ?? standard;
})();
// Exported so a gate can run another systemd tool (systemd-analyze) with the same sane
// environment.
export const USER_ENV = { ...process.env, XDG_RUNTIME_DIR: USER_RUNTIME };
export const QUIET = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: USER_ENV };
export const systemctl = (...args) => execFileSync("systemctl", ["--user", ...args], QUIET).trim();
export const trySystemctl = (...args) => {
  try {
    return systemctl(...args);
  } catch (error) {
    return `error: ${String(error.stderr ?? error.message).trim().split("\n")[0]}`;
  }
};
export const unitProperty = (property, name) => {
  const value = trySystemctl("show", "-p", property, "--value", name);
  return /^error/.test(value) || value === "" || value === "not-found" ? "gone" : value;
};
export const daemonCount = (binary) => {
  try {
    return Number(execFileSync("pgrep", ["-cf", `^${binary}( |$)`], QUIET).trim());
  } catch {
    return 0;
  }
};
export const unitJournal = (unit, lines = 200) => {
  try {
    return execFileSync("journalctl", ["--user", "-o", "json", "-n", String(lines), `_SYSTEMD_USER_UNIT=${unit}.service`], QUIET);
  } catch (error) {
    return String(error.stdout ?? "");
  }
};

// systemd-run with the socket and service properties the shipped templates declare, so
// the gate exercises the same activation contract the units express.
export function startTransientUnit({ binary, box, unit, extra = [], properties = [] }) {
  execFileSync(
    "systemd-run",
    [
      "--user",
      "--unit",
      unit,
      "--collect",
      `--socket-property=ListenStream=${box.socket}`,
      "--socket-property=SocketMode=0600",
      "--socket-property=DirectoryMode=0700",
      "--socket-property=RemoveOnStop=yes",
      "--socket-property=Accept=no",
      "--property=Type=notify",
      "--property=NotifyAccess=main",
      `--property=Environment=XDG_STATE_HOME=${box.state}`,
      `--property=Environment=XDG_CONFIG_HOME=${box.config}`,
      `--property=Environment=XDG_DATA_HOME=${box.data}`,
      ...properties,
      binary,
      "daemon",
      "--systemd",
      "--flavors",
      FLAVORS,
      ...extra,
    ],
    QUIET,
  );
  const stop = () => {
    if (unitProperty("LoadState", `${unit}.socket`) === "gone") return;
    trySystemctl("stop", `${unit}.socket`);
    trySystemctl("reset-failed", `${unit}.service`);
  };
  onExit(stop);
  return stop;
}
