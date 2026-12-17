#!/usr/bin/env node
// The Phase 15 systemd gate: the shipped unit templates, and the activation contract
// they express, exercised on the real user manager.
//
//   node tools/native/verify-systemd.mjs
//
// Two halves:
//
//   1. the templates in native/systemd/ — every property the gate relies on is read
//      back from the files, and a substituted copy is put through
//      `systemd-analyze --user verify`, so the evidence cannot drift from the shipped
//      unit;
//   2. a transient unit pair created by systemd-run with those same properties:
//      activation on the first connection, READY=1 observed through Type=notify, the
//      idle exit with the socket staying behind, re-activation, and what journald
//      recorded.
//
// No unit file is installed in the operator's environment: systemd-run creates and
// removes a transient pair, and the harness stops it however the gate exits.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import {
  FLAVORS,
  ROOT,
  buildBinary,
  checked,
  USER_ENV,
  daemonCount,
  envFor,
  expect,
  expectMatch,
  expectTrue,
  mode,
  note,
  openClient,
  readState,
  sandbox,
  section,
  startTransientUnit,
  systemctl,
  tempTree,
  trySystemctl,
  unitProperty,
  waitFor,
  waitForPath,
} from "./lib/harness.mjs";

const socketUnitPath = join(ROOT, "native", "systemd", "catpuccin-stylus.socket");
const serviceUnitPath = join(ROOT, "native", "systemd", "catpuccin-stylus.service");

if (/error/.test(trySystemctl("is-system-running"))) {
  console.log("SKIPPED — no user systemd manager here; run this gate on a session with systemd --user");
  process.exit(0);
}

const binary = buildBinary();
const box = sandbox("catp15-sys-");
const unit = `catpuccin-stylus-exp-${process.pid}`;
const activeState = (name) => unitProperty("ActiveState", name);
const loadState = (name) => unitProperty("LoadState", name);
const journalAvailable = () => spawnSync("journalctl", ["--user", "-n", "1", "-o", "json"], { encoding: "utf8" }).status === 0;

