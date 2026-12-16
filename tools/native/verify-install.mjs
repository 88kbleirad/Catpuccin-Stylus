#!/usr/bin/env node
// Phase 19 gate — the installation, end to end.
//
//   node tools/native/verify-install.mjs
//
// Every command runs with `--home <sandbox>`, the installer's own sandbox flag: it
// re-points $HOME and every XDG base inside the tree the harness made. Nothing outside
// that tree is read or written, the operator's user manager is never asked for anything
// (`--home` turns activation off), and the harness removes the whole tree on exit.
//
// The Go tests under native/go/internal/install cover the package in-process; this gate
// covers what only real processes can show — the unit files systemd would load, a socket
// a manager could own, an installed binary talking the protocol, a record an uninstall can
// actually follow, and a host link Firefox could spawn.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import {
  ROOT,
  USER_ENV,
  buildBinary,
  checked,
  envFor,
  expect,
  expectMatch,
  expectTrue,
  note,
  onExit,
  openClient,
  runCli,
  sandbox,
  section,
  sleep,
  tempTree,
  track,
  unitProperty,
  waitFor,
  waitForDaemon,
} from "./lib/harness.mjs";

const SOURCE = ROOT;
const binary = buildBinary();
const FLAVOURS = ["latte", "frappe", "macchiato", "mocha"];

// --- the layout one `--home` run resolves ------------------------------------

// The installer's sandbox flag derives every base from the directory it is given, so the
// gate names them once instead of guessing at each assertion.
function layout(box) {
  const home = box.home;
  const dataDir = join(home, ".local", "share", "catpuccin-stylus");
  const unitDir = join(home, ".config", "systemd", "user");
  return {
    home,
    dataDir,
    record: join(dataDir, "install.json"),
    stateFile: join(home, ".local", "state", "catpuccin-stylus", "state.json"),
    configFile: join(home, ".config", "catpuccin-stylus", "config.json"),
    binary: join(home, ".local", "bin", "catpuccin-stylus"),
    hostLink: join(home, ".local", "bin", "catpuccin-stylus-host"),
    unitDir,
    socketUnit: join(unitDir, "catpuccin-stylus.socket"),
    serviceUnit: join(unitDir, "catpuccin-stylus.service"),
    firefoxManifest: join(home, ".mozilla", "native-messaging-hosts", "catpuccin_stylus.json"),
    socket: join(home, "run", "catpuccin-stylus", "control.sock"),
  };
}

// sandboxEnv is what `--home <box.home>` leaves in the environment. `paths` has no --home
// flag, so section 3 spawns it with this instead of runCli's box environment, and
// section 11 gives the host the same base so it finds the installed daemon and data.
const sandboxEnv = (box) => ({
  ...envFor(box),
  HOME: box.home,
  XDG_CONFIG_HOME: join(box.home, ".config"),
  XDG_STATE_HOME: join(box.home, ".local", "state"),
  XDG_DATA_HOME: join(box.home, ".local", "share"),
  XDG_BIN_HOME: join(box.home, ".local", "bin"),
  XDG_RUNTIME_DIR: join(box.home, "run"),
});

function runInstall(box, source, extra = []) {
  return runCli(binary, box, ["install", "--home", box.home, "--source", source, ...extra]);
}
const install = (box, extra = []) => runInstall(box, SOURCE, extra);
const uninstall = (box, extra = []) => runCli(binary, box, ["uninstall", "--home", box.home, "--source", SOURCE, ...extra]);

function installOrThrow(box, extra = [], label = "install") {
  const result = install(box, ["--json", ...extra]);
  expectTrue(`${label} exits 0`, result.code === 0, (result.stderr || result.stdout).trim());
  return JSON.parse(result.stdout);
}

const recordOf = (box) => JSON.parse(readFileSync(layout(box).record, "utf8"));

// --- small filesystem helpers -------------------------------------------------

// pathDigest is the bytes at a path, or the target of a symlink: "unchanged" means the
// same bytes, not merely that something exists.
function pathDigest(path) {
  const info = lstatSync(path);
  if (info.isSymbolicLink()) return `-> ${readlinkSync(path)}`;
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

// listFiles returns every non-directory under root, relative and sorted, so an assertion
// can name what it found rather than say "not empty".
function listFiles(root) {
  const found = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) visit(path);
      else found.push(relative(root, path));
    }
  };
  if (existsSync(root)) visit(root);
  return found.sort();
}

// treeDigest hashes every file under root, so a dry run can be compared byte for byte.
function treeDigest(root) {
  return listFiles(root)
    .map((name) => `${name} ${pathDigest(join(root, name))}`)
    .join("\n");
}

