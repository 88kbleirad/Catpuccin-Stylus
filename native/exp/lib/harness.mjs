// Shared plumbing for the three Phase 14 experiments: build the Go prototype, start
// a sandboxed daemon, and talk the v1 protocol over its socket. Nothing here writes
// outside a temporary directory, and nothing needs root.
import { spawn, execFileSync } from "node:child_process";
import { connect } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const ROOT = join(import.meta.dirname, "..", "..", "..");
export const GO_DIR = join(ROOT, "native", "exp", "go");
export const FLAVORS = join(ROOT, "native", "shared", "flavors.json");
export const POC_HOST = join(ROOT, "native", "host", "catpuccin-stylus-host.mjs");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A gate that fails must not leave a daemon listening in a temporary sandbox or a
// transient systemd unit active in the user's session. Every child spawned through
// this module and every hook registered with onExit is cleaned up when the process
// exits, however it exits — including an assertion that throws.
const spawned = new Set();
const exitHooks = [];
let cleanupInstalled = false;
const installCleanup = () => {
  if (cleanupInstalled) return;
  cleanupInstalled = true;
  process.on("exit", () => {
    for (const hook of exitHooks.splice(0)) {
      try {
        hook();
      } catch {
        /* an exit handler must not throw */
      }
    }
    for (const child of spawned) {
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    }
  });
};
installCleanup();

export function onExit(hook) {
  exitHooks.push(hook);
}

export const track = (child) => {
  spawned.add(child);
  return child;
};

export const QUIET = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] };
export const systemctl = (...args) => execFileSync("systemctl", ["--user", ...args], QUIET).trim();
export const trySystemctl = (...args) => {
  try {
    return systemctl(...args);
  } catch (error) {
    return `error: ${String(error.stderr ?? error.message).trim().split("\n")[0]}`;
  }
};
// `is-active` exits non-zero for an inactive unit; `show --value` always answers, and
// answers "gone" once --collect has garbage-collected the transient unit.
export const unitProperty = (property, name) => {
  const value = trySystemctl("show", "-p", property, "--value", name);
  return /^error/.test(value) || value === "" || value === "not-found" ? "gone" : value;
};
export const daemonCount = (binary) => {
  try {
    return Number(execFileSync("pgrep", ["-cf", `^${binary}( |$)`], QUIET).trim());
  } catch {
    return 0; // pgrep exits 1 when nothing matches
  }
};

