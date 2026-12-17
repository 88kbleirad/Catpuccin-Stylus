#!/usr/bin/env node
// Exercise the actual event page with browser APIs modeled at the CSS boundary.
// Live rendering remains the job of native/poc/verify-css.mjs.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { webcrypto } from "node:crypto";

const source = (await Promise.all(["background.js", "test/background-test.js"].map(path => readFile(new URL(`../../native/extension/${path}`, import.meta.url), "utf8")))).join("\n");
const { adapters } = JSON.parse(await readFile(new URL("../../native/shared/routing.json", import.meta.url)));
let handler;
let updated;
let removed;
let badge = "";
let errorTitle = "";
let checks = 0;
const tabs = new Map();
const sheets = new Map();
const session = {};
const event = () => ({ addListener() {} });
const store = {
  async get(key) { return { [key]: session[key] }; },
  async set(patch) { Object.assign(session, patch); },
  async remove(key) { delete session[key]; },
};
const browser = {
  storage: { local: { async get() { return {}; }, async set() {} }, session: store },
  runtime: {
    getManifest: () => ({ permissions: [], host_permissions: [], optional_host_permissions: [] }),
    getURL: (path) => `moz-extension://gate/${path}`,
    onMessage: event(), onStartup: event(), onInstalled: event(),
    connectNative: () => ({ onMessage: { addListener(fn) { handler = fn; } }, onDisconnect: event(), postMessage() {}, disconnect() {} }),
  },
  permissions: { async contains({ origins }) { return !origins[0].includes("unpermitted.test"); }, async getAll() { return { origins: [] }; }, onAdded: event(), onRemoved: event() },
  tabs: {
    async query() { return [...tabs.values()]; }, async get(id) { return tabs.get(id); },
    onUpdated: { addListener(fn) { updated = fn; } }, onRemoved: { addListener(fn) { removed = fn; } },
  },
  windows: { async getAll() { return [{}]; }, async getLastFocused() { return { id: 1 }; } },
  theme: { async update() {}, getCurrent: () => ({ colors: {} }) },
  action: { async setBadgeText({ text }) { badge = text; }, async setBadgeBackgroundColor() {}, async setTitle({ title }) { errorTitle = title; }, async getBadgeText() { return badge; }, onClicked: event() },
  scripting: {
    async executeScript({ target }) {
      const code = sheets.get(target.tabId)?.at(-1) ?? "";
      return [{ result: /--catppuccin-stylus-sheet:([^}]+)/.exec(code)?.[1] ?? "" }];
    },
    async insertCSS({ target, css }) {
      const entries = sheets.get(target.tabId) ?? [];
      entries.push(css);
      sheets.set(target.tabId, entries);
    },
    async removeCSS({ target, css }) {
      sheets.set(target.tabId, (sheets.get(target.tabId) ?? []).filter((entry) => entry !== css));
    },
  },
};
const context = { browser, session, crypto: webcrypto, TextEncoder, URL, setTimeout, clearTimeout, CATPPUCCIN_FLAVOR_NAMES: ["latte", "frappe", "macchiato", "mocha"], CATPPUCCIN_FLAVORS: { mocha: { red: "#f38ba8" } }, CATPPUCCIN_PROBE_KEYS: [], catppuccinTheme: () => ({}) };
runInNewContext(`${source}\nglobalThis.gate = { handle, schedule, applyAllTabs, lastPass: () => lastPass, reset() { records.clear(); recovering = true; }, forgetBytes() { for (const key of Object.keys(session)) delete session[key]; } };`, context);
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(typeof handler, "function");
const { gate } = context;
const check = (label, actual, expected) => { assert.equal(actual, expected, label); checks++; };
const payload = (flavor = "mocha", experimentalAdapters = "deny") => ({
  // The host carries the daemon's exclusion list with every push and it is the whole list.
  type: "debug-push", flavor, exclusions: [], policy: { experimentalAdapters, genericFallback: "opt-in" },
  adapters: adapters.map((entry) => ({ ...entry, css: `body { --gate:${flavor}-${entry.slug} }` })),
  covered: adapters.flatMap((entry) => entry.domains),
  generic: { domains: ["unknown.test", "github.com", "chatgpt.com"], css: "body { --gate:generic }" },
});
let seq = 0;
const add = (url) => { const tab = { id: ++seq, url }; tabs.set(tab.id, tab); return tab; };
const candidates = adapters.flatMap((entry) => entry.domains.flatMap((domain) => [add(`https://${domain}/`), add(`https://child.${domain}/`)]));
const unknown = add("https://unknown.test/");
const denied = [add("https://unpermitted.test/"), add("http://github.com/"), add("https://evilgithub.com/"), ...["about:config", "about:addons", "file:///tmp/gate", "view-source:https://github.com/", "moz-extension://gate/status.html", "chrome://browser/", "data:text/html,gate", "blob:https://github.com/gate"].map(add)];
for (const flavor of context.CATPPUCCIN_FLAVOR_NAMES) {
  for (const experimental of ["deny", "allow"]) {
    // The acknowledgement carries the request id alone, so the decision is read from the pass
    // the extension keeps in memory — the same source the browser gates reach through their
    // test-only hook.
    await gate.handle(payload(flavor, experimental));
    const report = gate.lastPass();
    for (const tab of candidates) {
      const domain = new URL(tab.url).hostname;
      const entry = adapters.find((adapter) => adapter.domains.some((d) => domain === d || domain.endsWith(`.${d}`)));
      const row = report.find((item) => item.url === tab.url);
      const allowed = experimental === "allow" || entry.status !== "experimental";
      check(`${flavor}/${experimental} ${domain}: ${JSON.stringify(row)}`, row.applied ?? null, allowed ? entry.slug : null);
      check(`one or zero sheets ${domain}`, sheets.get(tab.id)?.length ?? 0, allowed ? 1 : 0);
    }
    check("eligible unknown gets generic", report.find((row) => row.url === unknown.url).applied, "generic");
    for (const tab of denied) check(`restricted or no matching domain ${tab.url}`, sheets.get(tab.id)?.length ?? 0, 0);
  }
}
const github = candidates.find((tab) => tab.url === "https://github.com/");
// The daemon's exclusion list is part of the push and is the whole list: the extension
// adopts it instead of merging, which is what lets a domain the daemon no longer excludes
// stop being excluded in a profile that still held it.
const excluded = payload(); excluded.exclusions = ["github.com"];
await gate.handle(excluded);
for (const tab of candidates.filter((tab) => new URL(tab.url).hostname.endsWith("github.com"))) check("exclusion includes subdomains", sheets.get(tab.id).length, 0);
await gate.handle(payload());
check("include restores exactly one sheet", sheets.get(github.id).length, 1);
const off = payload(); off.policy.genericFallback = "off";
await gate.handle(off);
check("generic disabled", sheets.get(unknown.id).length, 0);
const covered = payload(); covered.adapters = covered.adapters.filter((entry) => entry.slug !== "github.com");
await gate.handle(covered);
check("disabled covered domain never falls through", sheets.get(github.id).length, 0);
await gate.handle(payload());
// Existing bytes survive the event-page record loss and a regenerated bundle.
const original = sheets.get(github.id)[0];
gate.reset();
const changed = payload(); changed.adapters.find((entry) => entry.slug === "github.com").css += "\nbody { --updated:1 }";
await gate.handle(changed);
check("updated CSS removes the old sheet after suspension", sheets.get(github.id).includes(original), false);
check("updated CSS leaves exactly one sheet", sheets.get(github.id).length, 1);
// An orphan without a byte journal must remain visible and must not stack. The extension
// has no way to rebuild the removal bytes: it asks the host for nothing, so the tab keeps
// what it has and the user reloads it.
gate.reset(); gate.forgetBytes();
await gate.handle(payload());
check("orphan refuses another insertion", sheets.get(github.id).length, 1);
check("orphan reported to the caller", gate.lastPass().find((row) => row.url === github.url).reason, "orphan stylesheet; reload required");
check("orphan keeps visible badge", badge, "!");
check("orphan error title remains visible", errorTitle.includes("reload this tab"), true);
// Navigating discards the old document; completion applies the current routing once.
sheets.delete(github.id); github.url = "https://unknown.test/redirected";
updated(github.id, { status: "loading" }); updated(github.id, { status: "complete" });
await gate.schedule(github.id);
check("navigation uses destination routing", sheets.get(github.id)?.length, 1);
const final = await gate.handle({ type: "debug-tab-state" });
check("redirect destination receives generic", final.injected.find((entry) => entry.tabId === github.id).slug, "generic");
removed(github.id); tabs.delete(github.id);
await new Promise((resolve) => setTimeout(resolve, 0));
check("closed tab removes byte journal", session[`sheet:${github.id}`], undefined);