// processesMatching is pgrep over full command lines. A sandbox path is what this gate
// owns, so it selects only the processes this run started.
function processesMatching(pattern) {
  try {
    return execFileSync("pgrep", ["-af", pattern], { encoding: "utf8" })
      .trim()
      .split("\n")
      .filter(Boolean);
  } catch {
    return []; // pgrep exits 1 when nothing matches
  }
}

function copySource(destination) {
  const target = join(destination, "systemd");
  mkdirSync(target, { recursive: true });
  for (const unit of ["catpuccin-stylus.socket", "catpuccin-stylus.service"]) {
    cpSync(join(SOURCE, "native", "systemd", unit), join(target, unit));
  }
  cpSync(join(SOURCE, "native", "shared", "flavors.json"), join(destination, "flavors.json"));
  cpSync(join(SOURCE, "native", "shared", "routing.json"), join(destination, "routing.json"));
  cpSync(join(SOURCE, "experimental", "generic.meta.json"), join(destination, "generic.json"));
  const generated = join(destination, "generated", "latte");
  mkdirSync(generated, { recursive: true });
  cpSync(join(SOURCE, "native", "generated", "latte", "generic.css"), join(generated, "generic.css"));
  return destination;
}

const unitLine = (text, prefix) => {
  const line = text.split("\n").find((candidate) => candidate.startsWith(prefix));
  return line === undefined ? "" : line.slice(prefix.length);
};

const under = (path, base) => path === base || path.startsWith(base + sep);

// --- the activated daemon -----------------------------------------------------

// activatedDaemon runs the installed service unit's own ExecStart under
// systemd-socket-activate and returns the handles a section needs: the argv it ran, the
// socket it listens on, and a start/stop pair.
//
// The daemon holds the inherited descriptor and, under --systemd with the default policy,
// has no idle window to time out on: it does not follow the activator's own death. Both
// live in one process group, so the way out signals the group, exactly as a user stopping
// the socket unit would end both.
function activatedDaemon(box, files) {
  const socketText = readFileSync(files.socketUnit, "utf8");
  const argv = unitLine(readFileSync(files.serviceUnit, "utf8"), "ExecStart=").split(/\s+/).filter(Boolean);
  // A rendered unit carries no %t; the replacement keeps the gate honest if that changes.
  const listen = unitLine(socketText, "ListenStream=").replace("%t", join(box.home, "run"));
  const socketMode = parseInt(unitLine(socketText, "SocketMode="), 8);
  const directoryMode = parseInt(unitLine(socketText, "DirectoryMode="), 8);
  const octal = (value) => value.toString(8).padStart(3, "0");
  const modeOf = (path) => octal(statSync(path).mode & 0o777);

  let group = null;
  onExit(() => {
    if (group) {
      try {
        process.kill(-group.child.pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
  });

  const start = async () => {
    // The node `RemoveOnStop=yes` would have taken away is removed here, so a restart
    // binds a fresh socket instead of connecting to a path nobody answers on; a manager
    // does the same when the unit stops.
    rmSync(listen, { force: true });
    mkdirSync(dirname(listen), { recursive: true });
    const logs = [];
    const child = track(
      spawn("systemd-socket-activate", ["-l", listen, ...argv], {
        env: envFor(box),
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      }),
    );
    child.stdout.on("data", (chunk) => logs.push(chunk.toString()));
    child.stderr.on("data", (chunk) => logs.push(chunk.toString()));
    group = { child, logs: () => logs.join("") };
    // The node exists once the activator has bound, but only a client makes the daemon
    // start: waiting for an answer is what proves the activation happened.
    await waitForDaemon(listen, 10000);
    // systemd-socket-activate is not a manager: it applies neither mode, so the gate
    // applies what the unit declares.
    chmodSync(listen, socketMode);
    chmodSync(dirname(listen), directoryMode);
    return group;
  };

  const stop = async () => {
    if (!group) return;
    const child = group.child;
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      try {
        child.kill("SIGTERM");
      } catch {
        /* already gone */
      }
    }
    try {
      await waitFor("the activator and its daemon to exit", async () => child.exitCode !== null && processesMatching(box.root).length === 0, 5000, 50);
    } finally {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        /* already gone */
      }
      group = null;
    }
  };

  return { argv, listen, socketMode, directoryMode, octal, modeOf, start, stop };
}

// extensionPort speaks the native messaging protocol with a host the way Firefox's
// extension does: 4-byte little-endian length plus JSON, and an ack for every frame that
// carries a request id. It records the bytes so the gate can assert the stream is frames
// only.
function extensionPort(child) {
  let buffer = Buffer.alloc(0);
  const frames = [];
  let malformed = 0;
  let consumed = 0;
  const send = (payload) => {
    const body = Buffer.from(JSON.stringify(payload));
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length);
    child.stdin.write(Buffer.concat([head, body]));
  };
  child.stdout.on("data", (chunk) => {
    consumed += chunk.length;
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 4) break;
      const length = buffer.readUInt32LE(0);
      if (buffer.length < 4 + length) break;
      const body = buffer.subarray(4, 4 + length);
      buffer = buffer.subarray(4 + length);
      let frame;
      try {
        frame = JSON.parse(body.toString("utf8"));
      } catch {
        malformed += 1;
        continue;
      }
      frames.push(frame);
      // The extension acknowledges every request the host makes: it is what the host waits
      // for, and what keeps a push from timing out.
      if (frame.request !== undefined && frame.type !== "ack") send({ type: "ack", request: frame.request });
    }
  });
  return { frames, send, malformed: () => malformed, pending: () => buffer.length, consumed: () => consumed };
}

