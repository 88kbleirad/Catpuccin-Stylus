#!/usr/bin/env node
// The Phase 14 technology-selection measurement: what the always-on pieces actually
// cost on this machine. The native messaging host is spawned by Firefox and lives
// as long as the browser; the daemon lives as long as anybody is connected. Both
// are compared as process count, resident memory and start-up latency: the Node
// proof of concept (native/host/catpuccin-stylus-host.mjs) against the Go prototype
// (native/exp/go).
//
//   node native/exp/measure-footprint.mjs
//
//   node native/exp/measure-footprint.mjs --markdown   # a table for the docs
//
// Resident memory is read from /proc/<pid>/status, start-up latency is measured
// from spawn to the moment the socket accepts a connection, so both numbers are
// reproducible on any Linux box without instrumentation.
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { POC_HOST, ROOT, buildDaemon, openClient, sandbox, spawnDaemon, stop, track, waitForSocket } from "./lib/harness.mjs";

const markdown = process.argv.includes("--markdown");
const rssOf = (pid) => {
  try {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    return Number(/VmRSS:\s+(\d+)\s+kB/.exec(status)[1]);
  } catch {
    return null;
  }
};
const mib = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
const ms = (nanos) => `${(Number(nanos) / 1e6).toFixed(0)} ms`;

// start-up latency: spawn to the first accepted connection, averaged over runs.
async function measureGo(runs) {
  const binary = buildDaemon();
  const samples = [];
  let peak = null;
  for (let i = 0; i < runs; i += 1) {
    const box = sandbox("catp-exp-rss-");
    const started = process.hrtime.bigint();
    const daemon = spawnDaemon(binary, box);
    await waitForSocket(box.socket);
    const latency = process.hrtime.bigint() - started;
    const client = openClient(box.socket);
    await client.request("status");
    const idle = rssOf(daemon.child.pid);
    const subscriber = openClient(box.socket);
    await subscriber.request("subscribe", { role: "host", profile: "p" });
    const serving = rssOf(daemon.child.pid);
    samples.push(latency);
    if (peak === null || serving > peak) peak = { idle, serving };
    client.close();
    subscriber.close();
    await stop(daemon.child);
  }
  return { artifactBytes: statSync(binary).size, samples, rss: peak };
}

async function measureNode(runs) {
  const samples = [];
  let peak = null;
  for (let i = 0; i < runs; i += 1) {
    const box = sandbox("catp-exp-node-");
    const socket = join(box.root, "bridge.sock");
    const started = process.hrtime.bigint();
    const child = track(
      spawn(process.execPath, [POC_HOST, "--socket", socket, "--css-dir", join(ROOT, "native", "generated")], {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, XDG_RUNTIME_DIR: box.runtime, CATPPUCCIN_STYLUS_SOCKET: socket },
      }),
    );
    child.stderr.resume();
    await waitForSocket(socket);
    const latency = process.hrtime.bigint() - started;
    const idle = rssOf(child.pid);
    samples.push(latency);
    if (peak === null || idle > peak.idle) peak = { idle, serving: idle };
    await stop(child);
  }
  return { samples, rss: peak, runtime: process.version };
}

const average = (samples) => samples.reduce((total, value) => total + value, 0n) / BigInt(samples.length);
const runs = Number(process.argv.find((arg) => /^\d+$/.test(arg)) ?? 3);

const go = await measureGo(runs);
const node = await measureNode(runs);
const depsBytes = Number(execFileSync("du", ["-sb", join(ROOT, "node_modules")], { encoding: "utf8" }).split("\t")[0]);
const rows = [
  ["implementation", "Go 1.27 prototype (native/exp/go)", `Node ${node.runtime} (native/host, the Phase 13 PoC)`],
  [`resident memory, idle (${runs} run${runs === 1 ? "" : "s"})`, mib(go.rss.idle * 1024), mib(node.rss.idle * 1024)],
  ["resident memory, one subscriber attached", mib(go.rss.serving * 1024), "not built in the PoC"],
  [`spawn → socket accepting (mean of ${runs})`, ms(average(go.samples)), ms(average(node.samples))],
  ["on-disk size of the artifact", `${mib(go.artifactBytes)} static binary`, `${mib(depsBytes)} of installed JS dependencies`],
  ["runtime dependency on the user's machine", "none (static binary)", "node >= 22"],
];

if (markdown) {
  console.log(`| measurement | ${rows[0][1]} | ${rows[0][2]} |`);
  console.log("| --- | --- | --- |");
  for (const [label, left, right] of rows.slice(1)) console.log(`| ${label} | ${left} | ${right} |`);
} else {
  for (const [label, left, right] of rows) console.log(`${label.padEnd(44)} | ${String(left).padEnd(34)} | ${right}`);
}

console.log(`\nmeasure-footprint OK — ${runs} run(s) per implementation, resident memory from /proc/<pid>/status`);
