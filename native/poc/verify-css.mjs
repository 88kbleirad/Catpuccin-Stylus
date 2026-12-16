#!/usr/bin/env node
// Proves that the collection's own adapters reach already-open tabs through the
// native bridge: no reload, no stacked stylesheets, all four flavours, the generic
// fallback and a per-domain exclusion.
//
//   source "$POC_ROOT/env.sh"       # written by native/poc/run-firefox-go.sh
//   node native/poc/verify-css.mjs
//
// Firefox inserts `cssOrigin: "user"` CSS as a user-origin sheet, which page
// script cannot enumerate: `document.styleSheets` keeps its size when the
// extension injects (this gate proves the counter is not simply broken by adding
// and removing a page-authored <style>). Non-stacking is therefore proved by
// removing the current sheet again — if an earlier flavour had accumulated, the
// page would stay themed after the exclusion instead of returning to its own
// paint. The cascade assertion pins the reason for the user origin: a page's own
// `!important` rule loses to it.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { connect } from "node:net";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tempTree } from "../../tools/native/lib/harness.mjs";

const require = createRequire(import.meta.url);
const { flavors } = require("../shared/flavors.json");
const routing = require("../shared/routing.json");
const NAMES = Object.keys(flavors);
const shots = tempTree("catppuccin-poc-css-");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let checked = 0;
const expect = (label, actual, expected) => {
  if (String(actual) !== String(expected)) throw new Error(`${label}: ${actual}, expected ${expected}`);
  checked += 1;
  console.log(`  ok ${label.padEnd(38)} ${actual}`);
};

const send = (request) =>
  new Promise((resolve, reject) => {
    const client = connect(process.env.CATPPUCCIN_STYLUS_SOCKET ?? join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), "bridge.sock"));
    let buffer = "";
    client.on("connect", () => client.write(`${JSON.stringify(request)}\n`));
    client.on("data", (chunk) => {
      buffer += chunk;
      if (!buffer.includes("\n")) return;
      client.end();
      resolve(JSON.parse(buffer.slice(0, buffer.indexOf("\n"))));
    });
    client.on("error", reject);
  });

// Manifest V3 refuses eval in the extension and in the injected sandbox, so a probe cannot
// travel as a string: it travels as a file that the browser compiles as a content script,
// and the file's completion value is what an eval would have returned. The name is the
// digest of the probe, because Firefox caches a compiled script by URL — two probes in one
// file would be the first probe twice. Dot-prefixed, so `web-ext build` never packages one.
const EXTENSION = process.env.CATPPUCCIN_STYLUS_TEST_EXTENSION;
if (!EXTENSION) throw new Error("source the runner's gates.sh to select the isolated test extension");
const PROBES = new Map();
process.on("exit", () => {
  for (const probe of PROBES.values()) rmSync(probe.path, { force: true });
});

const evaluate = async (tabId, code) => {
  let probe = PROBES.get(code);
  if (!probe) {
    const file = `.probe-${createHash("sha1").update(code).digest("hex").slice(0, 12)}.js`;
    const path = join(EXTENSION, file);
    await writeFile(path, `${code}\n`);
    probe = { file, path };
    PROBES.set(code, probe);
  }
  const reply = await send({ type: "debug-eval", tabId, file: probe.file });
  if (reply.type === "error") throw new Error(reply.reason);
  return reply.result?.[0];
};

const openTab = async (url) => (await send({ type: "debug-open-tab", url })).tabId;
const rgb = (hex) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;

const waitFor = async (tabId, condition, timeout = 150000) => {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeout) {
    // A tab that is still navigating has no host permission yet; keep polling, but keep
    // the last refusal: a gate that times out has to say why.
    try {
      if (await evaluate(tabId, condition)) return true;
    } catch (error) {
      last = error.message;
    }
    await sleep(500);
  }
  if (last) console.log(`  -- ${condition.slice(0, 40)}… never held: ${last}`);
  return false;
};