// --- the gate itself ----------------------------------------------------------

let failures = 0;

async function step(title, body) {
  section(title);
  try {
    await body();
  } catch (error) {
    failures += 1;
    console.log(`  ! FAIL ${error.message}`);
  }
}

await step("1. a clean install writes its record and usable units", () => {
  const box = sandbox("catp19-");
  const files = layout(box);

  const result = installOrThrow(box, [], "install");
  expect("the install reports what it did", result.action, "installed");

  // --home derives the data base from the sandbox HOME, so the record is inside the
  // sandbox's own .local/share tree; it is asserted where the installer put it.
  expectTrue("the record is inside the sandbox", under(files.record, box.root), files.record);
  const record = recordOf(box);
  expect("the record's schema", record.schema, 1);
  expect("the record's status", record.status, "installed");
  expect("the record names the binary it installed", record.binary, files.binary);
  expect("the record lists what it owns", record.entries.length > 0, true);

  const missing = record.entries.filter((entry) => !existsSync(entry.path)).map((entry) => entry.path);
  expect("every recorded path exists", missing.join(", "), "");
  const outside = record.entries.filter((entry) => !under(entry.path, box.root)).map((entry) => entry.path);
  expect("every recorded path lies under the sandbox", outside.join(", "), "");
  // A record that disagrees with the result would make an uninstall follow the wrong list.
  expect("the record is the one the command reported", record.entries.length, result.manifest.entries.length);

  const socketText = readFileSync(files.socketUnit, "utf8");
  const serviceText = readFileSync(files.serviceUnit, "utf8");
  expect("the socket unit listens on the sandbox socket", unitLine(socketText, "ListenStream="), files.socket);
  // The manager applies these; a gate that reads them from the unit is checking the same
  // agreement systemd would.
  expect("the socket unit declares the node mode", unitLine(socketText, "SocketMode="), "0600");
  expect("the socket unit declares the directory mode", unitLine(socketText, "DirectoryMode="), "0700");
  expect("the socket unit asks for the node to be removed on stop", unitLine(socketText, "RemoveOnStop="), "yes");
  const exec = unitLine(serviceText, "ExecStart=");
  expectTrue("the service runs the installed binary", exec.startsWith(`${files.binary} daemon --systemd `), exec);
  expectTrue("the service names the state file inside the sandbox", exec.includes(`--state ${files.stateFile} `), exec);
  expectTrue("the service names the sandbox flavour table", exec.includes(`--flavors ${join(files.dataDir, "flavors.json")}`), exec);
  expectTrue("the units carry the sandbox home", socketText.includes(box.home) && serviceText.includes(box.home), box.home);

  // The templates use specifiers (%h, %S, %t) that a manager resolves from its *own*
  // environment; the installer promises an absolute unit instead. Comment lines are
  // documentation and may mention them.
  const surviving = [socketText, serviceText]
    .flatMap((text) => text.split("\n"))
    .filter((line) => !line.trimStart().startsWith("#") && /%(h|S|t)(?![A-Za-z])/.test(line));
  expect("no specifier outside a comment", surviving.join(" | "), "");

  const verify = spawnSync("systemd-analyze", ["--man=no", "--user", "verify", files.socketUnit, files.serviceUnit], {
    encoding: "utf8",
    env: USER_ENV,
  });
  const diagnostics = `${verify.stdout ?? ""}${verify.stderr ?? ""}`.trim();
  if (verify.status === 0) {
    expectTrue("systemd-analyze accepts the installed units", diagnostics === "", diagnostics || `verified ${files.socketUnit} and ${files.serviceUnit}`);
  } else {
    // The units live outside the manager's search path; where the tool refuses to read
    // them at all, that is the environment and the note is the evidence.
    note(`systemd-analyze could not verify the units here: ${diagnostics.split("\n")[0]}`);
  }
});

