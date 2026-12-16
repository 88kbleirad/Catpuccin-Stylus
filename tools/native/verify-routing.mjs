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
  type: "debug-push", flavor, policy: { experimentalAdapters, genericFallback: "opt-in" },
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
await gate.handle({ type: "set-exclusion", domain: "github.com" });
for (const tab of candidates.filter((tab) => new URL(tab.url).hostname.endsWith("github.com"))) check("exclusion includes subdomains", sheets.get(tab.id).length, 0);
await gate.handle({ type: "remove-exclusion", domain: "github.com" });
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
// A legacy orphan without a byte journal must remain visible and must not stack.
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
console.log(`routing gate OK — ${checks} assertions: 17 adapters, four flavors, policy, subdomains, restrictions, navigation, changed CSS recovery and visible orphan refusal`);
