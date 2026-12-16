#!/usr/bin/env node
// The Phase 15 product gate: the versioned protocol, the persistent state and the
// terminal client, exercised against the production binary rather than the prototype.
//
//   node tools/native/verify-protocol.mjs
//
// It needs Go (it builds native/go into a temporary directory) and nothing else: every
// sandbox lives in $TMPDIR, no XDG path of the operator is touched, and the harness
// kills anything it started however the gate exits.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import {
  FLAVORS,
  buildBinary,
  checked,
  expect,
  expectMatch,
  expectTrue,
  mode,
  note,
  openClient,
  readState,
  runCli,
  sandbox,
  section,
  sleep,
  spawnDaemon,
  stop,
  waitFor,
  waitForDaemon,
} from "./lib/harness.mjs";

const binary = buildBinary();
console.log(`built ${binary} (${(statSync(binary).size / 1024 / 1024).toFixed(1)} MiB static binary)`);

// --- 1. the terminal client, with no daemon ----------------------------------
section("1. the terminal client, offline");
{
  const box = sandbox();
  const paths = runCli(binary, box, ["paths"]);
  expect("paths exits 0 without a daemon", paths.code, 0);
  expectMatch("paths names the control socket", paths.stdout, /socket\s+\S+control\.sock/);
  expectMatch("paths shows the state file", paths.stdout, /state\s+\S+state\.json/);

  const version = runCli(binary, box, ["version"]);
  expectMatch("the version reports the protocol", version.stdout, /\(protocol 1\)/);

  const flavors = runCli(binary, box, ["flavors", "--flavors", FLAVORS]);
  expect("flavors works offline", flavors.code, 0);
  expectMatch("flavors lists the four in the project's order", flavors.stdout, /latte[\s\S]*frappe[\s\S]*macchiato[\s\S]*mocha/);
  expectTrue("flavors names its source", flavors.stdout.includes("src/lib/palette.less"));

  const help = runCli(binary, box, ["help"]);
  expectMatch("help names the socket unit", help.stdout, /systemctl --user enable --now catpuccin-stylus\.socket/);
  expect("an unknown command is a usage error", runCli(binary, box, ["nonsense"]).code, 2);

  const noDaemon = runCli(binary, box, ["status"]);
  expect("a missing daemon is an error, not a crash", noDaemon.code, 1);
  expectMatch("…and it says how to start one", noDaemon.stderr, /start the daemon/);

  // The four-status doctor of Phase 19: PASS/WARN/FAIL/NOT VERIFIED, and a check whose
  // verdict the process cannot observe is never reported as verified.
  const doctor = runCli(binary, box, ["doctor", "--flavors", FLAVORS]);
  expectTrue("doctor runs with no daemon and no stylesheets", doctor.code === 0 || doctor.code === 1, "warnings are allowed");
  expectMatch("doctor reports the vocabulary it will be validated against", doctor.stdout, /PASS\s+vocabulary/);
  expectMatch("doctor warns that nothing is installed yet", doctor.stdout, /WARN\s+install record/);
  expectMatch("doctor says the browser side is not registered yet", doctor.stdout, /WARN\s+host manifest/);
  expectMatch("doctor does not claim the extension is connected", doctor.stdout, /NOT VERIFIED\s+extension/);
}

// --- 2. the daemon: paths, modes, handshake ----------------------------------
section("2. daemon: paths, permissions, handshake");
const box = sandbox();
const daemon = spawnDaemon(binary, box);
await waitForDaemon(box.socket);
const control = openClient(box.socket);

const status = (await control.request("status")).result;
expect("the socket is where the XDG layout puts it", box.socket.endsWith("catpuccin-stylus/control.sock"), true);
expect("runtime directory mode", mode(box.socketDir).toString(8), "700");
expect("socket mode", mode(box.socket).toString(8), "600");
expect("status reports the socket it serves", status.socket, box.socket);
expect("status reports the state file", status.stateFile, box.stateFile);
expect("status reports the protocol", status.protocol, 1);
expect("status reports the daemon's own version", status.version, "0.2.0");
expect("status reports the flavours in order", status.flavors.join(","), "latte,frappe,macchiato,mocha");
expect("status reports 15 accents", status.accents.length, 15);
expect("a self-bound daemon is not activated", status.socketActivated, false);
expect("status reports the connection cap", status.maxClients, 16);
expect("status says no policy file was read", status.configLoaded, false);