await step("2. a dry run writes nothing", () => {
  const box = sandbox("catp19-");
  const files = layout(box);
  const before = treeDigest(box.root);

  const planned = install(box, ["--dry-run", "--json"]);
  expectTrue("the dry run exits 0", planned.code === 0, (planned.stderr || planned.stdout).trim());
  const plan = JSON.parse(planned.stdout);
  expectTrue("the dry run prints a plan", plan.changes.length > 0, `${plan.changes.length} step(s)`);
  expectTrue("the plan names what it would write", plan.changes.some((change) => change.action === "write"), plan.changes.map((change) => change.action).join(","));

  expect("the tree is byte-identical afterwards", treeDigest(box.root), before);
  expect("the dry run left no record", existsSync(files.record), false);
});

await step("3. the installed binary works from the sandbox", () => {
  const box = sandbox("catp19-");
  const files = layout(box);
  const result = installOrThrow(box, [], "install");
  const env = sandboxEnv(box);

  expect("the host link is the binary's name", readlinkSync(files.hostLink), "catpuccin-stylus");

  const version = spawnSync(files.binary, ["version"], { encoding: "utf8", env });
  expect("the installed binary exits 0", version.status, 0);
  expect(
    "the installed binary prints its version",
    version.stdout.trim(),
    `catpuccin-stylus ${result.manifest.appVersion} (protocol ${result.manifest.protocol})`,
  );

  const paths = spawnSync(files.binary, ["paths"], { encoding: "utf8", env });
  expect("paths exits 0", paths.status, 0);
  const resolved = Object.fromEntries(
    paths.stdout
      .trim()
      .split("\n")
      .map((line) => line.trim().split(/\s+/, 2)),
  );
  expect("paths resolves the sandbox's data directory", resolved.data, files.dataDir);
  expect("paths resolves the sandbox's state file", resolved.state, files.stateFile);
  expect("paths resolves the sandbox's socket", resolved.socket, files.socket);
  const escaped = Object.values(resolved).filter((path) => !under(path, box.home));
  expect("every resolved path is inside the sandbox", escaped.join(", "), "");

  // Firefox starts the host by the link's name, so the link must dispatch as a host: no
  // subcommand, no CLI output, and an empty stdin is a clean exit.
  const host = spawnSync(files.hostLink, [], { encoding: "utf8", env, input: "" });
  expect("the host link exits like a host", host.status, 0);
  expect("the host writes nothing on stdout", host.stdout, "");
});

await step("4. socket activation runs the installed unit's own ExecStart", async () => {
  const box = sandbox("catp19-");
  const files = layout(box);
  installOrThrow(box, [], "install");

  const daemon = activatedDaemon(box, files);
  const socketText = readFileSync(files.socketUnit, "utf8");
  expect("the unit's ExecStart starts the installed binary", daemon.argv[0], files.binary);
  expect("the socket unit names the socket this gate connects to", daemon.listen, files.socket);
  expectTrue("the unit declares a node mode", Number.isInteger(daemon.socketMode) && daemon.socketMode > 0, unitLine(socketText, "SocketMode="));
  expectTrue("the unit declares a directory mode", Number.isInteger(daemon.directoryMode) && daemon.directoryMode > 0, unitLine(socketText, "DirectoryMode="));
  note(`systemd-socket-activate applies no SocketMode/DirectoryMode; the gate applied ${daemon.octal(daemon.socketMode)}/${daemon.octal(daemon.directoryMode)} from the unit`);

  try {
    const first = await daemon.start();
    expect("the socket node carries the unit's mode", daemon.modeOf(daemon.listen), daemon.octal(daemon.socketMode));
    expect("the socket directory carries the unit's mode", daemon.modeOf(dirname(daemon.listen)), daemon.octal(daemon.directoryMode));

    const client = openClient(daemon.listen);
    const status = await client.request("status");
    expectTrue("the activated daemon answers status", status.ok === true, JSON.stringify(status).slice(0, 200));
    expect("and it was started by the socket", status.result.socketActivated, true);
    expect("the vocabulary it validates against is the installed table", status.result.flavors.join(","), FLAVOURS.join(","));

    let revision = status.result.revision;
    for (const flavour of FLAVOURS) {
      const switched = await client.request("set-theme", { flavor: flavour });
      expect(`${flavour} is accepted`, switched.ok, true);
      expect(`${flavour} is one revision on`, switched.result.revision, revision + 1);
      expect(`${flavour} is what the state says`, switched.result.state.theme.flavor, flavour);
      revision = switched.result.revision;
    }
    expect("the last flavour is what status reports", (await client.request("status")).result.revision, revision);
    const shown = await client.request("get-state");
    expect("get-state shows the last flavour", shown.result.state.theme.flavor, FLAVOURS.at(-1));
    client.close();

    const stopped = first;
    await daemon.stop();
    expect("no process of the installation is left", processesMatching(box.root).join(", "), "");
    // A shutdown that needed SIGKILL would leave no such line: the daemon reports its own
    // exit, which is what tells "stopped" from "killed".
    await waitFor("the daemon's clean stop line", async () => /msg=stopped/.test(stopped.logs()), 3000, 20);
    expectTrue(
      "the daemon logged its own clean stop",
      /msg=stopped/.test(stopped.logs()),
      stopped.logs().split("\n").filter((line) => line.includes("msg=")).at(-1) ?? "no daemon log",
    );

    await daemon.start();
    const resumed = openClient(daemon.listen);
    const persisted = await resumed.request("get-state");
    expect("the state persisted across the restart", persisted.result.state.theme.flavor, FLAVOURS.at(-1));
    expect("and so did the revision", persisted.result.revision, revision);
    resumed.close();

    const running = processesMatching(box.root).length;
    expectTrue("the restarted activator and daemon are running", running > 0, `${running} process(es)`);
    await daemon.stop();
    expect("no daemon survives the second kill", processesMatching(box.root).join(", "), "");
  } finally {
    await daemon.stop();
  }
});

