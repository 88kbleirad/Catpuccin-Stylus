#!/usr/bin/env node
// Run after verify-css/rapid-switch against an isolated run-firefox-go.sh environment.
import assert from "node:assert/strict";
import { connect } from "node:net";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

// The probes are injected files, so they have to live in the extension the browser actually
// loaded: the isolated test assembly the runner stages, never the production directory.
const extension = process.env.CATPPUCCIN_STYLUS_TEST_EXTENSION;
if (!extension) throw new Error("source the runner's gates.sh to select the isolated test extension");
const files = new Set();
const opened = [];
process.on("exit", () => { for (const path of files) rmSync(path, { force: true }); });
const send = (request) => new Promise((resolve, reject) => {
  const socket = connect(process.env.CATPPUCCIN_STYLUS_SOCKET);
  let buffer = "";
  let settled = false;
  // Every path has to settle the promise. A socket timeout is not enough on its own: when
  // the host is killed its socket file stays behind, the connection stays pending, the
  // event loop drains and Node ends the gate as an unsettled top-level await — exit 13,
  // with the step that lost the bridge missing from the log (measured 2026-12-17 by
  // killing the host under this gate).
  const settle = (error, reply) => {
    if (settled) return;
    settled = true;
    clearTimeout(deadline);
    socket.destroy();
    if (error) reject(error); else resolve(reply);
  };
  const deadline = setTimeout(() => settle(new Error(`timeout: ${request.type}`)), 15000);
  socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
  socket.on("data", (chunk) => {
    buffer += chunk;
    if (!buffer.includes("\n")) return;
    const reply = JSON.parse(buffer.slice(0, buffer.indexOf("\n")));
    if (reply.type === "error") settle(new Error(reply.reason)); else settle(undefined, reply);
  });
  socket.on("error", (error) => settle(error));
});
const probe = async (tabId, code) => {
  const file = `.probe-${createHash("sha1").update(code).digest("hex").slice(0, 12)}.js`;
  const path = join(extension, file);
  if (!files.has(path)) { writeFileSync(path, code); files.add(path); }
  return (await send({ type: "debug-eval", tabId, file })).result[0];
};
const state = () => send({ type: "debug-tab-state" });
// The bare bridge calls carry the request type and nothing else, so a failure on the wire
// reads as `context canceled` with no way to tell which step lost it. This names the step.
const switchTheme = (flavor) => send({ type: "set-theme", flavor }).catch((error) => {
  throw new Error(`set-theme ${flavor}: ${error.message}`);
});
const record = async (tabId) => (await state()).injected.find((entry) => entry.tabId === tabId);
const wait = async (label, predicate, timeout = 30000) => {
  const until = performance.now() + timeout;
  let last;
  while (performance.now() < until) {
    try { if (await predicate()) return; } catch (error) { last = error; }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  // The label names the step, the cause is whatever the bridge said: a step that is retried
  // because the socket went away must not report "condition not reached" as if the page
  // were the problem.
  throw new Error(`${label}: ${last?.message ?? "condition not reached"}`);
};
let checked = 0;
const check = (label, actual, expected) => { assert.equal(actual, expected, label); checked++; console.log(`ok ${label}: ${actual}`); };
const open = async (url, window = false) => {
  const reply = await send({ type: window ? "debug-window" : "debug-open-tab", url });
  opened.push(reply.tabId); return reply.tabId;
};
const ready = (tabId) => wait("page load", () => probe(tabId, "document.readyState === 'complete'"), 60000);
const canvas = (tabId) => probe(tabId, "getComputedStyle(document.body).backgroundColor");
const settled = () => wait("no pending paints", async () => (await state()).pending === 0);
const palette = JSON.parse(readFileSync(new URL("../shared/flavors.json", import.meta.url))).flavors;
const rgb = (hex) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;

try {
  const a = await open("https://example.com/");
  const b = await open("https://example.com/?window=2", true);
  await Promise.all([ready(a), ready(b)]);
  await wait("both windows themed", async () => Boolean(await record(a)) && Boolean(await record(b)));
  for (const id of [a, b]) await probe(id, "window.__coverageMark = 'kept'");
  const convergence = [];
  for (const flavor of Object.keys(palette)) {
    const start = performance.now();
    await switchTheme(flavor);
    await wait(`${flavor} across windows`, async () => (await record(a))?.flavor === flavor && (await record(b))?.flavor === flavor);
    convergence.push({ flavor, milliseconds: Math.round(performance.now() - start) });
    for (const id of [a, b]) {
      check(`${flavor} canvas window ${id}`, await canvas(id), rgb(palette[flavor].base));
      check(`${flavor} retains document ${id}`, await probe(id, "window.__coverageMark"), "kept");
    }
  }
  await settled();
  // Real navigation and a concurrent switch must converge on the new document.
  await Promise.all([
    send({ type: "debug-navigate", tabId: b, url: "https://example.com/?navigated=1" }),
    switchTheme("latte"),
  ]);
  await wait("destination document", () => probe(b, "location.search === '?navigated=1' && document.readyState === 'complete'"), 60000);
  await wait("navigation + switch", async () => (await record(b))?.flavor === "latte");
  check("navigation painted current flavor", await canvas(b), rgb(palette.latte.base));
  check("navigation is a new document", await probe(b, "window.__coverageMark ?? null"), null);

  // Baseline comes from this public document; removal after the update detects leftovers.
  await send({ type: "set-exclusion", domain: "example.com" });
  await wait("excluded", async () => !(await record(a)));
  const native = await canvas(a);
  await probe(a, `(() => {
    const box = document.createElement('section'); box.id = 'coverage-media';
    box.innerHTML = '<svg width="12" height="12"><path fill="rgb(1, 2, 3)" d="M0 0h12v12H0z"/></svg><img width="12" height="12" alt="fixture"><video width="12" height="12"></video><canvas width="12" height="12"></canvas><span style="font-family:serif">🌙</span><button style="outline:2px solid rgb(1, 2, 3)">Focus</button>';
    document.body.append(box);
    const context = box.querySelector('canvas').getContext('2d'); context.fillStyle = 'rgb(1, 2, 3)'; context.fillRect(0,0,12,12);
    box.querySelector('button').focus();
  })()`);
  const mediaProbe = `JSON.stringify({
    elements: [...document.querySelectorAll('#coverage-media > *')].map(el => {
      const s=getComputedStyle(el), r=el.getBoundingClientRect(); return [el.tagName,r.width,r.height,s.fontFamily,s.filter,s.outlineStyle,s.outlineWidth];
    }),
    svg: getComputedStyle(document.querySelector('#coverage-media path')).fill,
    canvas: [...document.querySelector('#coverage-media canvas').getContext('2d').getImageData(0,0,1,1).data],
    focus: document.activeElement === document.querySelector('#coverage-media button'),
  })`;
  const nativeMedia = await probe(a, mediaProbe);
  await send({ type: "remove-exclusion", domain: "example.com" });
  await wait("included", async () => Boolean(await record(a)));
  check("SVG canvas emoji media and focus preserved", await probe(a, mediaProbe), nativeMedia);
  await probe(a, "document.getElementById('coverage-media').remove()");
  await settled();
  const old = await record(a);
  const cssPath = join(process.env.XDG_DATA_HOME, "catpuccin-stylus", "generated", old.flavor, "generic.css");
  const css = readFileSync(cssPath, "utf8");
  try {
    writeFileSync(cssPath, `${css}\n:root { --coverage-build: updated }\n`);
    await send({ type: "debug-restart" });
    await wait("new host after background loss", async () => {
      const entry = await record(a);
      return Boolean(entry && entry.identity !== old.identity);
    });
    check("generated CSS update applied", await probe(a, 'getComputedStyle(document.documentElement).getPropertyValue("--coverage-build").trim()'), "updated");
    await send({ type: "set-exclusion", domain: "example.com" });
    await wait("updated sheet removed", async () => !(await record(a)));
    check("generated update leaves no orphan paint", await canvas(a), native);
    check("generated update leaves no marker", await probe(a, 'getComputedStyle(document.documentElement).getPropertyValue("--catppuccin-stylus-sheet").trim()'), "");
  } finally { writeFileSync(cssPath, css); }
  await send({ type: "remove-exclusion", domain: "example.com" });
  await wait("restored generated sheet", async () => Boolean(await record(a)));

  // Actual restricted pages are opened; Firefox may canonicalize their URLs.
  for (const url of ["about:config", "about:addons", "file:///dev/null", "view-source:https://example.com/", "data:text/html,coverage", "chrome://browser/content/browser.xhtml"]) {
    let id;
    try {
      id = await open(url);
    } catch (error) {
      check(`Firefox refuses opening ${url}`, /Illegal URL|Access denied/.test(error.message), true);
      await send({ type: "push-css", flavor: "latte" });
      continue;
    }
    await settled();
    const report = await send({ type: "push-css", flavor: "latte" });
    check(`restricted ${url}`, report.tabs.some((tab) => tab.url === url && tab.applied), false);
    check(`no record for restricted ${url}`, Boolean(await record(id)), false);
  }
  check("restricted sweep leaves error surface clear", (await state()).badge, "");

  // Preserve real site's media geometry, SVG fill, focus treatment and canvas pixels.
  const github = await open("https://github.com/"); await ready(github);
  const media = `JSON.stringify([...document.querySelectorAll('svg,img,video,canvas')].slice(0,30).map(el => { const r=el.getBoundingClientRect(), s=getComputedStyle(el); return [el.tagName, r.width, r.height, s.fontFamily, s.filter]; }))`;
  await send({ type: "set-exclusion", domain: "github.com" });
  await wait("github excluded", async () => !(await record(github)));
  const before = await probe(github, media);
  await send({ type: "remove-exclusion", domain: "github.com" });
  await wait("github included", async () => Boolean(await record(github)));
  check("existing media geometry fonts and filters preserved", await probe(github, media), before);

  const processes = [];
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      const env = readFileSync(`/proc/${pid}/environ`, "utf8");
      const cmd = readFileSync(`/proc/${pid}/cmdline`, "utf8");
      if (!env.includes(`POC_ROOT=${process.env.POC_ROOT}\0`) || !cmd.includes("catpuccin-stylus")) continue;
      const status = readFileSync(`/proc/${pid}/status`, "utf8");
      const role = cmd.includes("catpuccin-stylus-host") ? "host" : cmd.includes("daemon") ? "daemon" : null;
      if (role) processes.push({ role, rssKiB: Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0), threads: Number(/Threads:\s+(\d+)/.exec(status)?.[1] ?? 0), descriptors: readdirSync(`/proc/${pid}/fd`).length });
    } catch { /* process exited */ }
  }
  console.log(JSON.stringify({ convergence, processes }));
  console.log(`live production coverage OK — ${checked} assertions`);
} finally {
  // Cleanup talks to the same bridge the gate may have just lost, so it must never throw
  // over the failure the gate is already reporting: a `connect ENOENT` raised here would
  // name the cleanup instead of the step whose socket went away (this is what the CI run
  // of 2026-12-17 10:27 did, and why the step that lost the bridge was not in the log).
  try {
    for (const id of opened) await send({ type: "debug-close-tab", tabId: id });
    await send({ type: "remove-exclusion", domain: "example.com" });
    await send({ type: "remove-exclusion", domain: "github.com" });
    await settled();
  } catch (error) {
    console.log(`cleanup did not finish: ${error.message}`);
  }
}