// --- 1. the templates ---------------------------------------------------------
section("1. the shipped unit templates");
{
  const socketUnit = readFileSync(socketUnitPath, "utf8");
  const serviceUnit = readFileSync(serviceUnitPath, "utf8");

  const required = [
    ["the socket is the user's runtime directory", socketUnit, "ListenStream=%t/catpuccin-stylus/control.sock"],
    ["SocketMode is explicit (systemd defaults to 0666)", socketUnit, "SocketMode=0600"],
    ["DirectoryMode is explicit (systemd defaults to 0755)", socketUnit, "DirectoryMode=0700"],
    ["RemoveOnStop is explicit (systemd defaults to no)", socketUnit, "RemoveOnStop=yes"],
    ["one daemon serves every client", socketUnit, "Accept=no"],
    ["the socket names its service", socketUnit, "Service=catpuccin-stylus.service"],
    ["enabling the socket is enough", socketUnit, "WantedBy=sockets.target"],
    ["the service cannot outlive its socket", serviceUnit, "Requires=catpuccin-stylus.socket"],
    ["…and starts after it", serviceUnit, "After=catpuccin-stylus.socket"],
    ["the manager waits for READY", serviceUnit, "Type=notify"],
    ["…from the main process", serviceUnit, "NotifyAccess=main"],
    ["a crash is left to socket activation", serviceUnit, "Restart=no"],
    ["the daemon must be given the socket", serviceUnit, "daemon --systemd"],
    ["the vocabulary is generated, not a copy", serviceUnit, "CATPPUCCIN_STYLUS_FLAVORS="],
  ];
  for (const [label, text, needle] of required) expectTrue(label, text.includes(needle), `missing ${needle}`);

  // The hardening directives the daemon was designed for: a policy-only process needs
  // none of what the table takes away (docs/native/security.md §4). These are the ones a
  // user manager applies on every platform the channel supports.
  const hardening = [
    "NoNewPrivileges=yes",
    "RestrictAddressFamilies=AF_UNIX",
    "RestrictNamespaces=yes",
    "RestrictRealtime=yes",
    "RestrictSUIDSGID=yes",
    "LockPersonality=yes",
    "MemoryDenyWriteExecute=yes",
    "SystemCallArchitectures=native",
    "SystemCallFilter=@system-service",
    "UMask=0077",
  ];
  for (const directive of hardening) expectTrue(`hardening: ${directive}`, serviceUnit.includes(directive));

  // A user service starts with CapPrm and CapEff already 0 (measured, docs/native/security.md
  // §4), so a capability directive can take nothing away from it — while on a platform that
  // restricts unprivileged user namespaces it is fatal (exit status 218, CAPABILITIES), which
  // is what Phase 23 found in remote CI.
  const settings = serviceUnit.split("\n").map((line) => line.trim());
  for (const gone of ["CapabilityBoundingSet=", "AmbientCapabilities="])
    expectTrue(`no capability directive: ${gone}`, !settings.includes(gone));

  // The file-system half is delimited, because the installer drops it where the platform's
  // user manager refuses or silently skips those mounts: a unit that keeps the directives
  // outside the markers would claim a sandbox nobody measured.
  const open = serviceUnit.indexOf("# sandbox:filesystem");
  const close = serviceUnit.indexOf("# sandbox:end");
  expectTrue("the file-system sandbox is marked for the installer", open > 0 && close > open);
  const marked = serviceUnit.slice(open, close);
  for (const directive of [
    "PrivateTmp=yes",
    "ProtectSystem=strict",
    "ProtectHome=read-only",
    "ReadWritePaths=%S/catpuccin-stylus",
    "ProtectKernelTunables=yes",
    "ProtectKernelModules=yes",
    "ProtectControlGroups=yes",
    "ProtectClock=yes",
  ]) {
    expectTrue(`marked file-system directive: ${directive}`, marked.includes(directive));
  }

  // A substituted copy is what the manager would read; verify speaks about nothing but
  // the unit then, except that this environment has no `man` to render Documentation=.
  const staging = tempTree("catp15-units-");
  writeFileSync(join(staging, "catpuccin-stylus.socket"), socketUnit);
  writeFileSync(
    join(staging, "catpuccin-stylus.service"),
    serviceUnit.replace("%h/.local/bin/catpuccin-stylus", binary).replace("%h/.local/share/catpuccin-stylus/flavors.json", FLAVORS),
  );
  const verify = spawnSync("systemd-analyze", ["--user", "verify", join(staging, "catpuccin-stylus.socket"), join(staging, "catpuccin-stylus.service")], {
    encoding: "utf8",
    env: USER_ENV,
  });
  const noise = `${verify.stdout}${verify.stderr}`
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/Command 'man .*failed with code/.test(line));
  expect("systemd-analyze verify reports nothing but the missing man pages", noise.join(" | ") || "(nothing)", "(nothing)");
  note(`systemd-analyze --user verify exit ${verify.status} (only the man-page warnings of this container)`);
}

// --- 2. activation on the first connection -----------------------------------
section("2. activation");
startTransientUnit({ binary, box, unit, extra: ["--exit-idle", "500ms"] });
await waitForPath(box.socket);
expect("the socket unit is listening", activeState(`${unit}.socket`), "active");
expect("the unit's SocketMode reaches the node", mode(box.socket).toString(8), "600");
expect("no daemon runs before anyone connects", daemonCount(binary), 0);
expect("the service is not started yet", activeState(`${unit}.service`), "inactive");

const first = openClient(box.socket);
const status = (await first.request("status")).result;
expect("the daemon knows it inherited the socket", status.socketActivated, true);
expect("…and reports the address the unit gave it", status.socket, box.socket);
await waitFor("the service to become active", async () => activeState(`${unit}.service`) === "active");
expect("Type=notify is satisfied, so READY=1 was sent", activeState(`${unit}.service`), "active");
expect("exactly one daemon serves the socket", daemonCount(binary), 1);