// `leaked` asks the page whether any stylesheet it can see carries this extension's marker:
// a user-origin sheet is not in document.styleSheets at all, so the answer must be false. It
// replaces a count comparison, which a page that hydrates its own stylesheets (github.com)
// makes look like an injection when it is not.
const PAGE = `JSON.stringify({
  bg: getComputedStyle(document.body).backgroundColor,
  ink: getComputedStyle(document.body).color,
  root: getComputedStyle(document.documentElement).backgroundColor,
  token: getComputedStyle(document.documentElement).getPropertyValue("--bgColor-default").trim(),
  sheets: document.styleSheets.length,
  leaked: [...document.styleSheets].some((sheet) => { try { return [...sheet.cssRules].some((rule) => rule.cssText.includes("--catppuccin-stylus-sheet")); } catch { return false; } }),
  mark: window.__pocMark ?? null,
})`;
const snapshot = async (tabId) => JSON.parse(await evaluate(tabId, PAGE));

// github.com appends stylesheets of its own while it hydrates, so the reference is taken
// only once the page's own count has stopped moving: a baseline captured too early would
// make a later, unrelated sheet look like one this extension inserted.
const settle = async (tabId, timeout = 20000) => {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeout) {
    const page = await snapshot(tabId);
    if (last !== null && page.sheets === last.sheets) return page;
    last = page;
    await sleep(400);
  }
  return last ?? snapshot(tabId);
};

const exclusion = async (type, domain) => {
  const reply = await send({ type, domain });
  if (reply.type === "error") throw new Error(`${type} ${domain}: ${reply.reason}`);
  return reply;
};

const bookkeeping = async () => (await send({ type: "debug-tab-state" })).injected;

// The daemon owns the exclusion list; the extension converges through the push that
// follows a change. Waiting for the record to appear or disappear is a wait for the sheet
// itself, because the record is written after insertCSS and dropped after removeCSS.
const waitRecord = async (tabId, present, timeout = 60000) => {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const has = (await bookkeeping()).some((entry) => entry.tabId === tabId);
    if (has === present) return true;
    await sleep(100);
  }
  return false;
};

const expectRecord = async (label, tabId, present) => {
  if (!(await waitRecord(tabId, present))) throw new Error(`${label}: the record never ${present ? "appeared" : "disappeared"}`);
  checked += 1;
  console.log(`  ok ${label.padEnd(38)} ${present ? "one sheet" : "none"}`);
};

// --- tabs under test: dedicated adapters and the generic fallback ----------
const targets = [
  { name: "github.com", host: "github.com", url: "https://github.com/", kind: "github.com", token: true },
  { name: "example.com", host: "example.com", url: "https://example.com/", kind: "generic", token: false },
  { name: "senglish.net", host: "senglish.net", url: "https://senglish.net/", kind: "senglish.net", token: false },
];

for (const target of targets) {
  const adapter = routing.adapters.find((entry) => entry.domains.includes(target.host));
  expect(`${target.host} routes to ${target.kind}`, adapter?.slug ?? "generic", target.kind);
}

// The reference is the page's own paint, captured with the extension's sheet
// excluded, so it does not depend on whatever the extension applied at start-up.
for (const target of targets) {
  target.tabId = await openTab(target.url);
  if (!(await waitFor(target.tabId, "document.readyState === 'complete'"))) throw new Error(`${target.host} did not finish loading`);
  await exclusion("set-exclusion", target.host);
}
for (const target of targets) await expectRecord(`${target.host} sheet removed by the exclusion`, target.tabId, false);
for (const target of targets) {
  target.native = await settle(target.tabId);
  await exclusion("remove-exclusion", target.host);
  await evaluate(target.tabId, "window.__pocMark = 'kept'; undefined");
  console.log(`${target.host}: opened (own paint ${target.native.bg}, ${target.native.sheets} sheets)`);
}
for (const target of targets) await expectRecord(`${target.host} restyled after re-inclusion`, target.tabId, true);

// --- what the page can and cannot see of an injected user-origin sheet ----
{
  const { tabId } = targets[1];
  const own = await evaluate(tabId, `(() => {
    const probe = document.createElement("style");
    probe.id = "poc-probe";
    probe.textContent = "#poc-probe-target { color: red }";
    document.head.append(probe);
    return document.styleSheets.length;
  })()`);
  expect("a page-authored <style> is counted", own, targets[1].native.sheets + 1);
  const gone = await evaluate(tabId, `(() => { document.getElementById("poc-probe")?.remove(); return document.styleSheets.length; })()`);
  expect("and removing it returns the count", gone, targets[1].native.sheets);
}

