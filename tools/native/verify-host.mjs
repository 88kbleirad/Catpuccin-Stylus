#!/usr/bin/env node
// The host at the process level: framing, stdout discipline, refusal paths and the
// manifest Firefox reads.
//
//   node tools/native/verify-host.mjs
//
// The Go tests in native/go/internal/host cover this logic in-process; this gate covers
// what only a real process can show — that the binary writes nothing but frames on
// stdout, that a malformed frame is answered without desynchronizing the stream, that
// EOF is a clean exit, and that the registered manifest allows exactly one extension.
//
// It needs no browser and no daemon: with the daemon unreachable the host still has to
// behave, which is the case a user hits when the socket unit is not enabled yet.
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { FLAVORS, ROOT, buildBinary, checked, expect, expectMatch, expectTrue, note, section, sleep, tempTree } from "./lib/harness.mjs";

const REPO = ROOT;
const binary = buildBinary();
// A host is a host because of the name the manifest points at, so the gate makes one.
const hostLink = join(tempTree("catp16-link-"), "catpuccin-stylus-host");

// The dispatcher turns the binary into the host by name, which is how the manifest names
// it: no subcommand, no argument.
const hostDir = tempTree("catp16-host-");
const { symlinkSync } = await import("node:fs");
symlinkSync(binary, hostLink);
expectTrue("the module builds one binary", statSync(binary).size > 0, `${(statSync(binary).size / 1024 / 1024).toFixed(1)} MiB`);

function frame(payload) {
  const body = Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

// readFrames consumes stdout strictly as frames: any byte that is not part of a frame
// makes the reading fail, which is exactly the property being tested.
function readFrames(buffer) {
  const frames = [];
  let at = 0;
  while (at + 4 <= buffer.length) {
    const length = buffer.readUInt32LE(at);
    if (length === 0 || at + 4 + length > buffer.length) break;
    frames.push(JSON.parse(buffer.subarray(at + 4, at + 4 + length).toString("utf8")));
    at += 4 + length;
  }
  return { frames, consumed: at };
}

// The host's own environment decides whether debugging is on, and a CI shell may have
// that exported for another purpose: every spawned host gets a clean one, so this gate
// tests the default behaviour.
const cleanEnv = { ...process.env, CATPPUCCIN_STYLUS_DEBUG: "", CATPPUCCIN_STYLUS_HOST_SOCKET: "", CATPPUCCIN_STYLUS_HOST_PROFILE: "" };

async function runHost(args, { input = [], script } = {}) {
  const child = spawn(hostLink, args, { stdio: ["pipe", "pipe", "pipe"], env: cleanEnv });
  // Register before writing input. close waits for stdout/stderr to drain;
  // exit alone can race the final refusal frame on a loaded CI worker.
  const completed = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`host did not close after EOF: ${args.join(" ")}`));
    }, 5000);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (code) => { clearTimeout(timer); resolve(code); });
  });
  const out = [];
  const err = [];
  child.stdout.on("data", (chunk) => out.push(chunk));
  child.stderr.on("data", (chunk) => err.push(chunk.toString()));
  const stdoutBuffer = () => Buffer.concat(out);
  if (script) await script({ child, stdoutBuffer });
  for (const payload of input) child.stdin.write(frame(payload));
  child.stdin.end();
  const code = await completed;
  return { code, stdout: stdoutBuffer(), stderr: err.join("") };
}

section("1. every byte on stdout is a frame");
{
  // The name is what makes it a host start, not an argument.
  note(`the host is invoked as ${hostLink}`);
  const noDaemon = join(hostDir, "absent.sock");
  const result = await runHost(
    ["--socket", noDaemon, "--data", join(REPO, "native", "shared"), "--verbose"],
    {
      input: [
        { type: "hello", flavor: "mocha", exclusions: [] },
        { type: "get-state" },
        { type: "nope" },
        { not: "a message" },
        "{not json",
      ],
    },
  );
  expect("the host exits cleanly on EOF", result.code, 0);
  const { frames, consumed } = readFrames(result.stdout);
  expect("stdout is consumed exactly by frames", consumed, result.stdout.length);
  expectTrue("the daemon being unreachable is not a crash", frames.length >= 2, `${frames.length} frame(s)`);
  const refusal = frames.find((entry) => entry.type === "error");
  expectTrue("a message without a type is refused", Boolean(refusal), JSON.stringify(refusal));
  expectMatch("…with a reason that names the problem", JSON.stringify(refusal), /type/);
  const state = frames.find((entry) => entry.type === "state");
  expectTrue("no state is invented while the daemon is away", state === undefined, JSON.stringify(state));
  note(`stderr carried ${result.stderr.split("\n").filter(Boolean).length} diagnostic line(s); stdout carried frames only`);
}

