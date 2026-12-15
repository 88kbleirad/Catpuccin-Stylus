#!/usr/bin/env node
// The Phase 14 architecture gate: runs the reference daemon (native/exp/go) in a
// temporary sandbox and asserts the contract docs/native/*.md describes — path
// resolution, protocol versioning, request validation, one persisted revision per
// accepted mutation, fan-out to several subscribers (the several-Firefox-profiles
// case), coalescing under rapid switches, atomic persistence under concurrent
// writers, restart recovery, and the idle exit behind systemd socket activation.
//
//   node native/exp/verify-architecture.mjs
//
// Needs Go (builds the prototype into a temporary directory) and nothing else; the
// sandbox lives in $TMPDIR and no XDG path of the operator is touched.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildDaemon,
  checked,
  expect,
  expectReject,
  expectTrue,
  note,
  openClient,
  readState,
  sandbox,
  sleep,
  spawnDaemon,
  stop,
  waitFor,
  waitForSocket,
  mode,
} from "./lib/harness.mjs";

const section = (title) => console.log(`\n${title}`);
const binary = buildDaemon();
console.log(`built ${binary} (${(statSync(binary).size / 1024).toFixed(0)} KiB)`);

// --- 1. XDG paths, modes, protocol handshake ---------------------------------
section("1. paths, permissions, handshake");
const box = sandbox();
const daemon = spawnDaemon(binary, box);
await waitForSocket(box.socket);
const control = openClient(box.socket);

const status = (await control.request("status")).result;
expect("socket is where the XDG spec puts it", box.socket.endsWith("catpuccin-stylus/control.sock"), true);
expect("runtime directory mode", mode(box.dir).toString(8), "700");
expect("socket mode", mode(box.socket).toString(8), "600");
expect("protocol version", status.protocol, 1);
expect("daemon reports its own version", status.version, "0.1.0-phase14");
expect("starts unactivated when it binds the socket itself", status.socketActivated, false);
expect("initial revision", status.revision, 0);
expect("flavours come from the generated palette", status.flavors.join(","), "frappe,latte,macchiato,mocha");
expect("client cap is reported", status.maxClients, 16);

const initial = (await control.request("get-state")).result;
expect("default flavour is mocha", initial.state.theme.flavor, "mocha");
expect("default accent is mauve", initial.state.theme.accent, "mauve");
expect("squareUI defaults on", initial.state.ui.squareUI, true);
expect("typography defaults on", initial.state.ui.typography, true);
expect("no exclusion by default", initial.state.exclusions.length, 0);
expectReject("state carries a generation", initial.state.generation, /^[0-9a-f]{16}$/);

// --- 2. request validation ----------------------------------------------------
section("2. request validation");
const v2 = await control.request("status", {}, { v: 2 });
expect("a newer protocol version is refused", v2.ok, false);
expect("…with a machine-readable code", v2.error.code, "unsupported-version");
const probe = openClient(box.socket);
const askRaw = async (line) => {
  const waiting = probe.waitLine((parsed) => !parsed.event);
  probe.raw(line);
  return waiting;
};

const noVersion = await askRaw(JSON.stringify({ id: "x", method: "status" }));
expect("a missing version is refused", noVersion.error.code, "unsupported-version");
const broken = await askRaw("{not json");
expect("non-JSON is refused", broken.error.code, "bad-request");
const badID = await askRaw(JSON.stringify({ v: 1, id: "a b/c", method: "status" }));
expect("an id outside the charset is refused", badID.error.code, "bad-request");
expect("a request without a usable id gets no id back", badID.id, "");