// --- four flavours, live, on the same tabs --------------------------------
for (const flavor of NAMES) {
  const theme = await send({ type: "set-theme", flavor });
  if (theme.type !== "ack") throw new Error(`set-theme ${flavor}: ${theme.reason}`);
  const push = await send({ type: "push-css", flavor });
  if (push.type !== "ack") throw new Error(`push-css ${flavor}: ${push.reason}`);
  const palette = Object.values(flavors[flavor]).map((hex) => rgb(hex));
  const injected = await bookkeeping();
  console.log(`${flavor}`);
  for (const target of targets) {
    const report = push.tabs.find((tab) => tab.url?.includes(target.host));
    if (!report) throw new Error(`${target.host}: no report from the extension`);
    expect(`${target.host} adapter`, report.applied ?? report.reason, target.kind);
    const page = await snapshot(target.tabId);
    if (!palette.includes(page.bg)) throw new Error(`${target.host}: background ${page.bg} is not a ${flavor} colour`);
    checked += 1;
    console.log(`  ok ${(target.host + " canvas").padEnd(38)} ${page.bg}`);
    expect(`${target.host} not reloaded`, page.mark, "kept");
    // A user-origin sheet is invisible to page script: the page's own list must not gain it.
    expect(`${target.host} sheet is not a page stylesheet`, page.leaked, false);
    console.log(`  -- ${target.host} page stylesheets        ${page.sheets}`);
    // The adapter names the flavour's `base` as the canvas; github.com reaches it
    // through its own token, which is the adapter's declaration, not a coincidence.
    // The custom property comes back as the authored token, so compare the hex.
    if (target.token) expect(`${target.host} token`, page.token.toLowerCase(), flavors[flavor].base.toLowerCase());
    // One record per tab, and it names the flavour that was just pushed: the
    // extension removes that exact code before inserting the next one.
    const records = injected.filter((entry) => entry.tabId === target.tabId);
    expect(`${target.host} injections tracked`, records.map((entry) => entry.flavor).join(","), flavor);
  }
}

// --- the two switches reach a live website ---------------------------------
// `squareUI` and `typography` are compiled into every pushed sheet, so a measured
// change here is the engine working through the bridge rather than the compiler
// alone. github.com carries hundreds of rounded elements of its own and its machine
// text is not Maple; the page's own height is compared as well, because a theme that
// squares boxes must not move layout.
{
  const target = targets[0];
  const mono = `(() => {
    let probe = document.getElementById("poc-mono");
    if (!probe) {
      probe = document.createElement("code");
      probe.id = "poc-mono";
      probe.textContent = "x";
      document.body.append(probe);
    }
    const all = [...document.querySelectorAll("body *")];
    const round = all.filter((el) => {
      const value = getComputedStyle(el).borderRadius;
      return value && value !== "0px" && value !== "0%";
    });
    return JSON.stringify({
      round: round.length,
      family: getComputedStyle(probe).fontFamily.split(",")[0].replace(/["']/g, "").trim(),
      height: document.documentElement.scrollHeight,
    });
  })()`;
  const stack = (await readFile(join(import.meta.dirname, "..", "..", "src", "lib", "typography.less"), "utf8")).match(/@font-stack:\s*"([^"]+)"/)?.[1];
  if (!stack) throw new Error("src/lib/typography.less declares no @font-stack");
  const measure = async () => JSON.parse(await evaluate(target.tabId, mono));
  await exclusion("set-exclusion", target.host);
  await expectRecord(`${target.host} sheet off`, target.tabId, false);
  const off = await measure();
  await exclusion("remove-exclusion", target.host);
  await expectRecord(`${target.host} sheet back on`, target.tabId, true);
  const on = await measure();
  console.log(`switches (${target.host})`);
  console.log(`  ${"rounded elements off -> on".padEnd(38)} ${off.round} -> ${on.round}`);
  console.log(`  ${"machine text off -> on".padEnd(38)} ${off.family} -> ${on.family}`);
  console.log(`  ${"page height off -> on".padEnd(38)} ${off.height} -> ${on.height}`);
  expect("rounded elements with the switches off", off.round > 0, true);
  expect("rounded elements with squareUI on", on.round, 0);
  expect("machine text off is not the engine's", off.family === stack, false);
  expect("machine text with typography on", on.family, stack);
  expect("page height unchanged", on.height, off.height);
  await evaluate(target.tabId, `document.getElementById("poc-mono")?.remove(); undefined`);
}

