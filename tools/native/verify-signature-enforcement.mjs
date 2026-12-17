#!/usr/bin/env node
// Phase 23 gate: a permanent add-on install enforces Mozilla signatures.
//
//   FIREFOX=<path> node tools/native/verify-signature-enforcement.mjs
//
// Exit 0: the browser refused the reproducible unsigned candidate on the same install path a
// signed release uses; 2: BLOCKED (no browser or no candidate to test); 1: defect.
//
// The signed release installs the artifact through the browser's own installer
// (`INSTALL_PERMANENT`), not with `installTemporaryAddon`, which bypasses signature
// verification. This gate is what makes that claim measurable before a signed artifact
// exists: if the permanent path accepts the unsigned candidate here, a later successful
// permanent install would prove nothing, so the gate fails loudly instead.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checked, expect, expectTrue, tempTree, track } from "./lib/harness.mjs";
import { INSTALL_PERMANENT, marionette } from "./lib/marionette.mjs";

const ID = "catpuccin-stylus@local";
const firefox = process.env.FIREFOX;
if (!firefox || !existsSync(firefox)) {
  console.log("SIGNATURE ENFORCEMENT BLOCKED: set FIREFOX to a real browser executable");
  process.exit(2);
}
const repository = resolve(import.meta.dirname, "../..");
const candidates = [
  process.env.CATP_UNSIGNED_CONTROL ? resolve(process.env.CATP_UNSIGNED_CONTROL) : null,
  process.env.CATP_RELEASE_ROOT ? join(process.env.CATP_RELEASE_ROOT, "share/catpuccin-stylus/extension") : null,
  join(repository, "release/native"),
].filter(Boolean).flatMap((entry) => {
  // The documented interface passes the candidate's path; a build directory is accepted too.
  if (!existsSync(entry)) return [];
  if (!statSync(entry).isDirectory()) return [entry];
  return readdirSync(entry).filter((name) => name.endsWith("-unsigned.xpi")).map((name) => join(entry, name));
});
const candidate = candidates[0];
if (!candidate) {
  console.log("SIGNATURE ENFORCEMENT BLOCKED: no unsigned candidate to test (run npm run native:package)");
  process.exit(2);
}

const evidence = { gate: "signature-enforcement", browser: null, candidate, candidateSHA256: createHash("sha256").update(readFileSync(candidate)).digest("hex"), enforcing: null, refused: null, addonAfterRefusal: null, checks: 0 };
if (process.env.NATIVE_EVIDENCE_DIR) {
  mkdirSync(process.env.NATIVE_EVIDENCE_DIR, { recursive: true });
  process.on("exit", () => writeFileSync(join(process.env.NATIVE_EVIDENCE_DIR, "signature-enforcement.json"), JSON.stringify(evidence, null, 2) + "\n"));
}

const profile = tempTree("catp23-signature-");
const server = createServer();
server.listen(0, "127.0.0.1");
await once(server, "listening");
const port = server.address().port;
await new Promise((done) => server.close(done));
writeFileSync(join(profile, "user.js"), `user_pref("marionette.port", ${port});\n`);
// A chrome context needs system access, which Marionette only grants when the browser is
// started with this variable set.
const browser = track(spawn(firefox, ["--headless", "--no-remote", "--profile", profile, "--marionette", "about:blank"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1", MOZ_CRASHREPORTER_DISABLE: "1" } }));
browser.logs = "";
browser.stdout.on("data", (chunk) => { browser.logs += chunk; });
browser.stderr.on("data", (chunk) => { browser.logs += chunk; });
// The browser is stopped explicitly: a live child handle keeps the gate's event loop alive,
// so the harness's exit cleanup alone would leave the process hanging after the verdict.
const stop = async (child) => {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
};

try {
  evidence.browser = execFileSync(firefox, ["--version"]).toString().trim();
  console.log(`FIREFOX ${evidence.browser}`);
  const client = await marionette(port);
  console.log("  -- Marionette session ready");
  await client.call("Marionette:SetContext", { value: "chrome" });
  const pref = (await client.call("WebDriver:ExecuteScript", { script: "return Services.prefs.getBoolPref('xpinstall.signatures.required')", args: [] })).value;
  evidence.enforcing = pref;
  expect("this Firefox enforces add-on signatures", pref, true);
  const lookup = "const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs'); return AddonManager.getAddonByID('catpuccin-stylus@local').then(a => a ? a.id : null)";
  expect("the extension is not installed beforehand", (await client.call("WebDriver:ExecuteScript", { script: lookup, args: [] })).value, null);
  const refusal = (await client.call("WebDriver:ExecuteAsyncScript", { script: INSTALL_PERMANENT, args: [candidate], scriptTimeout: 60000 }, 90000)).value;
  evidence.refused = refusal.refused ?? null;
  expectTrue("the permanent install refuses the unsigned candidate", Boolean(refusal.refused), `the permanent install accepted an unsigned artifact: ${JSON.stringify(refusal)}`);
  expect("no signed-in add-on appeared", refusal.id ?? null, null);
  const after = (await client.call("WebDriver:ExecuteScript", { script: lookup, args: [] })).value;
  evidence.addonAfterRefusal = after;
  expect("the refusal left nothing installed", after, null);
  const policy = (await client.call("WebDriver:ExecuteScript", { script: "return WebExtensionPolicy.getByID('catpuccin-stylus@local') === null", args: [] })).value;
  expect("the refusal left no extension policy behind", policy, true);
  evidence.checks = checked();
  console.log(`SIGNATURE ENFORCEMENT PASS — ${evidence.browser}; the browser's own installer refused the unsigned candidate (${JSON.stringify(evidence.refused)})`);
  process.exitCode = 0;
} catch (error) {
  console.error(`SIGNATURE ENFORCEMENT FAILED: ${error.stack}`);
  evidence.error = error.message;
  evidence.browserDiagnostics = browser.logs;
  evidence.checks = checked();
  process.exitCode = 1;
} finally {
  await stop(browser);
}