const unknown = await control.request("shell-out");
expect("an unknown method is refused", unknown.error.code, "unknown-method");
const noFlavor = await control.request("set-theme", {});
expect("set-theme with no field is refused", noFlavor.error.code, "invalid-params");
const badFlavor = await control.request("set-theme", { flavor: "nord" });
expect("an unknown flavour is refused", badFlavor.error.code, "unknown-flavor");
const badAccent = await control.request("set-theme", { accent: "chartreuse" });
expect("an unknown accent is refused", badAccent.error.code, "unknown-accent");
const badType = await control.request("set-theme", { flavor: 7 });
expect("a wrongly typed field is refused", badType.error.code, "invalid-params");
expect("no refusal changed the revision", (await control.request("status")).result.revision, 0);

for (const domain of ["Example.com", "example", "", "https://example.com/x", "-bad.com", "a..b", "255.255.255.255", `${"a".repeat(64)}.com`]) {
  const reply = await control.request("exclude-domain", { domain });
  expect(`domain ${JSON.stringify(domain)} is refused`, reply.error?.code, "not-a-domain");
}
expect("a refused domain changed nothing", (await control.request("get-state")).result.state.exclusions.length, 0);

const bigButLegal = await askRaw(JSON.stringify({ v: 1, id: "big", method: "status", params: { pad: "x".repeat(60000) } }));
expect("a 60 KiB request is served", bigButLegal.ok, true);
const oversized = openClient(box.socket);
const oversizeWaiting = oversized.waitLine((parsed) => !parsed.event);
oversized.raw(JSON.stringify({ v: 1, id: "huge", method: "status", params: { pad: "x".repeat(70000) } }));
const firstLine = await oversizeWaiting;
expect("a 70 KiB request is refused", firstLine.error.code, "bad-request");
oversized.close();
probe.close();

