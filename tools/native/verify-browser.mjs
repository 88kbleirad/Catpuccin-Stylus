#!/usr/bin/env node
// All browser gates share one private HOME, daemon, display and temporary add-on.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { connect } from "node:net";
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
if (!process.env.FIREFOX) throw new Error("FIREFOX must name the browser under test");
const work = mkdtempSync(join(tmpdir(), "catp20-browser-"));
const evidence = process.env.NATIVE_EVIDENCE_DIR;
if (evidence) mkdirSync(evidence, { recursive: true });
const env = { ...process.env, POC_ROOT: work, POC_DISPLAY: process.env.POC_DISPLAY ?? ":123", POC_MARIONETTE_PORT: process.env.POC_MARIONETTE_PORT ?? "2923" };
let output = "";
const runner = spawn("bash", [join(root, "native/poc/run-firefox-go.sh")], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
runner.stdout.on("data", (chunk) => { output += chunk; process.stdout.write(chunk); });
runner.stderr.on("data", (chunk) => { output += chunk; process.stderr.write(chunk); });
const stopped = once(runner, "exit");
const stop = () => { runner.kill("SIGTERM"); };
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
// What the environment looked like when a gate failed: whether the bridge the gates talk
// to is still there, whether the browser (the runner script, which exits with web-ext, and
// therefore with Firefox) is still alive, and every process of this environment with its
// role. A gate that dies because its socket vanished cannot say any of this itself, and the
// reader of the artifact otherwise has only the gate's last assertion.
const liveness = () => {
  const processes = [];
  for (const entry of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      if (!readFileSync(`/proc/${entry}/environ`, "utf8").includes(`POC_ROOT=${work}\0`)) continue;
      const cmd = readFileSync(`/proc/${entry}/cmdline`, "utf8");
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(") ") + 2).split(" ");
      const parent = Number(fields[1]);
      let parentCommand = null;
      try { parentCommand = readFileSync(`/proc/${parent}/cmdline`, "utf8").split("\0")[0]; } catch { /* the parent is gone */ }
      // `state` is read from the same file as the parent: `Z` is a process that has exited
      // and not been reaped, which for a host means the bridge is gone even though /proc
      // still lists it.
      processes.push({ pid: Number(entry), state: fields[0], parent, parentCommand, role: cmd.includes("catpuccin-stylus-host") ? "host" : cmd.includes("daemon") ? "daemon" : cmd.split("\0").slice(0, 2).join(" ") });
    } catch { /* exited while the gate was failing */ }
  }
  return {
    bridgeSocket: existsSync(join(work, "run/bridge.sock")) ? "present" : "gone",
    browserExited: runner.exitCode !== null,
    processes,
  };
};
const ask = () => new Promise((resolve, reject) => {
  const socket = connect(join(work, "run/bridge.sock"));
  let buffer = "";
  socket.setTimeout(2000, () => socket.destroy(new Error("bridge not ready")));
  socket.on("connect", () => socket.write('{"type":"debug-tab-state"}\n'));
  socket.on("data", (chunk) => {
    buffer += chunk;
    if (!buffer.includes("\n")) return;
    socket.destroy(); resolve(JSON.parse(buffer.slice(0, buffer.indexOf("\n"))));
  });
  socket.on("error", reject);
});
try {
  const until = Date.now() + 120000;
  while (true) {
    try { if ((await ask()).revision !== null) break; } catch { /* browser startup */ }
    if (runner.exitCode !== null || Date.now() > until) throw new Error("isolated browser did not become ready");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const gates = process.argv.slice(2);
  const selected = gates.length ? gates : ["native/poc/verify-css.mjs", "native/poc/verify-theme.mjs", "native/poc/verify-rapid-switch.mjs", "native/poc/verify-coverage.mjs", "native/poc/verify-permissions.mjs", "native/poc/verify-chrome.mjs", "tools/native/verify-profiles.mjs"];
  for (const gate of selected) {
    let log = "";
    const child = spawn("bash", ["-c", 'source "$1/gates.sh"; exec node "$2"', "gate", work, join(root, gate)], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (chunk) => { log += chunk; process.stdout.write(chunk); });
    child.stderr.on("data", (chunk) => { log += chunk; process.stderr.write(chunk); });
    const [code] = await once(child, "exit");
    if (evidence) {
      writeFileSync(join(evidence, `${gate.split("/").at(-1)}.txt`), log);
      if (code !== 0) {
        writeFileSync(join(evidence, `${gate.split("/").at(-1)}.environment.json`), `${JSON.stringify(liveness(), null, 2)}\n`);
        // The daemon is a separate process from the host the gates talk to; its log is the
        // only place its own exit would be recorded, and the work tree is removed below.
        if (existsSync(join(work, "daemon.log"))) copyFileSync(join(work, "daemon.log"), join(evidence, `${gate.split("/").at(-1)}.daemon.log`));
      }
    }
    if (code !== 0) throw new Error(`${gate} exited ${code}`);
  }
} finally {
  stop();
  await stopped;
  if (evidence) writeFileSync(join(evidence, "runner.txt"), output);
  rmSync(work, { recursive: true, force: true });
}