section("2. a frame the host cannot read stops it, with the limit named");
{
  const child = spawn(hostLink, ["--socket", join(hostDir, "absent.sock"), "--data", join(REPO, "native", "shared")], { stdio: ["pipe", "pipe", "pipe"], env: cleanEnv });
  const stderr = [];
  child.stderr.on("data", (chunk) => stderr.push(chunk.toString()));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(9 * 1024 * 1024, 0); // over MaxFrameInbound
  child.stdin.write(header);
  const code = await new Promise((resolve) => child.once("exit", resolve));
  expectTrue("an oversized announcement is fatal", code !== 0, `exit ${code}`);
  expectMatch("…and the limit is named", stderr.join(""), /at most/);
}

section("3. debug messages are refused unless the host was asked for them");
{
  const result = await runHost(
    ["--socket", join(hostDir, "absent.sock"), "--data", join(REPO, "native", "shared")],
    { input: [{ type: "debug-eval", tabId: 1, code: "1" }] },
  );
  const { frames } = readFrames(result.stdout);
  expectMatch("the refusal is explicit", JSON.stringify(frames), /debug messages are disabled/);
}

section("4. the manifest Firefox reads allows exactly one extension");
{
  const home = tempTree("catp16-manifest-");
  const installer = join(REPO, "native", "install.mjs");
  const { execFileSync } = await import("node:child_process");
  execFileSync("node", [installer, "--home", home], { encoding: "utf8" });
  const manifest = JSON.parse(readFileSync(join(home, ".mozilla", "native-messaging-hosts", "catpuccin_stylus.json"), "utf8"));
  expect("the host name matches what the extension asks for", manifest.name, "catpuccin_stylus");
  expect("the transport is stdio", manifest.type, "stdio");
  expect("the path is absolute", manifest.path.startsWith("/"), true);
  expect("exactly one extension may connect", manifest.allowed_extensions.length, 1);
  expect("…and it is the extension's own id", manifest.allowed_extensions[0], "catpuccin-stylus@local");
  const extensionManifest = JSON.parse(readFileSync(join(REPO, "native", "extension", "manifest.json"), "utf8"));
  expect("the id matches the extension manifest", extensionManifest.browser_specific_settings.gecko.id, manifest.allowed_extensions[0]);
  const { execFileSync: run } = await import("node:child_process");
  run("node", [installer, "--home", home, "--uninstall"], { encoding: "utf8" });
  expectTrue(
    "the uninstall removes the manifest",
    (() => {
      try {
        readFileSync(join(home, ".mozilla", "native-messaging-hosts", "catpuccin_stylus.json"));
        return false;
      } catch {
        return true;
      }
    })(),
    "the file is gone",
  );
}

section("5. the vocabulary the host reads is the repository's own");
{
  const routing = JSON.parse(readFileSync(join(REPO, "native", "shared", "routing.json"), "utf8"));
  expectTrue("the routing table carries adapters", routing.adapters.length > 0, `${routing.adapters.length} adapter(s)`);
  expectTrue("every adapter has a status", routing.adapters.every((entry) => typeof entry.status === "string"), "status drives the policy filter");
  const flavors = JSON.parse(readFileSync(FLAVORS, "utf8"));
  expect("the flavour order still comes from the generator", flavors.order.join(","), "latte,frappe,macchiato,mocha");
}