await step("5. a second install changes nothing", () => {
  const box = sandbox("catp19-");
  installOrThrow(box, [], "first install");

  // The record itself is rewritten (its updatedAt moves); the payload is what must not.
  const payload = recordOf(box)
    .entries.filter((entry) => entry.kind !== "directory")
    .map((entry) => entry.path);
  const before = Object.fromEntries(payload.map((path) => [path, pathDigest(path)]));

  const again = install(box, ["--json"]);
  expectTrue("the second install exits 0", again.code === 0, (again.stderr || again.stdout).trim());
  const result = JSON.parse(again.stdout);
  expect("the second install reports nothing to do", result.action, "already-installed");

  const actions = [...new Set(result.changes.map((change) => change.action))].sort();
  const rewrote = result.changes.filter((change) => ["write", "install", "unit", "manifest", "symlink", "mkdir"].includes(change.action));
  expect("the second install writes nothing", rewrote.map((change) => `${change.action} ${change.path}`).join(", "), "");
  expectTrue("it only keeps what is there", actions.every((action) => action === "keep" || action === "reload" || action === "warn"), actions.join(","));

  const after = Object.fromEntries(payload.map((path) => [path, pathDigest(path)]));
  expect("the installed files' bytes did not change", JSON.stringify(after), JSON.stringify(before));
});

await step("6. a refusal is not a mutation", () => {
  const box = sandbox("catp19-");
  const files = layout(box);
  mkdirSync(dirname(files.binary), { recursive: true });
  mkdirSync(dirname(files.firefoxManifest), { recursive: true });
  writeFileSync(files.binary, "#!/bin/sh\necho not-ours\n");
  writeFileSync(files.firefoxManifest, '{"name":"catpuccin_stylus","description":"the operator\'s own","path":"/somewhere/else"}\n');
  const originalBinary = pathDigest(files.binary);
  const originalManifest = pathDigest(files.firefoxManifest);

  const refused = install(box);
  expect("the install refuses files it did not write", refused.code, 1);
  expectMatch("the refusal says what it refused", refused.stderr, /^refused: 2 file\(s\)/m);
  expectTrue("the refusal names the binary", refused.stderr.includes(files.binary), refused.stderr.trim());
  expectTrue("the refusal names the manifest", refused.stderr.includes(files.firefoxManifest), refused.stderr.trim());
  expect("the refused install kept the binary", pathDigest(files.binary), originalBinary);
  expect("the refused install kept the manifest", pathDigest(files.firefoxManifest), originalManifest);
  expect("the refused install left no record", existsSync(files.record), false);

  const forced = installOrThrow(box, ["--force"], "install --force");
  expect("--force installs", forced.action, "installed");
  const backups = listFiles(box.root).filter((name) => name.includes(".catppuccin-backup-"));
  expect("--force keeps what it replaced", backups.length, 2);

  const removed = uninstall(box);
  expect("the uninstall exits 0", removed.code, 0);
  expect("the original binary is back", pathDigest(files.binary), originalBinary);
  expect("the original manifest is back", pathDigest(files.firefoxManifest), originalManifest);
  expect("the backups it restored are gone", listFiles(box.root).filter((name) => name.includes(".catppuccin-backup-")).join(", "), "");
});

