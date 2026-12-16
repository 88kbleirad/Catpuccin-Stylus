#!/usr/bin/env node
// Real Firefox confirmation and about:addons controls, in the isolated browser runner.
import assert from "node:assert/strict";
import { connect } from "node:net";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { marionette, chromeScript } from "../../tools/native/lib/marionette.mjs";
const client = await marionette(Number(process.env.POC_MARIONETTE_PORT));
const ask = (message) => new Promise((resolve, reject) => {
  const socket = connect(process.env.CATPPUCCIN_STYLUS_SOCKET);
  socket.setTimeout(10000, () => socket.destroy(new Error(`timeout ${message.type}`)));
  let buffer = "";
  socket.on("connect", () => socket.write(JSON.stringify(message) + "\n"));
  socket.on("error", reject);
  socket.on("data", chunk => { buffer += chunk; if (!buffer.includes("\n")) return; socket.destroy(); const reply = JSON.parse(buffer.split("\n")[0]); if (reply.type === "error") reject(new Error(reply.reason)); else resolve(reply); });
});
const state = () => ask({ type: "debug-tab-state" });
const wait = async (label, predicate) => {
  const until = Date.now() + 15000;
  while (Date.now() < until) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 50)); }
  throw new Error(`${label} did not converge`);
};
let checks = 0;
const check = (label, actual, expected) => { assert.equal(actual, expected, label); checks++; console.log(`ok ${label}: ${actual}`); };
const content = async script => { await client.call("Marionette:SetContext", { value: "content" }); return (await client.call("WebDriver:ExecuteScript", { script, args: [] })).value; };
const click = async selector => {
  await client.call("Marionette:SetContext", { value: "content" });
  await wait(selector, async () => Boolean(await content(`return Boolean(document.querySelector(${JSON.stringify(selector)}))`)));
  const element = await client.call("WebDriver:FindElement", { using: "css selector", value: selector });
  await client.call("WebDriver:ElementClick", { id: element.value["element-6066-11e4-a52e-4f735466cecf"] });
};
const navigate = async url => {
  await chromeScript(client, `const w=Services.wm.getMostRecentWindow('navigator:browser'); w.gBrowser.loadURI(Services.io.newURI(${JSON.stringify(url)}),{triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()}); return JSON.stringify(true);`);
  await wait("destination document", async () => await content(`return location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`));
};
const broad = async () => (await state()).granted.origins.includes("https://*/*");
const choosePrompt = async allow => {
  let button;
  await wait("real permission prompt", async () => {
    button = await chromeScript(client, `const w=Services.wm.getMostRecentWindow('navigator:browser'),p=w.document.getElementById('addon-webext-permissions-notification'); const b=p?.querySelector(${JSON.stringify(allow ? ".popup-notification-primary-button" : ".popup-notification-secondary-button")}); const r=b?.getBoundingClientRect(); return JSON.stringify({open:w.document.getElementById('notification-popup')?.state==='open',label:p?.getAttribute(${JSON.stringify(allow ? "buttonlabel" : "secondarybuttonlabel")}),text:p?.textContent,x:r?(r.x+r.width/2+w.mozInnerScreenX):0,y:r?(r.y+r.height/2+w.mozInnerScreenY):0});`);
    return button.open && button.x > 0;
  });
  check("native dialog discloses all websites", button.text.includes("all websites"), true);
  check("native dialog choice label", button.label, allow ? "Allow" : "Deny");
  if (process.env.NATIVE_EVIDENCE_DIR) {
    mkdirSync(process.env.NATIVE_EVIDENCE_DIR, { recursive: true });
    execFileSync("scrot", ["-o", join(process.env.NATIVE_EVIDENCE_DIR, allow ? "permission-allow.png" : "permission-deny.png")]);
  }
  // moz-button's shadow control cannot be scrolled by Marionette on this build;
  // click its actual measured screen rectangle through X11, never mutate app state.
  execFileSync("xdotool", ["mousemove", String(Math.round(button.x)), String(Math.round(button.y)), "click", "1"]);
};
const records = async (github, example, enabled) => {
  await wait("routing after permission/policy change", async () => {
    const report = await state();
    return report.pending === 0 && report.injected.find(entry => entry.tabId === github)?.slug === "github.com" && Boolean(report.injected.find(entry => entry.tabId === example)?.slug === "generic") === enabled;
  });
  check("dedicated GitHub remains routed", (await state()).injected.find(entry => entry.tabId === github)?.slug, "github.com");
  check(`generic fallback ${enabled ? "enabled" : "disabled"}`, Boolean((await state()).injected.find(entry => entry.tabId === example)), enabled);
};
const config = join(process.env.XDG_CONFIG_HOME, "catpuccin-stylus/config.json");
mkdirSync(dirname(config), { recursive: true });
const daemon = Number(readFileSync(join(process.env.POC_ROOT, "daemon.pid"), "utf8"));
try {
  const status = (await state()).statusUrl;
  await navigate(status);
  check("optional broad access starts ungranted", await broad(), false);
  const github = (await ask({ type: "debug-open-tab", url: "https://github.com/" })).tabId;
  const example = (await ask({ type: "debug-open-tab", url: "https://example.com/" })).tabId;
  await records(github, example, true);
  await click("#grant"); await choosePrompt(false);
  await wait("denial reflected on status page", async () => (await content("return document.getElementById('access')?.textContent")) === "not granted: https://*/*");
  check("denial leaves broad access absent", await broad(), false);
  await records(github, example, true);
  await click("#grant"); await choosePrompt(true);
  await wait("grant recorded by Firefox", broad);
  check("permission granted", await broad(), true);
  await records(github, example, true);
  writeFileSync(config, JSON.stringify({ schema: 1, genericFallback: "off", experimentalAdapters: "deny" })); process.kill(daemon, "SIGHUP");
  await records(github, example, false);
  writeFileSync(config, JSON.stringify({ schema: 1, genericFallback: "opt-in", experimentalAdapters: "deny" })); process.kill(daemon, "SIGHUP");
  await records(github, example, true);
  await navigate("about:addons");
  await click("#category-extension"); await click(".addon-name-link"); await click('button[name="permissions"]');
  check("Firefox permission switch initially on", await content('return document.querySelector(\'moz-toggle[permission-key="https://*/*"]\').pressed'), true);
  await click('moz-toggle[permission-key="https://*/*"]');
  await wait("permission revoked", async () => !(await broad()));
  check("permission revoked through about:addons", await broad(), false);
  await records(github, example, true);
  check("no outstanding extension error", (await state()).badge, "");
  console.log(`permission UI gate OK — ${checks} assertions; native Deny/Allow/about:addons revoke, fallback policy and dedicated routing`);
} finally {
  try { await client.call("WebDriver:DeleteSession"); } finally { client.close(); }
}