const initial = (await control.request("get-state")).result;
expect("default flavour", initial.state.theme.flavor, "mocha");
expect("default accent", initial.state.theme.accent, "mauve");
expect("squareUI defaults on", initial.state.ui.squareUI, true);
expect("typography defaults on", initial.state.ui.typography, true);
expect("no exclusion by default", initial.state.exclusions.length, 0);
expect("the policy travels with the state", initial.policy.genericFallback, "opt-in");
expect("…including the experimental policy (denied unless a policy allows it)", initial.policy.experimentalAdapters, "deny");
expectMatch("the state carries a generation", initial.state.generation, /^[0-9a-f]{16}$/);

// --- 3. validation: nothing invalid may change anything ----------------------
section("3. validation");
{
  const v2 = await control.request("status", {}, { v: 2 });
  expect("a newer protocol version is refused", v2.error.code, "unsupported-version");
  const probe = openClient(box.socket);
  const askRaw = async (line) => {
    const waiting = probe.waitLine((parsed) => !parsed.event);
    probe.raw(line);
    return waiting;
  };
  expect("a missing version is refused", (await askRaw(JSON.stringify({ id: "x", method: "status" }))).error.code, "unsupported-version");
  expect("non-JSON is refused", (await askRaw("{not json")).error.code, "bad-request");
  expect("a non-object is refused", (await askRaw("[1,2]")).error.code, "bad-request");
  const badID = await askRaw(JSON.stringify({ v: 1, id: "a b", method: "status" }));
  expect("an id outside the grammar is refused", badID.error.code, "bad-request");
  expect("a refused request gets no id back", badID.id, "");
  const legal = await askRaw(JSON.stringify({ v: 1, id: "big", method: "status", params: { pad: "x".repeat(60000) } }));
  expect("a 60 KiB request is served", legal.ok, true);
  const oversized = openClient(box.socket);
  const waiting = oversized.waitLine((parsed) => !parsed.event);
  oversized.raw(JSON.stringify({ v: 1, id: "huge", method: "status", params: { pad: "x".repeat(70000) } }));
  expect("a 70 KiB request is refused", (await waiting).error.code, "bad-request");
  expect("…and the oversized connection is closed", await new Promise((resolve) => oversized.socket.once("close", () => resolve(true))), true);
  oversized.close();
  probe.close();

  expect("an unknown method is refused", (await control.request("shell-out")).error.code, "unknown-method");
  expect("set-theme with no field is refused", (await control.request("set-theme", {})).error.code, "invalid-params");
  expect("an unknown flavour is refused", (await control.request("set-theme", { flavor: "nord" })).error.code, "unknown-flavor");
  expect("a wrongly typed flavour is refused", (await control.request("set-theme", { flavor: 7 })).error.code, "invalid-params");
  expect("an unknown accent is refused", (await control.request("set-theme", { accent: "chartreuse" })).error.code, "unknown-accent");
  for (const domain of ["Example.com", "example", "", "https://example.com/x", "-bad.com", "a..b", "255.255.255.255", `${"a".repeat(64)}.com`]) {
    expect(`domain ${JSON.stringify(domain)} is refused`, (await control.request("exclude-domain", { domain })).error.code, "not-a-domain");
  }
  expect("no refusal moved the revision", (await control.request("status")).result.revision, 0);
  expect("no refusal created the state file", existsSync(box.stateFile), false);
}