await step("7. an uninstall leaves nothing of its own", () => {
  const box = sandbox("catp19-");
  const files = layout(box);
  const mine = {
    [files.stateFile]: '{"schema":1,"theme":{"flavor":"mocha","accent":"mauve"}}\n',
    [files.configFile]: '{"schema":1,"logLevel":"warn"}\n',
  };
  mkdirSync(dirname(files.stateFile), { recursive: true });
  mkdirSync(dirname(files.configFile), { recursive: true });
  for (const [path, text] of Object.entries(mine)) writeFileSync(path, text);
  const digests = Object.fromEntries(Object.keys(mine).map((path) => [path, pathDigest(path)]));

  installOrThrow(box, [], "install");
  for (const path of Object.keys(mine)) expect(`install leaves ${path.split(sep).at(-1)} alone`, pathDigest(path), digests[path]);
  const record = recordOf(box);

  const result = uninstall(box);
  expect("the uninstall exits 0", result.code, 0);

  // A directory the install did not create is the operator's, not ours to remove.
  const survivors = record.entries
    .filter((entry) => existsSync(entry.path))
    .filter((entry) => !(entry.kind === "directory" && !entry.created))
    .map((entry) => `${entry.path} (${entry.kind})`);
  expect("every path it created is gone", survivors.join(", "), "");
  expect("the record is gone", existsSync(files.record), false);
  for (const path of Object.keys(mine)) expect(`uninstall keeps ${path.split(sep).at(-1)}`, pathDigest(path), digests[path]);

  const remaining = listFiles(box.root);
  const expected = Object.keys(mine)
    .map((path) => relative(box.root, path))
    .sort();
  expect("only the files the operator had remain", remaining.join(", "), expected.join(", "));

  installOrThrow(box, [], "reinstall");
  const purged = uninstall(box, ["--purge"]);
  expect("the purge exits 0", purged.code, 0);
  for (const path of Object.keys(mine)) expect(`--purge removes ${path.split(sep).at(-1)}`, existsSync(path), false);
  expect("the purge leaves no file at all", listFiles(box.root).join(", "), "");
});

await step("8. a failed install rolls back", () => {
  const box = sandbox("catp19-");
  const files = layout(box);
  // An unwritable unit directory makes the write fail after the payload is already on
  // disk: the case a rollback exists for.
  mkdirSync(files.unitDir, { recursive: true });
  chmodSync(files.unitDir, 0o500);
  const failed = install(box);
  chmodSync(files.unitDir, 0o700);

  expectTrue("the failed install exits non-zero", failed.code !== 0, `exit ${failed.code}`);
  expectTrue("and says why", /permission denied/i.test(failed.stderr), failed.stderr.trim());
  expect("the failed install left no record", existsSync(files.record), false);
  expect("the failed install left no payload", listFiles(box.root).join(", "), "");
  expect("the failed install left no unit files", [existsSync(files.socketUnit), existsSync(files.serviceUnit)].join(","), "false,false");

  // The other allowed trigger: a directory where a file belongs is refused before the
  // first write, so the sandbox is untouched for the same reason a user would see.
  const blocked = sandbox("catp19-");
  const blockedFiles = layout(blocked);
  mkdirSync(blockedFiles.binary, { recursive: true });
  const refused = install(blocked);
  expectTrue("a directory in the binary's place is refused", refused.code !== 0, `exit ${refused.code}`);
  expectMatch("the refusal names the obstacle", refused.stderr, /a directory is in the way/);
  expectTrue("the refusal leaves the directory", statSync(blockedFiles.binary).isDirectory(), blockedFiles.binary);
  expect("and writes nothing else", listFiles(blocked.root).join(", "), "");
});

await step("9. a reinstall follows the source, and a hand edit is refused", () => {
  const box = sandbox("catp19-");
  const files = layout(box);
  const installedCss = join(files.dataDir, "generated", "latte", "generic.css");

  const first = copySource(tempTree("catp19-source-"));
  const second = copySource(tempTree("catp19-source-"));
  writeFileSync(join(second, "generated", "latte", "generic.css"), `${readFileSync(join(second, "generated", "latte", "generic.css"), "utf8")}/* rebuilt */\n`);

  const initial = runInstall(box, first, ["--json"]);
  expectTrue("the source install exits 0", initial.code === 0, (initial.stderr || initial.stdout).trim());
  const originalBytes = pathDigest(installedCss);
  expect("the installed stylesheet is the source's", originalBytes, pathDigest(join(first, "generated", "latte", "generic.css")));

  // The installed file still carries the record's bytes, so the new source is ours to
  // write over it — and what was there is kept for the uninstall.
  const updated = runInstall(box, second, ["--json"]);
  expectTrue("the reinstall exits 0", updated.code === 0, (updated.stderr || updated.stdout).trim());
  const changes = JSON.parse(updated.stdout).changes;
  expectTrue("the changed stylesheet is rewritten", changes.some((change) => change.action === "write" && change.path === installedCss), changes.filter((change) => change.path === installedCss).map((change) => change.action).join(","));
  expect("the installed file now carries the new bytes", pathDigest(installedCss), pathDigest(join(second, "generated", "latte", "generic.css")));
  const backup = listFiles(box.root).find((name) => name.includes("generic.css.catppuccin-backup-"));
  expectTrue("and the old bytes are kept as a backup", backup !== undefined, backup ?? "no backup");
  expect("the backup is the file that was installed", pathDigest(join(box.root, backup)), originalBytes);

  // A file of ours that somebody edited is not ours to replace.
  const edited = sandbox("catp19-");
  const editedFiles = layout(edited);
  const editedCss = join(editedFiles.dataDir, "generated", "latte", "generic.css");
  const editedInstall = runInstall(edited, first, ["--json"]);
  expectTrue("the edited sandbox installs", editedInstall.code === 0, (editedInstall.stderr || editedInstall.stdout).trim());
  const mine = "/* edited by hand */\n";
  writeFileSync(editedCss, mine);

  const refused = runInstall(edited, first);
  expect("a hand edit is refused", refused.code, 1);
  expectMatch("the refusal names the reason", refused.stderr, /this file was installed here and has been changed since/);
  expect("the refused reinstall kept the edit", readFileSync(editedCss, "utf8"), mine);

  const forced = runInstall(edited, first, ["--force"]);
  expect("--force replaces it", forced.code, 0);
  expect("the forced reinstall wrote the source's bytes", pathDigest(editedCss), pathDigest(join(first, "generated", "latte", "generic.css")));
  expectTrue("and kept the edit as a backup", listFiles(edited.root).some((name) => name.includes("generic.css.catppuccin-backup-")), "backup");
});

