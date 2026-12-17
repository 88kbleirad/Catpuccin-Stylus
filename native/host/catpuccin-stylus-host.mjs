#!/usr/bin/env node
// Native messaging host of the Catppuccin Stylus PoC.
//
// Firefox starts it when the extension calls runtime.connectNative; the extension
// stays connected while the browser runs. The terminal command talks to this
// process over a Unix domain socket in the user's runtime directory, so no
// network listener and no root privileges are involved.
//
//   stdin/stdout  native messaging frames (uint32 little-endian length + JSON)
//   socket        newline-delimited JSON, one request and one reply per line
//
// Every request is validated here before it reaches the browser, and every reply
// carries the request id so a stale answer cannot be mistaken for a fresh one.
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { chmod, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

const require = createRequire(import.meta.url);
const { flavors } = require("../shared/flavors.json");
const ROOT = join(import.meta.dirname, "..", "..");
const FLAVOR_NAMES = Object.keys(flavors);
const REQUEST_TIMEOUT = 10000;

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
};
const runtimeDir = process.env.XDG_RUNTIME_DIR || join(tmpdir(), `catpuccin-stylus-${process.getuid()}`);
const socketPath = argOf("--socket", process.env.CATPPUCCIN_STYLUS_SOCKET || join(runtimeDir, "bridge.sock"));
const CSS_DIR = argOf("--css-dir", process.env.CATPPUCCIN_STYLUS_CSS || join(ROOT, "native", "generated"));

// The test harness may inspect the extension's own view of the browser; the CLI
// never sends these, and they stay closed unless the operator opts in.
const allowDebug = args.includes("--allow-debug") || process.env.CATPPUCCIN_STYLUS_DEBUG === "1";

const log = (...parts) => process.stderr.write(`${parts.join(" ")}\n`);

// The terminal side compiles with the collection's own build tools; this only
// reads what that build produced, so the browser never re-implements the compiler.
const buildPush = async (flavor) => {
  const routing = JSON.parse(await readFile(join(ROOT, "native", "shared", "routing.json"), "utf8"));
  const adapters = [];
  for (const entry of routing.adapters) {
    const css = await readFile(join(CSS_DIR, flavor, `${entry.slug}.css`), "utf8").catch(() => null);
    if (css) adapters.push({ slug: entry.slug, domains: entry.domains, css });
  }
  const genericCss = await readFile(join(CSS_DIR, flavor, "generic.css"), "utf8").catch(() => null);
  const genericMeta = JSON.parse(await readFile(join(ROOT, "experimental", "generic.meta.json"), "utf8").catch(() => "null"));
  return {
    type: "inject-css",
    flavor,
    adapters,
    generic: genericCss ? { domains: genericMeta?.domains ?? [], css: genericCss } : null,
  };
};
const socket = createServer();
const pending = new Map();
let nextId = 1;

// --- native messaging --------------------------------------------------------

let input = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  input = Buffer.concat([input, chunk]);
  for (;;) {
    if (input.length < 4) return;
    const length = input.readUInt32LE(0);
    if (input.length < 4 + length) return;
    const body = input.subarray(4, 4 + length).toString("utf8");
    input = input.subarray(4 + length);
    let message;
    try {
      message = JSON.parse(body);
    } catch {
      log("extension sent a non-JSON frame");
      continue;
    }
    // The extension announces readiness with its stored flavour; the host answers
    // with the compiled stylesheets, so a browser restart restores websites too.
    if (message?.type === "hello") {
      log(`hello from the extension (flavor ${message.flavor}, ${(message.exclusions ?? []).length} exclusion(s))`);
      buildPush(message.flavor ?? "mocha")
        .then((push) => toExtension(push))
        .catch((error) => log(`stylesheet push failed: ${error.message}`));
      continue;
    }
    const waiter = pending.get(message.request);
    if (!waiter) {
      log(`reply for unknown request ${String(message.request)}`);
      continue;
    }
    pending.delete(message.request);
    clearTimeout(waiter.timer);
    waiter.resolve(message);
  }
});
const toExtension = (message) => {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([header, body]));
};

// --- request validation ------------------------------------------------------

// The browser is not asked to validate input it did not choose: a bad flavor is
// refused here, before a message is framed to the extension.
function validate(request) {
  const type = request?.type;
  if (allowDebug && typeof type === "string" && type.startsWith("debug-")) return null;
  if (type === "ping" || type === "get-state") return null;
  if (type === "set-theme") {
    if (typeof request.flavor !== "string") return "flavor must be a string";
    if (!FLAVOR_NAMES.includes(request.flavor)) return `unknown flavor ${request.flavor}; expected one of ${FLAVOR_NAMES.join(", ")}`;
    return null;
  }
  if (type === "push-css") {
    return FLAVOR_NAMES.includes(request.flavor) ? null : `unknown flavor ${String(request.flavor)}`;
  }
  if (type === "set-exclusion" || type === "remove-exclusion") {
    if (typeof request.domain !== "string" || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(request.domain)) return `not a domain: ${request.domain}`;
    return null;
  }
  return `unknown request type ${String(type)}`;
}

const forward = (request) =>
  new Promise((resolve) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ type: "error", reason: "the browser did not answer in time", request: id });
    }, REQUEST_TIMEOUT);
    pending.set(id, { resolve, timer });
    toExtension({ ...request, request: id });
  });

// --- socket ------------------------------------------------------------------

const limits = { maxConnections: 8, pauseOnConnect: false };

socket.on("connection", (connection) => {
  let buffer = "";
  connection.on("data", async (chunk) => {
    buffer += chunk.toString("utf8");
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (!line.trim()) continue;
      let request;
      try {
        request = JSON.parse(line);
      } catch {
        connection.write(`${JSON.stringify({ type: "error", reason: "request must be JSON" })}\n`);
        continue;
      }
      const problem = validate(request);
      // The CLI asks for styles in the browser's own terms; the host translates that
      // into the injection message the extension handles.
      const outbound = request?.type === "push-css" ? await buildPush(request.flavor) : request;
      const reply = problem ? { type: "error", reason: problem } : await forward(outbound);
      connection.write(`${JSON.stringify(reply)}\n`);
    }
  });
  connection.on("error", (error) => log(`socket client error: ${error.message}`));
});

socket.on("error", (error) => {
  log(`socket error: ${error.message}`);
  process.exit(1);
});

const start = async () => {
  await mkdir(dirname(socketPath), { recursive: true, mode: 0o700 });
  await chmod(dirname(socketPath), 0o700);
  await rm(socketPath, { force: true });
  socket.listen({ path: socketPath, ...limits }, async () => {
    await chmod(socketPath, 0o600);
    log(`listening on ${socketPath} (mode 0600) over native messaging`);
  });
};

// Firefox closes stdin when the extension disconnects or the browser quits; the
// host must not outlive the port it was started for.
process.stdin.on("end", () => {
  log("native messaging port closed; exiting");
  socket.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
});

process.on("SIGTERM", () => {
  socket.close(() => process.exit(0));
});

await start();
