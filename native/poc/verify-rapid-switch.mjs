#!/usr/bin/env node
// Phase 17's gate for the browser side: a burst of switches, a background context that lost
// its memory, the policy the daemon sends, and the error surface. It runs against the same
// supervised environment as the Phase 13 gates and needs the debug bridge, so the host must
// have been started with CATPPUCCIN_STYLUS_DEBUG=1 (native/poc/run-firefox-go.sh does).
//
//   source "$POC_ROOT/gates.sh"
//   node native/poc/verify-rapid-switch.mjs
//
// What it proves, and why each assertion is the one that catches a real regression:
//
//   * a burst of switches converges on the last one and leaves one sheet per tab — the
//     insertCSS counter per tab may never exceed the number of switches, and a single
//     removal has to return the page to its own paint;
//   * a background context that lost its record map adopts the sheets that are already in
//     the tabs (the sheet carries its identity, the extension reads it back) instead of
//     inserting a second copy;
//   * the payload's policy is enforced in the extension as well as in the host: an
//     experimental adapter a denying policy should never have sent is still refused, and
//     the generic fallback is refused on a domain the routing table covers;
//   * a failure is visible: the badge says so and the status page carries the reason.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { connect } from "node:net";
import { join } from "node:path";
import { rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";

const require = createRequire(import.meta.url);
const { flavors } = require("../shared/flavors.json");
const NAMES = Object.keys(flavors);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let checked = 0;

const expect = (label, actual, expected) => {
  if (String(actual) !== String(expected)) throw new Error(`${label}: ${actual}, expected ${expected}`);
  checked += 1;
  console.log(`  ok ${label.padEnd(46)} ${actual}`);
};

const expectTrue = (label, condition, note = "") => {
  if (!condition) throw new Error(`${label}${note ? `: ${note}` : ""}`);
  checked += 1;
  console.log(`  ok ${label.padEnd(46)} ${note || "true"}`);
};

const send = (request) =>
  new Promise((resolve, reject) => {
    const client = connect(process.env.CATPPUCCIN_STYLUS_SOCKET ?? join(process.env.XDG_RUNTIME_DIR ?? "/tmp", "bridge.sock"));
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

// Manifest V3 refuses eval, so a probe travels as a file the browser compiles as a content
// script: the name is the digest of the probe, because a compiled script is cached by URL.
const EXTENSION = process.env.CATPPUCCIN_STYLUS_TEST_EXTENSION;
if (!EXTENSION) throw new Error("source the runner's gates.sh to select the isolated test extension");
const PROBES = new Map();
process.on("exit", () => {
  for (const probe of PROBES.values()) rmSync(probe.path, { force: true });
});

const probeFor = async (code) => {
  let probe = PROBES.get(code);
  if (!probe) {
    const file = `.probe-${createHash("sha1").update(code).digest("hex").slice(0, 12)}.js`;
    const path = join(EXTENSION, file);
    await writeFile(path, `${code}\n`);
    probe = { file, path };
    PROBES.set(code, probe);
  }
  return probe;
};

const evaluate = async (tabId, code) => {
  const reply = await send({ type: "debug-eval", tabId, file: (await probeFor(code)).file });
  if (reply.type === "error") throw new Error(reply.reason);
  return reply.result?.[0];
};

const openTab = async (url) => (await send({ type: "debug-open-tab", url })).tabId;
const rgb = (hex) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;
const canvas = `getComputedStyle(document.body).backgroundColor`;
const marker = `getComputedStyle(document.documentElement).getPropertyValue("--catppuccin-stylus-sheet").trim()`;

// The host is spawned when the extension opens its port and exits when the port closes, so a
// simulated suspension takes the debug bridge with it: Firefox spawns the next host when the
// extension reconnects, and every poll in this gate waits for that instead of failing.
const state = async () => {
  for (let attempt = 0; attempt < 600; attempt++) {
    try {
      return await send({ type: "debug-tab-state" });
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ECONNREFUSED") throw error;
    }
    await sleep(100);
  }
  throw new Error("the debug bridge never came back");
};
// The daemon is the authority on what the collection should be; the host's cached view can lag
// behind it, so the gate asks the daemon itself over its own socket (the IPC contract in
// docs/native/ipc-protocol.md). The extension's painted revision matching the daemon's is what
// "the burst has drained" means.
let ipcSeq = 0;
const daemonState = async () => {
  const reply = await new Promise((resolve, reject) => {
    const client = connect(join(process.env.XDG_RUNTIME_DIR ?? "/tmp", "catpuccin-stylus", "control.sock"));
    let buffer = "";
    client.on("connect", () => client.write(`${JSON.stringify({ v: 1, id: `gate${++ipcSeq}`, method: "get-state" })}\n`));
    client.on("data", (chunk) => {
      buffer += chunk;
      if (!buffer.includes("\n")) return;
      client.end();
      resolve(JSON.parse(buffer.slice(0, buffer.indexOf("\n"))));
    });
    client.on("error", reject);
  });
  if (!reply.ok) throw new Error(`the daemon refused get-state: ${reply.error?.message ?? "unknown"}`);
  return reply.result;
};

const drained = async () => (await state()).revision === (await daemonState()).revision;

// A burst leaves debounced passes behind, and a push that joins one answers with the report of
// the pass that was already running. Waiting for "the daemon's revision is painted and no pass
// is in flight" is what makes the next measurement describe the push that asked for it.
const idle = async () => ((await state()).pending ?? 0) === 0 && (await drained());

const recordsOf = (snapshot, tabId) => snapshot.injected.filter((entry) => entry.tabId === tabId);
const insertsOf = (snapshot, tabId) => snapshot.injected.find((entry) => entry.tabId === tabId)?.inserts ?? 0;

const waitFor = async (label, check, timeout = 60000) => {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeout) {
    last = await check();
    if (last === true) return true;
    await sleep(150);
  }
  throw new Error(`${label} did not hold within ${timeout} ms`);
};

const waitUntil = (label, condition, timeout) => waitFor(label, async () => (await condition()) === true, timeout);

// --- the two tabs under test -------------------------------------------------
// A tab that is still navigating has no host permission yet, so the loading wait treats the
// refusal as "not yet" instead of failing the gate on the browser's own timing.
const ready = async (tabId) => {
  try {
    return (await evaluate(tabId, `document.readyState === 'complete'`)) === true;
  } catch {
    return false;
  }
};

const github = await openTab("https://github.com/");
const example = await openTab("https://example.com/");
for (const tabId of [github, example]) await waitFor(`tab ${tabId} to load`, () => ready(tabId));
await sleep(500);

// The reference: the page's own paint, with the extension's sheet out of the way.
const exclusion = async (type, domain) => {
  const reply = await send({ type, domain });
  if (reply.type === "error") throw new Error(`${type} ${domain}: ${reply.reason}`);
  return reply;
};
await exclusion("set-exclusion", "github.com");
await exclusion("set-exclusion", "example.com");
await waitUntil("the sheets to be removed", async () => (await state()).injected.every((entry) => entry.tabId !== github && entry.tabId !== example));
const native = { github: await evaluate(github, canvas), example: await evaluate(example, canvas) };
await exclusion("remove-exclusion", "github.com");
await exclusion("remove-exclusion", "example.com");
await waitUntil("the sheets to come back", async () => {
  const snapshot = await state();
  return recordsOf(snapshot, github).length === 1 && recordsOf(snapshot, example).length === 1;
});

// --- one sheet per tab after a burst of switches -----------------------------
{
  const before = await state();
  const switches = 12;
  const order = Array.from({ length: switches }, (_, index) => NAMES[index % NAMES.length]);
  // The burst is the production path: a script that switches the flavour faster than the
  // browser repaints. Every command is written as soon as the previous one is written, not
  // when it is answered.
  await Promise.all(order.map((flavor) => send({ type: "set-theme", flavor })));
  // The daemon coalesces events and the host applies them in order, so the burst has drained
  // once the revision the extension painted is the daemon's own. A push still in flight would
  // paint after the reads below and make the gate measure the wrong state.
  await waitUntil("the burst to drain", drained, 60000);
  const last = (await daemonState()).state.theme.flavor;
  await waitUntil(
    "the tabs to end on the last flavour",
    async () => {
      const snapshot = await state();
      return recordsOf(snapshot, github)[0]?.flavor === last && recordsOf(snapshot, example)[0]?.flavor === last;
    },
    30000,
  );
  const after = await state();
  console.log(`burst of ${switches} switches`);
  for (const [name, tabId] of [["github.com", github], ["example.com", example]]) {
    const records = recordsOf(after, tabId);
    const inserted = insertsOf(after, tabId) - insertsOf(before, tabId);
    console.log(`  ${name}: ${records.length} record(s), ${inserted} insertCSS call(s)`);
    expect(`${name} carries one record`, records.length, 1);
    // One insert per push is what a correct removal-then-insert costs (the daemon coalesces
    // events, so it is usually fewer); a removal that missed the sheet it had inserted, or a
    // push that inserted twice, shows up here.
    expectTrue(`${name} inserted at most once per switch`, inserted <= switches, `${inserted} <= ${switches}`);
    expect(`${name} record names the last flavour`, records[0].flavor, last);
    const painted = await evaluate(tabId, canvas);
    expectTrue(`${name} is painted in the last flavour`, Object.values(flavors[last]).map(rgb).includes(painted), painted);
  }
}

// --- one removal returns the page to its own paint ---------------------------
{
  await exclusion("set-exclusion", "github.com");
  await waitUntil("the github sheet to be removed", async () => recordsOf(await state(), github).length === 0);
  expect("github.com returns to its own paint", await evaluate(github, canvas), native.github);
  await exclusion("remove-exclusion", "github.com");
  await waitUntil("the github sheet to come back", async () => recordsOf(await state(), github).length === 1);
}

// --- a background context that lost its memory -------------------------------
// A suspension takes the record map with it and leaves the sheet in the page; the hook does
// exactly that, and the host re-pushes when the port comes back.
{
  // Nothing may be in flight here either: the re-push after the restart has to carry the same
  // flavour the tabs hold, which is the case being tested. `drained` alone would let a pass
  // that belongs to the previous push still be running when the hook fires, and a pass that
  // wakes up after a suspension is a different case (the extension's, not this gate's).
  await waitUntil("the state before the restart to be settled", idle, 60000);
  const before = await state();
  const identity = recordsOf(before, github)[0].identity;
  // The marker in the page and the record agree before anything is dropped: that is what makes
  // the recovery below a read instead of a guess.
  await waitUntil("the page to carry the recorded sheet", async () => (await evaluate(github, marker)) === identity, 30000);
  const restart = await send({ type: "debug-restart" });
  expect("the restart clears the record map", restart.records, 0);
  const cold = await state();
  expect("and the extension knows it has to re-derive", cold.recovering, true);
  expect("no record survives the restart", cold.injected.length, 0);

  await waitUntil(
    "the host to repaint after the restart",
    async () => recordsOf(await state(), github).length === 1 && recordsOf(await state(), example).length === 1,
  );
  const warm = await state();
  const adopted = recordsOf(warm, github)[0];
  expect("the adopted record carries the identity the page reported", adopted.identity, identity);
  // The counter belongs to the background context, so after the restart it only counts what
  // this context inserted: nothing, because the marker said the sheet was already there.
  if (insertsOf(warm, github) !== 0) {
    console.log(`  -- inserts after the restart for tab ${github}: ${JSON.stringify(warm.insertLog.filter((entry) => entry.tabId === github))}`);
    console.log(`  -- record: ${JSON.stringify(adopted)}`);
    console.log(`  -- recovering ${warm.recovering}, pending ${warm.pending}, port ${warm.port}, pushed revision ${warm.revision}, daemon flavour ${(await daemonState()).state.theme.flavor}`);
  }
  expect("the page reported it, so nothing was inserted", insertsOf(warm, github), 0);
  expectTrue("the record came from the page, not from an insert", adopted.adopted === true, `adopted=${adopted.adopted}`);
  expect("the marker in the page is that identity", await evaluate(github, marker), identity);

  // A later switch has to remove a sheet this context never inserted: the session journal it
  // wrote before that insert is where those exact bytes come from (Phase 22 removed the
  // `css-for` request that used to ask the host to rebuild them).
  const next = NAMES[(NAMES.indexOf(identity.split("/")[0]) + 1) % NAMES.length];
  await send({ type: "set-theme", flavor: next });
  await send({ type: "push-css", flavor: next });
  await waitUntil("the switch after the restart to land", async () => recordsOf(await state(), github)[0]?.flavor === next);
  expect("one record after the switch", recordsOf(await state(), github).length, 1);
  await exclusion("set-exclusion", "github.com");
  await waitUntil("the switched sheet to be removed", async () => recordsOf(await state(), github).length === 0);
  expect("and no earlier sheet is left behind", await evaluate(github, canvas), native.github);
  await exclusion("remove-exclusion", "github.com");
  await waitUntil("the sheet to come back", async () => recordsOf(await state(), github).length === 1);
}

// --- the policy travels with the payload and is enforced here too ------------
// The host filters an experimental adapter out, so a payload like this one should never
// arrive; the extension refuses it anyway, and it is the tab that proves the refusal.
{
  // A synthetic payload replaces the real one, so nothing may be in flight when it lands: a
  // pass that was already running would answer for the payload it started with.
  await waitUntil("the extension to be idle before the policy probes", idle, 60000);
  const css = `body { background-color: rgb(1, 2, 3) !important }`;
  const denied = await send({
    type: "debug-push",
    flavor: "mocha",
    policy: { genericFallback: "opt-in", experimentalAdapters: "deny" },
    adapters: [{ slug: "example.com", domains: ["example.com"], status: "experimental", css }],
    covered: [],
  });
  expect("an experimental adapter a denying policy sent is refused", denied.tabs.find((tab) => tab.url === "https://example.com/")?.applied ?? denied.tabs.find((tab) => tab.url === "https://example.com/")?.reason, "the policy keeps example.com out");
  expect("the page is not painted by it", await evaluate(example, canvas), native.example);

  const covered = await send({
    type: "debug-push",
    flavor: "mocha",
    policy: { genericFallback: "opt-in", experimentalAdapters: "allow" },
    adapters: [],
    covered: ["example.com"],
    generic: { domains: ["example.com"], css },
  });
  const coveredReport = covered.tabs.find((tab) => tab.url === "https://example.com/");
  expect("the generic fallback is refused on a covered domain", coveredReport.applied ?? coveredReport.reason, "a dedicated adapter covers example.com, so the generic fallback is refused");
  expect("and the covered page keeps its own paint", await evaluate(example, canvas), native.example);

  const off = await send({
    type: "debug-push",
    flavor: "mocha",
    policy: { genericFallback: "off", experimentalAdapters: "allow" },
    adapters: [],
    covered: [],
    generic: { domains: ["example.com"], css },
  });
  const offReport = off.tabs.find((tab) => tab.url === "https://example.com/");
  expect("genericFallback=off is enforced here", offReport.applied ?? offReport.reason, "the policy keeps the generic fallback out");

  // Back to the daemon's own state, so the next section starts from a painted browser.
  const restored = (await daemonState()).state.theme.flavor;
  await send({ type: "push-css", flavor: restored });
  await waitUntil("the daemon's payload to be restored", async () => recordsOf(await state(), example)[0]?.flavor === restored);
}

// --- a failure is visible ------------------------------------------------------
{
  // The flavour the daemon holds is the one the status page will report: it is what the host
  // pushed into the extension's own state.
  const flavor = (await daemonState()).state.theme.flavor;
  expect("no error is outstanding", (await state()).badge, "");
  // about:blank is a tab this extension can never inject into, so the refusal is a real
  // failure rather than a message the terminal side sent and forgot.
  const blank = { id: await openTab("about:blank") };
  expectTrue("there is a tab the extension cannot touch", Boolean(blank.id), `tab ${blank.id}`);
  const refusal = await send({ type: "debug-eval", tabId: blank.id, file: ".probe-absent.js" });
  expect("the failure is refused with a reason", refusal.type, "error");
  const failed = await state();
  expect("the badge says so", failed.badge, "!");
  expectTrue("and the reason is kept for the status page", String(failed.error?.reason ?? "").includes("host permission"), failed.error?.reason);

  // The page is the surface a user can open. Firefox refuses to inject into an extension's own
  // page ("MozExtensionOrigin" is not a host permission it can hold), so the page reports what
  // it rendered in its own title, which the tabs API exposes.
  const page = await send({ type: "debug-open-tab", url: failed.statusUrl });
  await waitUntil(
    "the status page to render",
    async () => (await state()).tabs.find((tab) => tab.id === page.tabId)?.title?.includes(flavor) === true,
    30000,
  );
  const opened = (await state()).tabs.find((tab) => tab.id === page.tabId);
  expect("the status page opens at the extension's own URL", opened.url, failed.statusUrl);
  expect("it rendered the report it asked the background for", opened.title, `Catppuccin Stylus — ${flavor} — needs attention`);
  await send({ type: "debug-eval", tabId: page.tabId, file: (await probeFor("document.body.innerText")).file }).then((rendered) => {
    if (rendered.type !== "debug") console.log(`  -- the browser refuses to inject into an extension page (${rendered.reason}); its title is the readable surface`);
  });

  // A push that reaches the tabs is what clears the badge: the error was about an older state.
  // Re-selecting the daemon's own flavour is one more revision, hence one more push.
  await send({ type: "set-theme", flavor });
  await waitUntil("the badge to be cleared", async () => (await state()).badge === "");
  expect("the next push clears both the badge and the reason", (await state()).error, null);
  await waitUntil(
    "the status page to drop the failure",
    async () => (await state()).tabs.find((tab) => tab.id === page.tabId)?.title === `Catppuccin Stylus — ${flavor}`,
    30000,
  );
  expect("the page follows the report without a reload", (await state()).tabs.find((tab) => tab.id === page.tabId).title, `Catppuccin Stylus — ${flavor}`);
}

console.log(`\nrapid-switch gate OK — ${checked} assertion(s)`);
await sleep(1);
process.exit(0);