// --- 4. mutations, persistence, the state file's shape ----------------------
section("4. mutation and persistence");
{
  const latte = await control.request("set-theme", { flavor: "latte" });
  expect("set-theme is acknowledged with a new revision", latte.result.revision, 1);
  expect("the acknowledgement carries the new state", latte.result.state.theme.flavor, "latte");
  await waitFor("the state file", async () => existsSync(box.stateFile));
  expect("state file mode", mode(box.stateFile).toString(8), "600");
  const onDisk = readState(box);
  expect("the write landed before the acknowledgement", onDisk.theme.flavor, "latte");
  expect("the revision matches the acknowledgement", onDisk.revision, 1);
  expect("the machine-readable source is recorded", onDisk.updatedBy, "cli");
  expectMatch("the change is timestamped", onDisk.updatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  expect("the persisted document carries no policy", onDisk.policy, undefined);

  const switches = await control.request("set-theme", { squareUI: false, typography: false });
  expect("both switches move in one revision", switches.result.revision, 2);
  expect("squareUI persisted", readState(box).ui.squareUI, false);
  expect("typography persisted", readState(box).ui.typography, false);
  expect("a no-change patch still advances the revision", (await control.request("set-theme", { flavor: "latte" })).result.revision, 3);
  expect("get-state agrees with the file", (await control.request("get-state")).result.revision, readState(box).revision);

  const accent = await control.request("set-theme", { accent: "blue" });
  expect("an accent can move on its own", accent.result.state.theme.accent, "blue");
  expect("…keeping the flavour", accent.result.state.theme.flavor, "latte");
}

// --- 5. subscribers ----------------------------------------------------------
section("5. subscribers: one revision, several connections");
const hostA = openClient(box.socket);
const hostB = openClient(box.socket);
{
  const first = await hostA.request("subscribe", { role: "host", profile: "profile-a" });
  expect("a subscriber gets the state it must apply", first.result.state.theme.flavor, "latte");
  expect("…and is told it had to resync", first.result.resynced, true);
  expect("…with the role it asked for", first.result.role, "host");
  const again = await hostA.request("subscribe", { role: "host", since: first.result.revision });
  expect("a subscriber at that revision needs no resync", again.result.resynced, false);
  const other = await hostB.request("subscribe", { role: "host", profile: "profile-b" });
  expect("a second profile sees the same revision", other.result.revision, first.result.revision);
  expect("status counts the subscribers", (await control.request("status")).result.subscribers, 2);

  const pushed = await control.request("set-theme", { flavor: "frappe" });
  await waitFor("both subscribers to catch up", async () =>
    (hostA.lastEvent()?.revision ?? 0) >= pushed.result.revision && (hostB.lastEvent()?.revision ?? 0) >= pushed.result.revision);
  expect("subscriber A is at the new revision", hostA.lastEvent().revision, pushed.result.revision);
  expect("subscriber B is at the same revision", hostB.lastEvent().revision, pushed.result.revision);
  expect("the event carries the whole state", hostA.lastEvent().state.theme.flavor, "frappe");
  expect("the event names the source", hostA.lastEvent().source, "cli");
  expect("the event carries the policy too", hostA.lastEvent().policy.experimentalAdapters, "deny");

  const before = hostA.events.length;
  for (let index = 0; index < 20; index += 1) await control.request("set-theme", { flavor: index % 2 ? "macchiato" : "mocha" });
  const final = (await control.request("status")).result.revision;
  await waitFor("the last event", async () => (hostA.lastEvent()?.revision ?? 0) >= final);
  const burst = hostA.events.slice(before);
  expectTrue("20 rapid switches reach the subscriber", burst.length >= 1 && burst.length <= 20, `${burst.length} of 20 write(s) arrived, intermediates coalesced`);
  expect("no event arrives out of order", burst.every((event, index) => index === 0 || event.revision > burst[index - 1].revision), true);
  expect("the last event is the newest revision", burst.at(-1).revision, final);
}

// --- 6. concurrent writers ---------------------------------------------------
section("6. concurrent writers and readers");
{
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
  const base = (await writerA.request("status")).result.revision;
  const jobs = [];
  for (let index = 0; index < 50; index += 1) jobs.push(writerA.request("set-theme", { flavor: index % 2 ? "latte" : "mocha" }));
  for (let index = 0; index < 50; index += 1) jobs.push(writerB.request("set-theme", { accent: index % 2 ? "blue" : "mauve" }));
  const replies = await Promise.all(jobs);
  reading = false;
  await reader;
  const revisions = replies.map((reply) => reply.result.revision);
  expect("100 concurrent mutations all succeeded", revisions.length, 100);
  expect("each got its own revision", new Set(revisions).size, 100);
  expect("the daemon is at base+100", (await writerA.request("status")).result.revision, base + 100);
  expect("the file is at that revision", readState(box).revision, base + 100);
  expect(`the reader never saw a damaged or stale file (${reads} reads)`, damaged, 0);
  expect("no temporary file is left behind", readdirSync(box.stateDir).filter((name) => name.endsWith(".tmp")).length, 0);
  writerA.close();
  writerB.close();
}

// --- 7. exclusions ----------------------------------------------------------
section("7. exclusions");
{
  const excluded = await control.request("exclude-domain", { domain: "b.example" });
  expect("exclude-domain is acknowledged", excluded.result.exclusions.join(","), "b.example");
  await control.request("exclude-domain", { domain: "a.example" });
  const again = await control.request("exclude-domain", { domain: "b.example" });
  expect("a repeat keeps one entry", again.result.exclusions.join(","), "a.example,b.example");
  expect("the state file follows", readState(box).exclusions.join(","), "a.example,b.example");
  const included = await control.request("include-domain", { domain: "a.example" });
  expect("include-domain removes one", included.result.exclusions.join(","), "b.example");
}

hostA.close();
hostB.close();
control.close();
// Every later section binds the same socket path, so the daemon of this section has to
// go before another can take it over.
await stop(daemon.child);
expectTrue("SIGTERM stops the first daemon cleanly", daemon.child.exitCode === 0, `exit ${daemon.child.exitCode}, signal ${daemon.child.signalCode}`);
expect("…and its self-bound socket goes with it", existsSync(box.socket), false);

// --- 8. the policy file ------------------------------------------------------
section("8. policy: read, merged, reloaded, refused");
{
  const policyBox = sandbox();
  mkdirSync(join(policyBox.config, "catpuccin-stylus"), { recursive: true });
  writeFileSync(
    policyBox.configFile,
    `${JSON.stringify({ schema: 1, genericFallback: "off", experimentalAdapters: "deny", idleExitMs: 0, maxClients: 4, logLevel: "info" })}\n`,
  );
  const instance = spawnDaemon(binary, policyBox);
  await waitForDaemon(policyBox.socket);
  const connection = openClient(policyBox.socket);
  const view = (await connection.request("get-state")).result;
  expect("the policy is read from config.json", view.policy.genericFallback, "off");
  expect("the experimental policy is enforced as reported", view.policy.experimentalAdapters, "deny");
  expect("status says a policy file was read", (await connection.request("status")).result.configLoaded, true);
  expect("status reports the configured cap", (await connection.request("status")).result.maxClients, 4);

  await connection.request("subscribe", { role: "host" });
  writeFileSync(
    policyBox.configFile,
    `${JSON.stringify({ schema: 1, genericFallback: "opt-in", experimentalAdapters: "allow", idleExitMs: 0, maxClients: 4, logLevel: "debug" })}\n`,
  );
  instance.child.kill("SIGHUP");
  await waitFor("the reload to be broadcast", async () => connection.lastEvent()?.policy?.genericFallback === "opt-in");
  expect("SIGHUP reloads the policy without dropping a subscriber", connection.lastEvent().policy.genericFallback, "opt-in");
  expect("the selection is untouched by a reload", connection.lastEvent().state.theme.flavor, "mocha");
  connection.close();
  await stop(instance.child);

  writeFileSync(policyBox.configFile, `${JSON.stringify({ schema: 1, genericFallback: "maybe", experimentalAdapters: "allow", idleExitMs: 0, maxClients: 4, logLevel: "info" })}\n`);
  const refused = spawnDaemon(binary, policyBox);
  const exitCode = await Promise.race([
    new Promise((resolve) => refused.child.once("exit", (code) => resolve(code))),
    sleep(3000).then(() => "still running"),
  ]);
  expectTrue("an invalid policy refuses the start-up", exitCode !== 0 && exitCode !== "still running", `exit ${exitCode}`);
  expectMatch("…naming the field", refused.logs(), /genericFallback is "maybe"/);
  expect("…and no daemon is left", refused.child.exitCode === null || refused.child.exitCode !== 0, true);
}

// --- 9. restart, recovery, shutdown -----------------------------------------
section("9. restart, recovery, shutdown");
{
  const lifetime = spawnDaemon(binary, box);
  await waitForDaemon(box.socket);
  const connection = openClient(box.socket);
  const before = (await connection.request("status")).result;
  await connection.request("set-theme", { flavor: "macchiato" });
  const revision = (await connection.request("status")).result.revision;
  connection.close();
  await stop(lifetime.child);

  const revived = spawnDaemon(binary, box);
  await waitForDaemon(box.socket);
  const after = openClient(box.socket);
  const restarted = (await after.request("status")).result;
  expect("the revision survives a restart", restarted.revision, revision);
  expect("the generation survives a clean restart", restarted.generation, before.generation);
  expect("the selection survives a restart", readState(box).theme.flavor, "macchiato");
  expect("the exclusions survive too", readState(box).exclusions.join(","), "b.example");

  // A graceful stop removes the socket this process bound and closes its clients.
  const events = after.events.length;
  await stop(revived.child);
  expectTrue(
    "SIGTERM is a clean exit",
    revived.child.exitCode === 0,
    `exit ${revived.child.exitCode}, signal ${revived.child.signalCode}; last log: ${revived.logs().trim().split("\n").at(-1) ?? "none"}`,
  );
  expect("the self-bound socket node is removed", existsSync(box.socket), false);
  let noAnswer = false;
  try {
    await after.request("status", {}, { timeoutMs: 1500 });
  } catch {
    noAnswer = true;
  }
  expectTrue("a stopped daemon stops answering its clients", noAnswer, "the client's next request fails rather than hanging");
  note(`the stopped daemon had delivered ${after.events.length - events} event(s) to that client`);

  // A node a crash left behind must not block the next daemon: bind it from a helper
  // process and kill that process, which is exactly how a crash leaves it.
  const binder = spawn(process.execPath, ["-e", `require("net").createServer().listen(${JSON.stringify(box.socket)}, () => process.stdout.write("bound"));`], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  await waitFor("the helper to bind the node", async () => existsSync(box.socket));
  await waitFor("the helper to be listening", async () => new Promise((resolve) => {
    const probe = connect(box.socket);
    probe.once("connect", () => (probe.destroy(), resolve(true)));
    probe.once("error", () => resolve(false));
  }));
  const binderExited = new Promise((resolve) => binder.once("exit", resolve));
  binder.kill("SIGKILL");
  await binderExited;
  await waitFor("the stale node to stay behind", async () => existsSync(box.socket));
  const third = spawnDaemon(binary, box);
  await waitForDaemon(box.socket);
  const thirdClient = openClient(box.socket);
  expect("a stale node is replaced", (await thirdClient.request("status")).result.protocol, 1);
  thirdClient.close();
  await stop(third.child);

  // A damaged state file degrades to defaults under a new generation.
  writeFileSync(box.stateFile, "{ this is not json\n");
  const recovered = spawnDaemon(binary, box);
  await waitForDaemon(box.socket);
  const recoveredClient = openClient(box.socket);
  const recoveredStatus = (await recoveredClient.request("status")).result;
  expect("a damaged file starts from defaults", recoveredStatus.revision, 0);
  expect("…with a new generation", recoveredStatus.generation === before.generation, false);
  expectMatch("…and it says so", recovered.logs(), /not valid JSON/);
  expect("the damaged file is kept aside", readdirSync(box.stateDir).filter((name) => name.includes(".corrupt-")).length, 1);
  recoveredClient.close();
  await stop(recovered.child);
}

// --- 10. idle exit -----------------------------------------------------------
section("10. idle lifecycle");
{
  const idleBox = sandbox();
  const idle = spawnDaemon(binary, idleBox, { args: ["--exit-idle", "300ms"] });
  await waitForDaemon(idleBox.socket);
  const connection = openClient(idleBox.socket);
  const idleStatus = (await connection.request("status")).result;
  expect("the daemon answers while it is up", idleStatus.protocol, 1);
  expect("status reports the effective idle window", idleStatus.idleExitMs, 300);
  connection.close();
  const exitCode = await Promise.race([
    new Promise((resolve) => idle.child.once("exit", (code) => resolve(code))),
    sleep(4000).then(() => "still running"),
  ]);
  expect("a daemon with no client exits", exitCode, 0);
  expectMatch("…saying why", idle.logs(), /no client for the idle window/);
  expect("…and leaves nothing listening", existsSync(idleBox.socket), false);
  note("under the socket unit the node stays: tools/native/verify-systemd.mjs proves that half");
}

// --- 11. the terminal client against the daemon -----------------------------
section("11. the terminal client end to end");
{
  const cliBox = sandbox();
  const instance = spawnDaemon(binary, cliBox);
  await waitForDaemon(cliBox.socket);

  const set = runCli(binary, cliBox, ["set", "frappe", "--accent", "green", "--square=false"]);
  expect("set exits 0", set.code, 0);
  expectMatch("set reports the flavour", set.stdout, /flavour: frappe \(accent green\) squareUI=false typography=true/);
  const stored = readState(cliBox);
  expect("the daemon persisted the same selection", `${stored.theme.flavor}/${stored.theme.accent}/${stored.ui.squareUI}`, "frappe/green/false");
  expect("the CLI recorded itself as the source", stored.updatedBy, "cli");

  const reordered = runCli(binary, cliBox, ["set", "--accent", "pink", "frappe"]);
  expect("a flag may come before the flavour", reordered.code, 0);
  expectMatch("…and is applied", reordered.stdout, /accent pink/);

  const get = runCli(binary, cliBox, ["get", "--json"]);
  expect("get --json exits 0", get.code, 0);
  expect("…and is machine readable", JSON.parse(get.stdout).state.theme.flavor, "frappe");

  const excluded = runCli(binary, cliBox, ["exclude", "example.com"]);
  expect("exclude exits 0", excluded.code, 0);
  expectMatch("…and reports the list", excluded.stdout, /exclusions: example\.com/);
  const included = runCli(binary, cliBox, ["include", "example.com"]);
  expectMatch("include removes it", included.stdout, /exclusions: none/);

  const bad = runCli(binary, cliBox, ["set", "nord"]);
  expect("an unknown flavour is a usage error from the daemon", bad.code, 1);
  expectMatch("…with the daemon's reason", bad.stderr, /unknown-flavor: unknown flavor "nord"/);

  const status = runCli(binary, cliBox, ["status"]);
  expect("status exits 0", status.code, 0);
  expectMatch("status names the socket", status.stdout, /socket\s+\S+control\.sock/);
  expectMatch("status reports the revision", status.stdout, /revision\s+4/);

  const doctor = runCli(binary, cliBox, ["doctor", "--flavors", FLAVORS]);
  expectMatch("doctor sees the running daemon", doctor.stdout, /PASS\s+daemon/);
  expectMatch("doctor sees a private state file", doctor.stdout, /PASS\s+state file/);
  expectMatch("doctor sees a private socket", doctor.stdout, /PASS\s+socket/);

  await stop(instance.child);
}

console.log(`\nverify-protocol OK — ${checked()} assertion(s)`);