section("6. css-for rebuilds a sheet from disk, without a daemon");
{
  // The one request the extension makes of the host. It needs no state, which is the point:
  // a background context that was suspended can ask for the bytes it inserted earlier.
  const data = tempTree("catp17-data-");
  writeFileSync(join(data, "routing.json"), JSON.stringify({ adapters: [{ slug: "site.example", domains: ["site.example"], status: "supported" }] }));
  mkdirSync(join(data, "generated", "mocha"), { recursive: true });
  writeFileSync(join(data, "generated", "mocha", "site.example.css"), "body { color: red }\n");

  const result = await runHost(["--socket", join(hostDir, "absent.sock"), "--data", data], {
    input: [
      { type: "css-for", flavor: "mocha", slug: "site.example", request: "r1" },
      { type: "css-for", flavor: "mocha", slug: "absent", request: "r2" },
      { type: "css-for", flavor: "..", slug: "site.example", request: "r3" },
    ],
  });
  const { frames } = readFrames(result.stdout);
  const sheet = frames.find((entry) => entry.type === "css");
  expect("the compiled sheet comes back", sheet?.css, "body { color: red }\n");
  expect("…under the request that asked for it", sheet?.request, "r1");
  const refused = frames.filter((entry) => entry.type === "error");
  expect("an uncompiled slug is refused", refused.length, 2);
  expectMatch("…naming the sheet", JSON.stringify(refused[0]), /absent/);
  expectMatch("…and a flavour is a name, not a path", JSON.stringify(refused[1]), /not a sheet name/);
}

section("7. the extension is Manifest V3, with the background Firefox actually runs");
{
  const manifest = JSON.parse(readFileSync(join(REPO, "native", "extension", "manifest.json"), "utf8"));
  expect("the manifest is version 3", manifest.manifest_version, 3);
  // Firefox 162 ships `extensions.backgroundServiceWorker.enabled = false, locked`, and
  // Schemas.sys.mjs refuses a manifest whose only background is a service worker, so the
  // event page is the background this browser runs.
  expect("the background is the event page", manifest.background.scripts.join(","), "flavors.js,theme-map.js,background.js");
  expectTrue("no service worker is declared", manifest.background.service_worker === undefined, "the pref is locked off in this build");
  expectTrue("the background is not persistent", manifest.background.persistent === undefined, "MV3 has no persistent background");
  const routing = JSON.parse(readFileSync(join(REPO, "native", "shared", "routing.json"), "utf8"));
  for (const domain of new Set(routing.adapters.flatMap((entry) => entry.domains))) {
    expectTrue(`host permissions cover ${domain}`, manifest.host_permissions.some((pattern) => {
      const host = pattern.replace(/^https:\/\/\*\./, "").replace(/\/\*$/, "");
      return domain === host || domain.endsWith(`.${host}`);
    }));
  }
  expectTrue("api permissions carry scripting", manifest.permissions.includes("scripting"), "insertCSS needs it in MV3");
  expectTrue("api permissions carry no origin", manifest.permissions.every((entry) => !entry.includes("://")), "MV3 moved them out");
  expect("the toolbar surface exists", manifest.action.default_title, "Catppuccin Stylus");
  expect("the extension id is the one the host manifest allows", manifest.browser_specific_settings.gecko.id, "catpuccin-stylus@local");
}

section("8. the status page is the surface the badge promised");
{
  const html = readFileSync(join(REPO, "native", "extension", "status.html"), "utf8");
  const script = readFileSync(join(REPO, "native", "extension", "status.js"), "utf8");
  expectMatch("the page loads its script as a file", html, /<script src="status\.js"><\/script>/);
  expectTrue("…and carries no inline script", !/<script(?![^>]*src=)/.test(html), "MV3 forbids one");
  for (const id of ["report", "tabs", "error"]) expectTrue(`the page has the ${id} container`, html.includes(`id="${id}"`), `#${id}`);
  expectMatch("the script asks the background for its report", script, /type: "status"/);
  for (const key of ["flavor", "revision", "lastError", "tabs"]) expectTrue(`…and renders ${key}`, script.includes(key), key);
  const background = readFileSync(join(REPO, "native", "extension", "background.js"), "utf8");
  expectMatch("the background answers it without the native port", background, /runtime\.onMessage\.addListener/);
}

console.log(`\nverify-host OK — ${checked()} assertion(s)`);
await sleep(1);
process.exit(0);