// --- 3. mutation, persistence, revision --------------------------------------
section("3. mutation, persistence, revision");
const latte = await control.request("set-theme", { flavor: "latte" });
expect("set-theme is acknowledged with a new revision", latte.result.revision, 1);
expect("the acknowledgement carries the new state", latte.result.state.theme.flavor, "latte");
await waitFor("the state file to exist", async () => existsSync(box.stateFile));
expect("state file mode", mode(box.stateFile).toString(8), "600");
const onDisk = readState(box);
expect("the write landed on disk before the ack", onDisk.theme.flavor, "latte");
expect("disk revision matches the ack", onDisk.revision, 1);
expect("the daemon records who changed it", onDisk.updatedBy, "test");
expectReject("the write is timestamped", onDisk.updatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

const second = await control.request("set-theme", { squareUI: false, typography: false });
expect("switches move in the same revision", second.result.revision, 2);
expect("squareUI persisted", readState(box).ui.squareUI, false);
expect("typography persisted", readState(box).ui.typography, false);
const repeat = await control.request("set-theme", { flavor: "latte" });
expect("a no-change patch still advances the revision", repeat.result.revision, 3);
expect("get-state agrees with the file", (await control.request("get-state")).result.revision, readState(box).revision);

// --- 4. fan-out to several subscribers ---------------------------------------
section("4. several subscribers, one revision");
const hostA = openClient(box.socket);
const hostB = openClient(box.socket);
const subA = await hostA.request("subscribe", { role: "host", profile: "profile-a" });
const subB = await hostB.request("subscribe", { role: "host", profile: "profile-b" });
expect("a subscriber gets the state it must apply", subA.result.state.theme.flavor, "latte");
expect("…and is told it had to resync", subA.result.resynced, true);
expect("the connection is labelled host", subA.result.role, "host");
const nowSubscribed = (await control.request("status")).result;
expect("status counts the subscribers", nowSubscribed.subscribers, 2);

const pushed = await control.request("set-theme", { flavor: "frappe" });
await waitFor("both subscribers to see the revision", async () =>
  (hostA.events.at(-1)?.revision ?? 0) >= pushed.result.revision && (hostB.events.at(-1)?.revision ?? 0) >= pushed.result.revision);
expect("subscriber A is at the new revision", hostA.events.at(-1).revision, pushed.result.revision);
expect("subscriber B is at the same revision", hostB.events.at(-1).revision, pushed.result.revision);
expect("the event carries the whole state", hostA.events.at(-1).state.theme.flavor, "frappe");
expect("the event names the source", hostA.events.at(-1).source, "test");
expect("the generation does not change on a mutation", hostA.events.at(-1).generation, subA.result.generation);

const resyncSame = await control.request("subscribe", { since: pushed.result.revision });
expect("since=current needs no resync", resyncSame.result.resynced, false);
const resyncStale = await control.request("subscribe", { since: 0 });
expect("since=stale asks for a resync", resyncStale.result.resynced, true);

// Rapid consecutive switches: the daemon must never hand a subscriber an older
// revision after a newer one, and may coalesce intermediate ones away.
const before = hostA.events.length;
for (let i = 0; i < 20; i += 1) await control.request("set-theme", { flavor: i % 2 ? "macchiato" : "mocha" });
const finalRevision = (await control.request("status")).result.revision;
await waitFor("the last event to catch up", async () => (hostA.events.at(-1)?.revision ?? 0) >= finalRevision);
const burst = hostA.events.slice(before);
expectTrue(
  "20 rapid switches reach the subscriber",
  burst.length >= 1 && burst.length <= 20,
  `${burst.length} of 20 write(s) arrived, intermediates coalesced`,
);
expect("no event arrives out of order", burst.every((event, index) => index === 0 || event.revision > burst[index - 1].revision), true);
expect("the last event is the newest revision", burst.at(-1).revision, finalRevision);
expect("B ends on the same revision", hostB.events.at(-1).revision, finalRevision);

// --- 5. exclusions ------------------------------------------------------------
section("5. exclusions");
const excluded = await control.request("exclude-domain", { domain: "b.example" });
expect("exclude-domain is acknowledged", excluded.result.exclusions.join(","), "b.example");
await control.request("exclude-domain", { domain: "a.example" });
const again = await control.request("exclude-domain", { domain: "b.example" });
expect("a repeat keeps one entry", again.result.exclusions.join(","), "a.example,b.example");
expect("…and advances the revision", again.result.revision, excluded.result.revision + 2);
await waitFor("the subscriber to see the exclusion", async () => (hostA.events.at(-1)?.revision ?? 0) >= again.result.revision);
expect("the exclusion is broadcast with the state", hostA.events.at(-1).state.exclusions.join(","), "a.example,b.example");
const included = await control.request("include-domain", { domain: "a.example" });
expect("include-domain removes one", included.result.exclusions.join(","), "b.example");
expect("the state file follows", readState(box).exclusions.join(","), "b.example");

// --- 6. atomic persistence under concurrent writers ---------------------------
section("6. atomic persistence under concurrent writers");
const writerA = openClient(box.socket);
const writerB = openClient(box.socket);
let reading = true;
let reads = 0;
let damaged = 0;
let highest = 0;
const reader = (async () => {
  while (reading) {
    try {
      const snapshot = JSON.parse(readFileSync(box.stateFile, "utf8"));
      reads += 1;
      if (snapshot.revision < highest) damaged += 1;
      highest = Math.max(highest, snapshot.revision);
    } catch {
      damaged += 1;
    }
    await sleep(1);
  }
})();
const baseRevision = (await writerA.request("status")).result.revision;
const jobs = [];
for (let i = 0; i < 50; i += 1) jobs.push(writerA.request("set-theme", { flavor: i % 2 ? "latte" : "mocha" }));
for (let i = 0; i < 50; i += 1) jobs.push(writerB.request("set-theme", { accent: i % 2 ? "blue" : "mauve" }));
const replies = await Promise.all(jobs);
reading = false;
await reader;
const revisions = replies.map((reply) => reply.result.revision);
expect("100 concurrent mutations all succeeded", revisions.length, 100);
expect("each got its own revision (no lost update)", new Set(revisions).size, 100);
expect("the daemon is at base+100", (await writerA.request("status")).result.revision, baseRevision + 100);
expect("the file is at that revision too", readState(box).revision, baseRevision + 100);
expect(`the reader never saw a damaged or stale file (${reads} reads)`, damaged, 0);
expect("no temporary file is left behind", readdirSync(join(box.state, "catpuccin-stylus")).filter((name) => name.endsWith(".tmp")).length, 0);
writerA.close();
writerB.close();
hostA.close();
hostB.close();

// --- 7. restart, stale socket, a second daemon, a damaged file ---------------
section("7. restart and recovery");
const generation = (await control.request("status")).result.generation;
const revisionBeforeRestart = (await control.request("status")).result.revision;
control.close();
await stop(daemon.child);
const restarted = spawnDaemon(binary, box);
await waitForSocket(box.socket);
const afterRestart = openClient(box.socket);
const restartedStatus = (await afterRestart.request("status")).result;
expect("the revision survives a restart", restartedStatus.revision, revisionBeforeRestart);
expect("the generation survives a clean restart", restartedStatus.generation, generation);
expect("the selection survives a restart", readState(box).exclusions.join(","), "b.example");

const rival = spawnDaemon(binary, box);
const rivalExit = await Promise.race([
  new Promise((resolve) => rival.child.once("exit", (code) => resolve(code))),
  sleep(3000).then(() => "still running"),
]);
expectTrue("a second daemon refuses to steal the socket", rivalExit !== 0 && rivalExit !== "still running", `exit ${rivalExit}`);
expectReject("…and says why", rival.logs(), /another daemon already listens/);
await stop(rival.child, "SIGKILL");

await stop(restarted.child, "SIGKILL"); // leaves the socket file behind on purpose
const revived = spawnDaemon(binary, box);
await waitForSocket(box.socket);
const revivedClient = openClient(box.socket);
expect("a stale socket file does not block a new daemon", (await revivedClient.request("status")).result.revision, revisionBeforeRestart);
revivedClient.close();
await stop(revived.child);

section("8. a damaged state file");
const damagedBox = sandbox();
const initialDaemon = spawnDaemon(binary, damagedBox);
await waitForSocket(damagedBox.socket);
const damagedClient = openClient(damagedBox.socket);
await damagedClient.request("set-theme", { flavor: "macchiato" });
const oldGeneration = (await damagedClient.request("status")).result.generation;
damagedClient.close();
await stop(initialDaemon.child);
writeFileSync(damagedBox.stateFile, "{ this is not json\n");
const recovered = spawnDaemon(binary, damagedBox);
await waitForSocket(damagedBox.socket);
const recoveredClient = openClient(damagedBox.socket);
const recoveredStatus = (await recoveredClient.request("status")).result;
expect("the daemon starts from defaults", recoveredStatus.revision, 0);
expect("…with a new generation", recoveredStatus.generation === oldGeneration, false);
expect("…and it says so on stderr", /not valid JSON/.test(recovered.logs()), true);
const kept = readdirSync(join(damagedBox.state, "catpuccin-stylus")).filter((name) => name.includes(".corrupt-"));
expect("the damaged file is kept aside", kept.length, 1);
recoveredClient.close();
await stop(recovered.child);

section("9. idle exit");
const idleBox = sandbox();
const idle = spawnDaemon(binary, idleBox, { args: ["--exit-idle-ms", "300"] });
await waitForSocket(idleBox.socket);
const idleClient = openClient(idleBox.socket);
expect("the daemon answers before going idle", (await idleClient.request("status")).result.protocol, 1);
idleClient.close();
const idleExit = await Promise.race([
  new Promise((resolve) => idle.child.once("exit", (code) => resolve(code))),
  sleep(4000).then(() => "still running"),
]);
expect("a daemon with no client exits", idleExit, 0);
expectReject("…and says so on stderr", idle.logs(), /no client for .* exiting/);
note("the socket directory is left in place for the next activation");

console.log(`\nverify-architecture OK — ${checked()} assertion(s), ${damaged} damaged snapshot(s)`);