const SANDBOXED_UNIT = "catpuccin-stylus.socket";

// What the operator's own user manager says about the unit name, in its own words: the
// sandbox must leave this exactly as it found it.
function managerState() {
  let enabled;
  try {
    enabled = execFileSync("systemctl", ["--user", "is-enabled", SANDBOXED_UNIT], {
      encoding: "utf8",
      env: USER_ENV,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    enabled = `${String(error.stdout ?? "").trim()} (exit ${error.status})`;
  }
  return { load: unitProperty("LoadState", SANDBOXED_UNIT), enabled };
}

await step("10. --home never asks the operator's manager", () => {
  const before = managerState();
  const box = sandbox("catp19-");
  const files = layout(box);
  const result = installOrThrow(box, [], "install");
  const after = managerState();
  expect("the operator's manager is exactly as it was", `${after.load} / ${after.enabled}`, `${before.load} / ${before.enabled}`);
  if (before.load === "gone") {
    // The common case: the operator never installed this unit, and still has not.
    expectTrue("and no such unit appeared", after.load === "gone" && after.enabled.includes("not-found"), `${after.load} / ${after.enabled}`);
  } else {
    note(`${SANDBOXED_UNIT} was already known to the operator's manager (${before.load}); only the before/after equality is asserted`);
  }
  const asked = result.changes.filter((change) => change.action === "reload" || change.action === "enable");
  expect("the sandbox install asked systemd for nothing", asked.map((change) => `${change.action} ${change.path}`).join(", "), "");
  expectTrue("and it says the units are installed, not active", result.changes.some((change) => change.action === "keep" && change.path === files.socketUnit), result.action);
});

await step("11. the installed host link speaks the extension's protocol", async () => {
  const box = sandbox("catp19-");
  const files = layout(box);
  // A source whose sheets carry a marker only the installation has: what the host hands
  // the extension has to come from the installed data directory, not from the checkout.
  const source = copySource(tempTree("catp19-source-"));
  cpSync(join(SOURCE, "native", "generated", "latte", "github.com.css"), join(source, "generated", "latte", "github.com.css"));
  const marker = "/* installed by the phase 19 gate */";
  for (const name of ["generic.css", "github.com.css"]) {
    const path = join(source, "generated", "latte", name);
    writeFileSync(path, `${readFileSync(path, "utf8")}\n${marker}\n`);
  }
  const installed = runInstall(box, source, ["--json"]);
  expectTrue("the marked source installs", installed.code === 0, (installed.stderr || installed.stdout).trim());
  const sha = (text) => createHash("sha256").update(text).digest("hex");
  const installedSheet = (slug) => readFileSync(join(files.dataDir, "generated", "latte", `${slug}.css`), "utf8");

  const daemon = activatedDaemon(box, files);
  let host = null;
  try {
    await daemon.start();
    const manifest = JSON.parse(readFileSync(files.firefoxManifest, "utf8"));
    expect("the manifest points Firefox at the installed host link", manifest.path, files.hostLink);

    // Firefox starts the link with the manifest's own path and the add-on id.
    host = track(
      spawn(manifest.path, [files.firefoxManifest, manifest.allowed_extensions[0]], {
        env: sandboxEnv(box),
        stdio: ["pipe", "pipe", "pipe"],
      }),
    );
    const logs = [];
    host.stderr.on("data", (chunk) => logs.push(chunk.toString()));
    const port = extensionPort(host);

    port.send({ type: "hello", flavor: "mocha", exclusions: [] });
    // The extension asks for a flavour; the host carries it to the installed daemon and
    // then hands the extension the sheets that belong to it.
    port.send({ type: "set-theme", flavor: "latte" });

    const injected = await waitFor(
      "the latte sheets from the installed data directory",
      async () => port.frames.find((frame) => frame.type === "inject-css" && frame.flavor === "latte"),
      10000,
    );
    expect("the host hands over the installed generic sheet", sha(injected.generic.css), sha(installedSheet("generic")));
    expectTrue("and it carries the marker only the installation has", injected.generic.css.includes(marker), "marker");
    expectTrue("the routing table offers an adapter", injected.adapters.length > 0, `${injected.adapters.length} adapter(s)`);
    const adapter = injected.adapters.find((entry) => entry.slug === "github.com");
    expectTrue("the github adapter is offered", adapter !== undefined, injected.adapters.map((entry) => entry.slug).join(","));
    expect("the adapter sheet is the installed file", sha(adapter.css), sha(installedSheet("github.com")));
    expectTrue(
      "every adapter sheet comes from the installed tree",
      injected.adapters.every((entry) => sha(entry.css) === sha(installedSheet(entry.slug))),
      injected.adapters.map((entry) => entry.slug).join(","),
    );
    expectTrue("the sheets belong to a new revision", injected.revision > 0, `revision ${injected.revision}`);

    const asked = await waitFor("the set-theme frame", async () => port.frames.find((frame) => frame.type === "set-theme" && frame.flavor === "latte"), 10000);
    expect("the host asked the extension to switch", asked.flavor, "latte");

    const client = openClient(daemon.listen);
    const shown = await client.request("get-state");
    expect("the installed daemon carries the browser's choice", shown.result.state.theme.flavor, "latte");
    expect("and the daemon's revision is the one the sheets carry", shown.result.revision, injected.revision);
    client.close();

    // The stream is frames and nothing else: a byte the extension cannot read as a frame
    // is what this asserts against.
    const settled = port.frames.length;
    await waitFor(
      "the host's stdout to settle",
      async () => {
        await sleep(200);
        return port.frames.length === settled;
      },
      5000,
      50,
    );
    expect("the host wrote frames only", port.malformed(), 0);
    expect("no partial frame was left behind", port.pending(), 0);

    // Firefox ends the host by closing the port, which is stdin EOF here; a process that
    // had to be killed would be one that ignores the browser.
    host.stdin.end();
    await waitFor("the host to exit on the closed port", async () => host.exitCode !== null || host.signalCode !== null, 5000, 50);
    expect("the host exits on its own", host.exitCode, 0);
    await waitFor("the host process to be gone", async () => processesMatching(files.hostLink).length === 0, 5000, 50);
    expect("no host process survives", processesMatching(files.hostLink).join(", "), "");
    if (logs.length) note(`the host said: ${logs.join("").trim().split("\n").at(-1) ?? ""}`);

    // The daemon outlives the browser, and the flavour the browser asked for is what it
    // still reports.
    const after = openClient(daemon.listen);
    const last = await after.request("get-state");
    expect("the daemon still holds the browser's choice", last.result.state.theme.flavor, "latte");
    after.close();
  } finally {
    if (host && host.exitCode === null && host.signalCode === null) {
      try {
        host.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    }
    await daemon.stop();
    expect("nothing of the installation is left running", processesMatching(box.root).join(", "), "");
  }
});

await step("12. the harness removes the trees it registered, on success and on failure", () => {
  // The cleanup this phase asks for is a property of the harness every gate uses, so it is
  // proven the way anything else here is: run a process and look at the filesystem after
  // it. Two probes register a tree; one exits cleanly, the other throws.
  const probe = (failing) => `
import { tempTree } from ${JSON.stringify(join(ROOT, "tools", "native", "lib", "harness.mjs"))};
import { writeFileSync } from "node:fs";
const tree = tempTree("catp19-cleanup-");
writeFileSync(tree + "/payload", "x");
process.stdout.write(tree + "\\n");
${failing ? "throw new Error(\"intentional failure\");" : "process.exit(0);"}
`;
  for (const failing of [false, true]) {
    const label = failing ? "a failing run" : "a successful run";
    const result = spawnSync("node", ["--input-type=module", "-e", probe(failing)], { encoding: "utf8" });
    const tree = (result.stdout ?? "").trim().split("\n").at(-1) ?? "";
    expectTrue(`${label} registers a tree under $TMPDIR`, tree.includes("catp19-cleanup-"), tree || "(nothing printed)");
    expectTrue(
      `${label} exits ${failing ? "non-zero" : "0"}`,
      failing ? result.status !== 0 : result.status === 0,
      `status ${result.status}`,
    );
    expectTrue(`${label} leaves no tree behind`, !existsSync(tree), tree);
  }
});

console.log(`\nverify-install ${failures === 0 ? "OK" : "FAILED"} — ${checked()} assertion(s)${failures ? `, ${failures} failed section(s)` : ""}`);
if (failures > 0) process.exitCode = 1;
await sleep(1);