// --- 3. a theme chosen with no browser, then the idle exit -------------------
section("3. idle lifecycle");
const chosen = await first.request("set-theme", { flavor: "latte", source: "cli" });
expect("the selection is acknowledged", chosen.result.state.theme.flavor, "latte");
first.close();
await waitFor("the state to be on disk", async () => existsSync(box.stateFile));
expect("…at revision 1", readState(box).revision, 1);
await waitFor("the daemon to leave on its idle window", async () => daemonCount(binary) === 0, 6000);
expect("no daemon process remains", daemonCount(binary), 0);
expect("the socket node is still there", existsSync(box.socket), true);
expect("…and its unit is still active", activeState(`${unit}.socket`), "active");

// --- 4. the next client gets a fresh daemon and the same state ---------------
section("4. re-activation");
const second = openClient(box.socket);
const revived = (await second.request("get-state")).result;
expect("a new daemon answers", revived.revision, 1);
expect("…with the flavour chosen while it was gone", revived.state.theme.flavor, "latte");
await waitFor("the service to be active again", async () => activeState(`${unit}.service`) === "active");
expect("the service was restarted by the socket, not by hand", activeState(`${unit}.service`), "active");
second.close();

// --- 5. stopping the service does not stop the socket ------------------------
section("5. restart");
systemctl("stop", `${unit}.service`);
await waitFor("the daemon to be gone", async () => daemonCount(binary) === 0, 5000);
expect("the socket unit survived the service stop", activeState(`${unit}.socket`), "active");
const third = openClient(box.socket);
const afterRestart = (await third.request("get-state")).result;
expect("the next connection starts the daemon again", afterRestart.revision, 1);
expect("…with the same selection", afterRestart.state.theme.flavor, "latte");
third.close();

// --- 6. journald ------------------------------------------------------------
section("6. what the manager recorded");
if (journalAvailable()) {
  const raw = execFileSync("journalctl", ["--user", "-o", "json", "-n", "400", `_SYSTEMD_USER_UNIT=${unit}.service`], { encoding: "utf8" });
  const records = raw
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
  expectTrue("the daemon's log reached the journal", records.length > 0, `${records.length} record(s)`);
  const listening = records.find((record) => /listening/.test(record.MESSAGE ?? ""));
  expectTrue("…including the listening line", Boolean(listening), "MESSAGE carries it");
  expect("…with the syslog priority the daemon emitted", listening?.PRIORITY, "6");
  expect("…and the unit the message came from", listening?._SYSTEMD_USER_UNIT, `${unit}.service`);
  expectTrue("…so journalctl can filter on PRIORITY", records.some((record) => record.PRIORITY === "3" || record.PRIORITY === "4" || record.PRIORITY === "6"), "priorities 3/4/6 seen");
} else {
  note("journalctl --user is not readable here; the journald assertions were skipped, not passed");
}

// --- 7. the daemon refuses to bind its own socket when it must not -----------
section("7. the unit owns the socket");
{
  const refusedBox = sandbox("catp15-nosock-");
  const refused = spawnSync(binary, ["daemon", "--systemd", "--flavors", FLAVORS], {
    encoding: "utf8",
    env: envFor(refusedBox),
    timeout: 10000,
  });
  expectTrue("--systemd without an inherited socket fails instead of binding", refused.status !== 0, `exit ${refused.status}`);
  expectMatch("…and says which of the two it refused", `${refused.stdout}${refused.stderr}`, /no listening socket was inherited/);
  expect("…and left no socket behind", existsSync(join(refusedBox.run, "catpuccin-stylus", "control.sock")), false);
}

// --- 8. cleanup -------------------------------------------------------------
section("8. cleanup");
systemctl("stop", `${unit}.socket`);
await waitFor("the socket unit to go", async () => loadState(`${unit}.socket`) === "gone", 5000);
expect("the transient unit is gone", loadState(`${unit}.socket`), "gone");
expect("no socket node is left (RemoveOnStop=yes)", existsSync(box.socket), false);
await waitFor("the last daemon to leave on its own", async () => daemonCount(binary) === 0, 6000);
expect("no daemon survives the gate", daemonCount(binary), 0);

console.log(`\nverify-systemd OK — ${checked()} assertion(s)`);