// A transient socket+service pair, created the way the shipped units will be: the
// socket is the unit's, the mode is the unit's, and stopping it removes the node.
export function startTransientUnit({ binary, box, unit, idleMs = 500 }) {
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
      // Without this the file node survives the unit, which the security boundary in
      // docs/native/security.md does not want; the gate asserts the difference.
      "--socket-property=RemoveOnStop=yes",
      `--property=Environment=XDG_STATE_HOME=${box.state}`,
      binary,
      "daemon",
      "--flavors",
      FLAVORS,
      "--exit-idle-ms",
      String(idleMs),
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

let checks = 0;
export const expect = (label, actual, expected) => {
  if (String(actual) !== String(expected)) throw new Error(`${label}: got ${actual}, expected ${expected}`);
  checks += 1;
  console.log(`  ok ${label.padEnd(52)} ${actual}`);
};
export const expectTrue = (label, value, detail = "") => expect(label, value === true ? "true" : `false${detail ? ` (${detail})` : ""}`, "true");
export const expectReject = (label, value, pattern) => {
  const match = String(value).match(pattern);
  if (!match) throw new Error(`${label}: ${JSON.stringify(String(value).slice(0, 200))} does not match ${pattern}`);
  checks += 1;
  console.log(`  ok ${label.padEnd(52)} ${match[0].slice(0, 70)}`);
};
export const checked = () => checks;
export const note = (line) => console.log(`  -- ${line}`);

export async function waitFor(what, predicate, timeoutMs = 5000, stepMs = 25) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs}ms waiting for ${what}`);
    await sleep(stepMs);
  }
}

// One static binary per run: `go build` with the module cache and network off, so
// the experiment is reproducible offline and costs nothing to repeat.
export function buildDaemon() {
  const out = join(mkdtempSync(join(tmpdir(), "catp-exp-bin-")), "catpuccin-stylusd");
  execFileSync("go", ["build", "-trimpath", "-ldflags", "-s -w", "-o", out, "."], {
    cwd: GO_DIR,
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, GOFLAGS: "-mod=mod", GOPROXY: "off", GOTOOLCHAIN: "local", CGO_ENABLED: "0" },
  });
  return out;
}

export function sandbox(prefix = "catp-exp-") {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const runtime = join(root, "run");
  const state = join(root, "state");
  mkdirSync(runtime, { mode: 0o700 });
  mkdirSync(state);
  return {
    root,
    runtime,
    state,
    dir: join(runtime, "catpuccin-stylus"),
    socket: join(runtime, "catpuccin-stylus", "control.sock"),
    stateFile: join(state, "catpuccin-stylus", "state.json"),
  };
}

export const mode = (path) => statSync(path).mode & 0o777;

// XDG_RUNTIME_DIR / XDG_STATE_HOME point the sandbox at temporary directories, so
// the daemon's own path resolution is exercised rather than bypassed.
export function spawnDaemon(binary, box, { args = [], env = {} } = {}) {
  const child = spawn(binary, ["daemon", "--flavors", FLAVORS, ...args], {
    env: {
      ...process.env,
      XDG_RUNTIME_DIR: box.runtime,
      XDG_STATE_HOME: box.state,
      CATPPUCCIN_STYLUS_SOCKET: "",
      CATPPUCCIN_STYLUS_STATE: "",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const logs = [];
  child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
  child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
  return { child: track(child), logs: () => logs.join("") };
}

// Waiting for the socket *node* is not the same as connecting to it: a connection
// is what activates a socket unit, so the gates that count processes before the
// first client must not probe.
export async function waitForPath(path, timeoutMs = 5000) {
  return waitFor(`path ${path}`, async () => {
    try {
      statSync(path);
      return true;
    } catch {
      return false;
    }
  }, timeoutMs);
}

export async function waitForSocket(path, timeoutMs = 5000) {
  return waitFor(`socket ${path}`, async () => {
    try {
      statSync(path);
    } catch {
      return false;
    }
    const probe = connect(path);
    return new Promise((resolve) => {
      probe.once("connect", () => (probe.end(), resolve(true)));
      probe.once("error", () => resolve(false));
    });
  }, timeoutMs);
}

export async function stop(child, signal = "SIGTERM") {
  spawned.delete(child);
  if (child.exitCode !== null || child.signalCode !== null) return;
  const ended = new Promise((resolve) => child.once("exit", resolve));
  child.kill(signal);
  const finished = await Promise.race([ended.then(() => true), sleep(2000).then(() => false)]);
  if (!finished) {
    child.kill("SIGKILL");
    await Promise.race([ended, sleep(1000)]);
  }
}

// A minimal NDJSON client: one request per id, unsolicited lines are events.
export function openClient(socketPath) {
  const socket = connect(socketPath);
  let buffer = "";
  let nextID = 0;
  const pending = new Map();
  const eventHandlers = new Set();
  const lineHandlers = new Set();
  const errors = [];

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
  socket.on("error", (error) => errors.push(error));

  const api = {
    socket,
    raw(line) {
      socket.write(`${line}\n`);
    },
    request(method, params = {}, { v = 1, id, source = "test", line } = {}) {
      const requestID = id ?? `t${++nextID}`;
      const body = line ?? JSON.stringify({ v, id: requestID, method, source, ...(params === undefined ? {} : { params }) });
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(requestID);
          reject(new Error(`no reply for ${method} (${requestID}) within 5s`));
        }, 5000);
        pending.set(requestID, { resolve, timer });
        socket.write(`${body}\n`);
      });
    },
    onEvent(handler) {
      eventHandlers.add(handler);
      return () => eventHandlers.delete(handler);
    },
    onLine(handler) {
      lineHandlers.add(handler);
      return () => lineHandlers.delete(handler);
    },
    // For the negative cases: a reply to a malformed request carries no id the
    // client started with, so the next inbound line is the only thing to await.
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
    events: [],
    close() {
      socket.destroy();
    },
  };
  api.onEvent((event) => api.events.push(event));
  return api;
}

export const readState = (box) => JSON.parse(readFileSync(box.stateFile, "utf8"));
export { sleep };