// --- no frame the shipped event page posts carries more than the protocol -----------------
// The routing harness above loads the test assembly, which restores the pass for the gates.
// This section loads the production file alone, records every frame it posts to the native
// host, and holds it to the minimized protocol: a type, the request it answers, and a fixed
// refusal category. No frame may name a site or carry a setting.
{
  const production = await readFile(new URL("../../native/extension/background.js", import.meta.url), "utf8");
  const posted = [];
  let nativeHandler;
  const noop = () => ({ addListener() {} });
  const productionBrowser = {
    storage: { local: { get: async (defaults) => defaults, set: async () => {} }, session: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
    runtime: {
      getManifest: () => ({ permissions: [], host_permissions: [], optional_host_permissions: [] }),
      getURL: (path) => `moz-extension://frame/${path}`,
      connectNative: () => ({ postMessage: (message) => posted.push(message), onMessage: { addListener(fn) { nativeHandler = fn; } }, onDisconnect: noop() }),
      onMessage: noop(), onStartup: noop(), onInstalled: noop(),
    },
    permissions: { contains: async () => false, getAll: async () => ({ origins: [] }), onAdded: noop(), onRemoved: noop() },
    tabs: { query: async () => [], get: async () => null, onUpdated: noop(), onRemoved: noop(), create: async () => ({ id: 1 }) },
    windows: { getLastFocused: async () => ({ id: 1 }) },
    theme: { update: async () => {}, getCurrent: () => ({ colors: {} }) },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {}, onClicked: noop() },
    scripting: { insertCSS: async () => {}, removeCSS: async () => {}, executeScript: async () => [] },
  };
  const productionContext = { browser: productionBrowser, crypto: webcrypto, TextEncoder, URL, setTimeout, clearTimeout, CATPPUCCIN_FLAVOR_NAMES: ["latte", "frappe", "macchiato", "mocha"], CATPPUCCIN_FLAVORS: { mocha: { red: "#f38ba8" } }, CATPPUCCIN_PROBE_KEYS: [], catppuccinTheme: () => ({}) };
  runInNewContext(production, productionContext);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(typeof nativeHandler, "function", "the shipped event page registers a native port");
  const answer = async (message) => {
    nativeHandler(message);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return posted.at(-1);
  };
  const keys = (message) => Object.keys(message ?? {}).sort().join(",");
  check("the hello carries its type alone", keys(posted[0]), "type");
  check("…which is the only frame before a command", posted.length, 1);
  const ack = await answer({ type: "inject-css", flavor: "mocha", adapters: [], covered: [], exclusions: [], generation: "g", revision: 1, request: "host1" });
  check("an acknowledgement carries the request id alone", keys(ack), "request,type");
  const refusal = await answer({ type: "css-for", flavor: "mocha", slug: "github.com", request: "host2" });
  check("a request naming a site is refused", refusal.reason, "unknown message type");
  check("…with a fixed category and its request", keys(refusal), "reason,request,type");
  for (const frame of posted) {
    check(`frame ${JSON.stringify(frame)} stays inside the protocol`, Object.keys(frame).every((key) => ["type", "request", "reason"].includes(key)), true);
    check(`frame ${JSON.stringify(frame)} names no site`, /(?:https?:|github\.com)/.test(JSON.stringify(frame)), false);
  }
}
console.log(`routing gate OK — ${checks} assertions: 17 adapters, four flavors, policy, subdomains, restrictions, navigation, changed CSS recovery, visible orphan refusal and a minimized extension→host frame set`);
