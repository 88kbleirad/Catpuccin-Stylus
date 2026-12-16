#!/usr/bin/env node
// Inspect the actual unsigned XPI and drive its event page through the native port.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { EXTENSION_ID, RESOURCES } from "../../native/extension/resources.mjs";
import release from "../../native/release/config.json" with { type: "json" };
import { canonicalZip, packageExtension, zipEntries } from "./package-extension.mjs";

export async function verifyProductionExtension(path) {
  const bytes = await readFile(path);
  execFileSync("unzip", ["-t", path], { stdio: "pipe" });
  const entries = zipEntries(bytes);
  assert.deepEqual(entries.map((entry) => entry.name), [...RESOURCES].sort(), "exact release allowlist");
  assert.ok(canonicalZip(bytes).equals(bytes), "canonical ZIP dates and entry order");
  const files = new Map(entries.map((entry) => [entry.name, entry.data.toString("utf8")]));
  const manifest = JSON.parse(files.get("manifest.json"));
  assert.equal(manifest.browser_specific_settings.gecko.id, EXTENSION_ID);
  assert.equal(manifest.version, release.version, "extension version matches the release contract");
  assert.deepEqual(manifest.background.scripts, ["flavors.js", "theme-map.js", "background.js"]);
  assert.equal(manifest.externally_connectable, undefined);
  for (const [name, source] of files) {
    if (!name.endsWith(".js")) continue;
    assert.doesNotMatch(source, /debug-(?:eval|restart|push|open|navigate|window|close|activate|tab|state|apply)|\.probe-|insertLog|background-test/, `${name} contains no harness hooks`);
  }

  const effects = [];
  let nativeMessage;
  let pageMessage;
  const replies = [];
  const event = () => ({ addListener() {} });
  const forbidden = (name) => (...args) => { effects.push([name, args]); throw new Error(`unexpected ${name}`); };
  const browser = {
    storage: { local: { get: async (defaults) => defaults, set: async () => {} }, session: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
    theme: { update: async () => {}, getCurrent: () => ({}) },
    runtime: {
      getManifest: () => manifest,
      getURL: (path) => `moz-extension://production/${path}`,
      connectNative: () => ({ postMessage: (message) => replies.push(message), onMessage: { addListener: (listener) => { nativeMessage = listener; } }, onDisconnect: event() }),
      onMessage: { addListener: (listener) => { pageMessage = listener; } }, onStartup: event(), onInstalled: event(),
    },
    tabs: { onUpdated: event(), onRemoved: event(), create: forbidden("tabs.create"), update: forbidden("tabs.update"), remove: forbidden("tabs.remove"), query: forbidden("tabs.query") },
    windows: { create: forbidden("windows.create"), getLastFocused: forbidden("windows.getLastFocused") },
    scripting: { executeScript: forbidden("scripting.executeScript"), insertCSS: forbidden("scripting.insertCSS") },
    action: { onClicked: event(), setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
    permissions: { getAll: async () => ({ origins: [] }), onAdded: event(), onRemoved: event() },
  };
  const context = { browser, URL, TextEncoder, setTimeout, clearTimeout };
  for (const script of manifest.background.scripts) runInNewContext(files.get(script), context, { filename: script });
  await new Promise((done) => setImmediate(done));
  assert.equal(typeof nativeMessage, "function", "real native-port handler registered");
  const hooks = ["debug-open-tab", "debug-navigate", "debug-window", "debug-close-tab", "debug-activate-tab", "debug-eval", "debug-tab-state", "debug-state", "debug-apply", "debug-push", "debug-restart"];
  for (const type of hooks) {
    nativeMessage({ type, request: type, tabId: 1, url: "https://github.com/", file: "status.js", flavor: "latte" });
    await new Promise((done) => setImmediate(done));
    const reply = replies.find((message) => message.request === type);
    assert.equal(reply?.type, "error", `${type} is refused over actual native port`);
    assert.match(reply.reason, /unknown message type/);
    assert.equal(pageMessage({ type }), undefined, `${type} is refused over runtime messaging`);
  }
  assert.equal(effects.length, 0, "debug requests have no privileged side effects");
  const status = await pageMessage({ type: "status" });
  assert.equal(status.type, "status", "production status page still works");
  assert.equal(status.report.host, "catpuccin_stylus");
  console.log(`production extension OK: ${path}; six allowlisted files, frozen ID/version, canonical ZIP, eleven debug requests refused on both interfaces`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 2 && (process.argv.length !== 4 || process.argv[2] !== "--xpi")) throw new Error("usage: node tools/native/verify-production-extension.mjs [--xpi <file>]");
  await verifyProductionExtension(process.argv[3] ? resolve(process.argv[3]) : await packageExtension());
}