// --- the user origin outranks the page's own !important -------------------
{
  const { tabId, native } = targets[1];
  const themed = await snapshot(tabId);
  const hostile = await evaluate(tabId, `(() => {
    const rule = document.createElement("style");
    rule.id = "poc-hostile";
    rule.textContent = "body { background-color: rgb(255, 0, 0) !important }";
    document.head.append(rule);
    return getComputedStyle(document.body).backgroundColor;
  })()`);
  console.log("origin");
  expect("a page !important rule does not win", hostile, themed.bg);
  expect("and it is not the native paint", hostile === native.bg, false);
  await evaluate(tabId, `document.getElementById("poc-hostile")?.remove(); undefined`);
}

// --- exclusion stops the stylesheet on one domain only ---------------------
{
  await exclusion("set-exclusion", "senglish.net");
  await expectRecord("senglish.net sheet removed", targets[2].tabId, false);
  const [github, example, senglish] = await Promise.all(targets.map((target) => snapshot(target.tabId)));
  console.log("exclusion");
  expect("senglish.net returns to its own paint", senglish.bg, targets[2].native.bg);
  expect("github.com keeps the theme", github.bg !== targets[0].native.bg, true);
  expect("example.com keeps the theme", example.bg !== targets[1].native.bg, true);
}

// --- after four switches, one removal leaves nothing behind ---------------
// Every flavour wrote the same properties, so a leaked sheet is invisible in the
// paint until the current one goes away; this is what makes the leak visible.
{
  for (const target of targets) await exclusion("set-exclusion", target.host);
  for (const target of targets) await expectRecord(`${target.host} sheet removed`, target.tabId, false);
  console.log("accumulation after four flavours");
  for (const target of targets) {
    const page = await snapshot(target.tabId);
    expect(`${target.host} keeps no earlier sheet`, page.bg, target.native.bg);
    expect(`${target.host} carries no adapter record`, (await bookkeeping()).filter((entry) => entry.tabId === target.tabId).length, 0);
  }
  for (const target of targets) await exclusion("remove-exclusion", target.host);
  for (const target of targets) await expectRecord(`${target.host} one sheet back`, target.tabId, true);
  for (const target of targets) {
    const page = await snapshot(target.tabId);
    expect(`${target.host} repainted after re-inclusion`, page.bg !== target.native.bg, true);
  }
}

// --- a tab opened after the switch receives the current flavour ------------
{
  await send({ type: "set-theme", flavor: "frappe" });
  const push = await send({ type: "push-css", flavor: "frappe" });
  if (push.type !== "ack") throw new Error(push.reason);
  const tabId = await openTab("https://example.com/");
  if (!(await waitFor(tabId, "document.readyState === 'complete'"))) throw new Error("the new tab did not finish loading");
  const applied = await waitFor(tabId, `getComputedStyle(document.body).backgroundColor !== "${targets[1].native.bg}"`);
  console.log("new tab");
  expect("new tab receives the current theme", applied, true);
  const page = await snapshot(tabId);
  if (!Object.values(flavors.frappe).map(rgb).includes(page.bg)) throw new Error(`new tab background ${page.bg} is not a frappe colour`);
  checked += 1;
  console.log(`  ok ${"new tab canvas".padEnd(38)} ${page.bg}`);
}

// --- screenshots per flavour for the record -------------------------------
for (const flavor of NAMES) {
  await send({ type: "set-theme", flavor });
  await send({ type: "push-css", flavor });
  await send({ type: "debug-activate-tab", tabId: targets[0].tabId });
  await sleep(800);
  execFileSync("scrot", ["-o", join(shots, `github-${flavor}.png`)]);
}
await send({ type: "set-theme", flavor: "mocha" });
await send({ type: "push-css", flavor: "mocha" });

console.log(`\ncss gate OK — ${checked} assertion(s): ${routing.adapters.length} adapter(s) in the routing table, four flavours, generic fallback, one-domain exclusion, no accumulation and a new tab; screenshots in ${shots}`);
