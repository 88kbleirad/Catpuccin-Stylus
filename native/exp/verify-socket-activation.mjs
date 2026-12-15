#!/usr/bin/env node
// The Phase 14 socket-activation gate: proves the claim that decides option B vs C
// of docs/native/architecture.md — the socket belongs to a systemd user *socket
// unit*, the daemon owns no listening socket of its own, and it starts on demand
// and exits when nobody is connected while the socket stays behind.
//
//   node native/exp/verify-socket-activation.mjs
//
// A transient user unit pair (catpuccin-stylus-exp-<pid>.socket/.service) is created
// with systemd-run --user --collect and stopped again at the end; no unit file is
// written and no other unit is touched. Where a user systemd manager is unavailable
// (a bare container) the gate reports SKIPPED instead of a false result.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  FLAVORS,
  buildDaemon,
  checked,
  expect,
  expectReject,
  expectTrue,
  note,
  openClient,
  readState,
  sandbox,
  waitFor,
  waitForPath,
  mode,
} from "./lib/harness.mjs";

const section = (title) => console.log(`\n${title}`);
const QUIET = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] };
const systemctl = (...args) => execFileSync("systemctl", ["--user", ...args], QUIET).trim();
const trySystemctl = (...args) => {
  try {
    return systemctl(...args);
  } catch (error) {
    return `error: ${String(error.stderr ?? error.message).trim().split("\n")[0]}`;
  }
};
// `is-active` exits non-zero for an inactive unit; `show --value` always answers,
// and answers "gone" once --collect has garbage-collected the transient unit.
const query = (property, name) => {
  const value = trySystemctl("show", "-p", property, "--value", name);
  return /^error/.test(value) || value === "" || value === "not-found" ? "gone" : value;
};
const activeState = (name) => query("ActiveState", name);
const loadState = (name) => query("LoadState", name);
const daemonCount = (binary) => {
  try {
    return Number(execFileSync("pgrep", ["-cf", `^${binary}( |$)`], { encoding: "utf8" }).trim());
  } catch {
    return 0; // pgrep exits 1 when nothing matches
  }
};

if (/error/.test(trySystemctl("is-system-running"))) {
  console.log("SKIPPED — no user systemd manager here; run this gate on a session with systemd --user");
  process.exit(0);
}

const binary = buildDaemon();
const box = sandbox("catp-exp-act-");
const unit = `catpuccin-stylus-exp-${process.pid}`;
const cleanup = () => {
  if (loadState(`${unit}.socket`) === "gone") return;
  trySystemctl("stop", `${unit}.socket`);
  trySystemctl("reset-failed", `${unit}.service`);
};
cleanup();

section("1. the socket belongs to a unit, not to the daemon");
execFileSync(
  "systemd-run",
  [
    "--user",
    "--unit",
    unit,
    "--collect",
    `--socket-property=ListenStream=${box.socket}`,
    "--socket-property=SocketMode=0600",
    "--socket-property=DirectoryMode=0700",
    // Without this the file node survives the unit, which the security boundary in
    // docs/native/security.md does not want; the gate asserts the difference.
    "--socket-property=RemoveOnStop=yes",
    `--property=Environment=XDG_STATE_HOME=${box.state}`,
    binary,
    "daemon",
    "--flavors",
    FLAVORS,
    "--exit-idle-ms",
    "500",
  ],
  QUIET,
);
await waitForPath(box.socket);
expect("the socket unit is listening", activeState(`${unit}.socket`), "active");
expect("the unit's SocketMode reaches the socket node", mode(box.socket).toString(8), "600");
expect("no daemon runs before anyone connects", daemonCount(binary), 0);
note("the daemon owns no listening socket of its own: systemd handed it one descriptor");

section("2. the first client activates it");
const first = openClient(box.socket);
const activated = (await first.request("status")).result;
expect("the daemon knows it inherited the socket", activated.socketActivated, true);
expect("…and reports the address the unit gave it", activated.socket, box.socket);
await waitFor("a daemon process to exist", async () => daemonCount(binary) === 1);
expect("exactly one daemon serves the socket", daemonCount(binary), 1);

section("3. a theme is chosen while no browser runs");
const chosen = await first.request("set-theme", { flavor: "latte", source: "cli" });
expect("the selection is acknowledged", chosen.result.state.theme.flavor, "latte");
first.close();
await waitFor("the state to be on disk", async () => existsSync(box.stateFile));
const persisted = readState(box);
expect("…persisted", persisted.theme.flavor, "latte");
expect("…at revision 1", persisted.revision, 1);

section("4. the daemon leaves, the socket stays");
await waitFor("the daemon to exit when idle", async () => daemonCount(binary) === 0, 4000);
expect("no daemon process remains", daemonCount(binary), 0);
expect("the socket node is still there", existsSync(box.socket), true);
expect("the socket unit is still active", activeState(`${unit}.socket`), "active");

section("5. the next client gets a fresh daemon and the same state");
const second = openClient(box.socket);
const revived = (await second.request("get-state")).result;
expect("a new daemon answers", revived.revision, 1);
expect("…with the flavour chosen while it was gone", revived.state.theme.flavor, "latte");
expect("…and the same generation", revived.state.generation, persisted.generation);
await waitFor("the second daemon to be a new process", async () => daemonCount(binary) === 1);
expect("exactly one daemon again", daemonCount(binary), 1);
second.close();

section("6. cleanup");
cleanup();
await waitFor("the socket unit to stop", async () => loadState(`${unit}.socket`) === "gone");
expect("the transient unit is gone", loadState(`${unit}.socket`), "gone");
expect("no socket node is left (RemoveOnStop=yes)", existsSync(box.socket), false);
// Stopping the socket unit does not signal the daemon; the daemon's own idle exit
// is what keeps a stop from leaving an orphan behind.
await waitFor("the last daemon to leave on its own", async () => daemonCount(binary) === 0, 4000);
expect("no daemon survives the gate", daemonCount(binary), 0);

console.log(`\nverify-socket-activation OK — ${checked()} assertion(s)`);
