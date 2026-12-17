#!/usr/bin/env node
// Proves that a terminal command repaints the real Firefox window — not that an
// API returned a value. Each assertion reads the dominant colour of a flat
// surface in a screenshot and compares it with src/lib/palette.less.
//
//   node native/poc/verify-theme.mjs
//
// Needs DISPLAY, XDG_RUNTIME_DIR and a running Firefox started by
// native/poc/run-firefox-go.sh. The window is expected at 0,0 sized 1280x1000.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tempTree } from "../../tools/native/lib/harness.mjs";

const require = createRequire(import.meta.url);
const { flavors } = require("../shared/flavors.json");
const NAMES = Object.keys(flavors);
const shots = tempTree("catppuccin-poc-shots-");
const fail = (message) => {
  throw new Error(message);
};

const send = (request) =>
  new Promise((resolve, reject) => {
    const socketPath = join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), "bridge.sock");
    const client = connect(process.env.CATPPUCCIN_STYLUS_SOCKET ?? socketPath);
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

const sh = (command, ...args) => execFileSync(command, args, { encoding: "utf8" }).trim();
const firefoxWindow = () => sh("xdotool", "search", "--name", "Mozilla Firefox").split("\n")[0];

const screenshot = (name, focused = false) => {
  const path = join(shots, `${name}.png`);
  run("scrot", ...(focused ? ["-u"] : []), "-o", path);
  return path;
};

const run = (command, ...args) => execFileSync(command, args);

// Rectangles chosen to avoid text and icons on a 1280x1000 window.
const RECTS = {
  frame: [900, 8, 1200, 36],
  toolbar: [400, 47, 800, 51],
  tab_selected: [60, 12, 140, 32],
  sidebar: [30, 400, 150, 600],
};

const sample = (path, keys) => {
  const args = [join(import.meta.dirname, "sample-pixels.py"), path];
  for (const key of keys) args.push(...RECTS[key].map(String));
  return sh("python3", ...args).split("\n");
};

const resize = (win) => {
  sh("xdotool", "windowmove", win, "0", "0");
  sh("xdotool", "windowsize", win, "1280", "1000");
};

let checked = 0;
const expect = (label, actual, expected) => {
  if (actual !== expected) fail(`${label}: painted ${actual}, expected ${expected}`);
  checked += 1;
  console.log(`  ok ${label.padEnd(22)} ${actual}`);
};

const win = firefoxWindow();
resize(win);
sh("xdotool", "windowfocus", win);

// The rectangles below describe a window whose only tab is the selected one, so
// the gate opens its own window rather than inheriting the tab strip another run
// left behind: an earlier gate's tabs would push the selected tab away from the
// strip's left edge and out of `RECTS.tab_selected`.
const known = new Set(sh("xdotool", "search", "--name", "Mozilla Firefox").split("\n").filter(Boolean));
sh("xdotool", "key", "--window", win, "ctrl+n");
await new Promise((resolve) => setTimeout(resolve, 2500));
const opened = sh("xdotool", "search", "--name", "Mozilla Firefox").split("\n").filter(Boolean).filter((id) => !known.has(id));
if (opened.length !== 1) fail(`expected exactly one new window, found ${opened.length}`);
const single = opened[0];
resize(single);
sh("xdotool", "windowraise", single);
sh("xdotool", "windowfocus", single);
await new Promise((resolve) => setTimeout(resolve, 800));

// --- all four flavors on the browser UI --------------------------------------
for (const flavor of NAMES) {
  const ack = await send({ type: "set-theme", flavor });
  if (ack.type !== "ack") fail(`set-theme ${flavor}: ${ack.reason ?? ack.type}`);
  await new Promise((resolve) => setTimeout(resolve, 600));
  const shot = screenshot(`flavor-${flavor}`);
  const [frame, toolbar, tab] = sample(shot, ["frame", "toolbar", "tab_selected"]);
  const palette = flavors[flavor];
  console.log(`${flavor} (windows: ${ack.windows})`);
  expect(`${flavor} frame`, frame, palette.crust);
  expect(`${flavor} toolbar`, toolbar, palette.base);
  expect(`${flavor} selected tab`, tab, palette.surface0);
}

// --- sidebar is a separate surface with its own role ------------------------
sh("xdotool", "key", "--window", single, "ctrl+b");
await new Promise((resolve) => setTimeout(resolve, 1500));
{
  const shot = screenshot("sidebar");
  const [sidebar] = sample(shot, ["sidebar"]);
  console.log("sidebar");
  expect("mocha sidebar", sidebar, flavors.mocha.mantle);
  sh("xdotool", "key", "--window", single, "ctrl+b");
}

// --- a second window receives the same theme --------------------------------
sh("xdotool", "key", "--window", single, "ctrl+n");
await new Promise((resolve) => setTimeout(resolve, 2500));
{
  const windows = sh("xdotool", "search", "--name", "Mozilla Firefox").split("\n").filter(Boolean);
  if (windows.length < 2) fail(`expected two Firefox windows, found ${windows.length}`);
  const ack = await send({ type: "set-theme", flavor: "frappe" });
  if (ack.windows < 2) fail(`the browser reports ${ack.windows} window(s) after opening a second one`);
  await new Promise((resolve) => setTimeout(resolve, 600));
  console.log(`two windows (reported: ${ack.windows})`);
  for (const [index, id] of windows.slice(0, 2).entries()) {
    sh("xdotool", "windowraise", id);
    sh("xdotool", "windowfocus", id);
    resize(id);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const [frame] = sample(screenshot(`window-${index}`, true), ["frame"]);
    expect(`window ${index + 1} frame`, frame, flavors.frappe.crust);
  }
}

await send({ type: "set-theme", flavor: "mocha" });
console.log(`\ntheme gate OK — ${checked} painted surface(s) match src/lib/palette.less; screenshots in ${shots}`);