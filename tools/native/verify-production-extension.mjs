#!/usr/bin/env node
// Inspect the actual unsigned XPI and drive its event page through the native port.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
  assert.equal(manifest.browser_specific_settings.gecko.strict_min_version, release.strictMinVersion, "minimum Firefox version matches the release contract");
  assert.deepEqual(manifest.browser_specific_settings.gecko.data_collection_permissions, release.dataCollection, "data collection declaration matches the release contract");
  assert.deepEqual(manifest.background.scripts, ["flavors.js", "theme-map.js", "background.js"]);
  assert.equal(manifest.externally_connectable, undefined);
  for (const [name, source] of files) {
    if (!name.endsWith(".js")) continue;
    assert.doesNotMatch(source, /debug-(?:eval|restart|push|open|navigate|window|close|activate|tab|state|apply)|\.probe-|insertLog|background-test/, `${name} contains no harness hooks`);
    // The minimized protocol has no extension→host request for a compiled sheet and no
    // helper through which one could be made.
    assert.doesNotMatch(source, /css-for|callHost/, `${name} sends no request for a compiled sheet`);
    // The native port and the browser APIs are the only transports: nothing can leave the
    // browser by another path, so no data-collection category can be reached by accident.
    assert.doesNotMatch(source, /fetch\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts/, `${name} opens no network transport`);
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
    // A query is not a privileged effect: the push sweeps it, and an empty list is the
    // modeled browser having no tabs. insertCSS and executeScript must still never run.
    tabs: { onUpdated: event(), onRemoved: event(), create: forbidden("tabs.create"), update: forbidden("tabs.update"), remove: forbidden("tabs.remove"), query: async () => [] },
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
  // Every refusal the native port can produce carries one fixed category and nothing else.
  // The inputs deliberately carry a site, a flavour name and a secret marker: an input field
  // must never be echoed into a frame.
  const unsatisfied = async (message, request, reason) => {
    nativeMessage(message);
    await new Promise((done) => setImmediate(done));
    const reply = replies.at(-1);
    assert.deepEqual({ ...reply }, { type: "error", request, reason }, `a refusal carries the category ${reason} alone`);
    assert.doesNotMatch(JSON.stringify(reply), /secret|example\.com|mocha|latte|frappe|macchiato/, `a refusal echoes nothing: ${JSON.stringify(reply)}`);
  };
  await unsatisfied({ type: "https://example.com/secret", flavor: "mocha", request: "probe-unknown" }, "probe-unknown", "unknown message type");
  await unsatisfied({ type: "set-theme", flavor: "secret-flavour", request: "probe-flavor" }, "probe-flavor", "unknown flavor");
  // A handler that throws keeps its detail inside the browser and answers with the category.
  const themeUpdate = browser.theme.update;
  browser.theme.update = async () => { throw new Error("https://example.com/secret could not be themed"); };
  await unsatisfied({ type: "set-theme", flavor: "mocha", request: "probe-failed" }, "probe-failed", "the message failed");
  browser.theme.update = themeUpdate;
  // A frame the port cannot answer is not answered: the listener ignores anything without
  // the host's request id. The runtime listener answers only a status request, so the
  // non-object guard inside the handler is not part of the native-port vocabulary: the port
  // can produce exactly three categories, which the assertions above pin down.
  const before = replies.length;
  nativeMessage(null);
  nativeMessage("hello there");
  nativeMessage({ type: "set-theme", flavor: "mocha" });
  await new Promise((done) => setImmediate(done));
  assert.equal(replies.length, before, "a message without the host's request id is not answered");
  assert.equal(await pageMessage(null), undefined, "the runtime listener answers only a status request");
  assert.equal(replies.length, before, "the runtime path is not a native-port frame");
  // The frames this artifact posts to the native host stay inside the minimized protocol:
  // the hello is a notification, an acknowledgement echoes the request id alone, and a
  // refusal carries a fixed category. Nothing names a site, a flavour or a setting.
  // The frames were built inside the extension's own realm, so they are compared as plain
  // objects rather than by prototype identity.
  assert.deepEqual({ ...replies[0] }, { type: "hello" }, "hello carries only its type");
  nativeMessage({ type: "inject-css", flavor: "mocha", adapters: [], covered: [], exclusions: ["stale.example"], generation: "g", revision: 1, request: "prod-ack" });
  await new Promise((done) => setImmediate(done));
  const ack = replies.find((message) => message.request === "prod-ack");
  assert.deepEqual({ ...ack }, { type: "ack", request: "prod-ack" }, "an acknowledgement carries the request id alone");
  const allowed = new Set(["type", "request", "reason"]);
  const categories = new Set(["unknown message type", "unknown flavor", "the message failed"]);
  for (const reply of replies) {
    assert.ok(Object.keys(reply).every((key) => allowed.has(key)), `no frame carries a field outside the protocol: ${JSON.stringify(reply)}`);
    assert.doesNotMatch(JSON.stringify(reply), /https?:|stale\.example|example\.com|secret/, `no frame names a site: ${JSON.stringify(reply)}`);
    if (reply.type === "error") assert.ok(categories.has(reply.reason), `a native-port refusal carries a fixed category: ${JSON.stringify(reply)}`);
    if (reply.type === "ack") assert.deepEqual(Object.keys(reply).sort(), ["request", "type"], `an acknowledgement carries the request id alone: ${JSON.stringify(reply)}`);
  }
  const status = await pageMessage({ type: "status" });
  assert.equal(status.type, "status", "production status page still works");
  assert.equal(status.report.host, "catpuccin_stylus");
  console.log(`production extension OK: ${path}; six allowlisted files, frozen ID/version, canonical ZIP, none-declaration, no network transport, eleven debug requests refused, exact refusal categories that echo nothing, and a minimized extension→host frame set`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 2 && (process.argv.length !== 4 || process.argv[2] !== "--xpi")) throw new Error("usage: node tools/native/verify-production-extension.mjs [--xpi <file>]");
  // A candidate built for this check is a build output, not a distribution artifact: it goes
  // to a temporary directory, never into dist/ (the Stylus release gate treats dist/ as a
  // flat listing and a nested directory there is an EISDIR).
  await verifyProductionExtension(process.argv[3] ? resolve(process.argv[3]) : await packageExtension(mkdtempSync(join(tmpdir(), "catpuccin-xpi-"))));
}
