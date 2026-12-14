#!/usr/bin/env node
// `catpuccin-stylus` — the terminal side of the PoC.
//
// It never talks to Firefox directly: it connects to the native messaging host
// over the user's Unix socket, which forwards the request to the extension and
// returns what the browser actually applied.
import { connect } from "node:net";
import { createInterface } from "node:readline/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { tmpdir } from "node:os";

const require = createRequire(import.meta.url);
const { flavors } = require("../shared/flavors.json");
const NAMES = Object.keys(flavors);
const runtimeDir = process.env.XDG_RUNTIME_DIR || join(tmpdir(), `catpuccin-stylus-${process.getuid()}`);
const socketPath = process.env.CATPPUCCIN_STYLUS_SOCKET || join(runtimeDir, "bridge.sock");

const hex = (value) => {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(value.slice(i, i + 2), 16));
  return `${r};${g};${b}`;
};
const swatch = (flavor) => {
  const c = flavors[flavor];
  return ["base", "surface0", "overlay0", "text", "mauve", "green", "peach"].map((role) => `\x1b[48;2;${hex(c[role])}m   `).join("") + "\x1b[0m";
};
const label = (flavor) => (NAMES.indexOf(flavor) === NAMES.length - 1 ? `${flavor} (default)` : flavor);

function ask(request) {
  return new Promise((resolve, reject) => {
    const client = connect(socketPath);
    let buffer = "";
    client.setTimeout(15000);
    client.on("connect", () => client.write(`${JSON.stringify(request)}\n`));
    client.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      client.end();
      try {
        resolve(JSON.parse(buffer.slice(0, newline)));
      } catch (error) {
        reject(new Error(`the host answered with invalid JSON: ${error.message}`));
      }
    });
    client.on("timeout", () => {
      client.destroy();
      reject(new Error("the host did not answer in 15s"));
    });
    client.on("error", (error) =>
      reject(
        new Error(
          error.code === "ENOENT" || error.code === "ECONNREFUSED"
            ? `no running bridge at ${socketPath} — start Firefox with the extension loaded, then try again`
            : `${error.code ?? "socket error"}: ${error.message}`,
        ),
      ),
    );
  });
}

const show = (reply) => {
  if (reply.type === "error") {
    process.stderr.write(`error: ${reply.reason}\n`);
    return 1;
  }
  if (reply.type === "ack" && reply.flavor) {
    process.stdout.write(`theme: ${reply.flavor} (accent ${reply.accent ?? "mauve"}) applied to ${reply.windows ?? "?"} window(s)\n`);
    for (const [key, value] of Object.entries(reply.colors ?? {})) process.stdout.write(`  ${key.padEnd(14)} ${value}\n`);
    return 0;
  }
  if (reply.type === "state") {
    process.stdout.write(`flavor: ${reply.flavor} (accent ${reply.accent ?? "mauve"})\nexclusions: ${(reply.exclusions ?? []).join(", ") || "none"}\n`);
    for (const [key, value] of Object.entries(reply.colors ?? {})) process.stdout.write(`  ${key.padEnd(14)} ${value}\n`);
    return 0;
  }
  if (reply.type === "ack" && reply.exclusions) {
    process.stdout.write(`exclusions: ${reply.exclusions.join(", ") || "none"}\n`);
    return 0;
  }
  process.stdout.write(`${JSON.stringify(reply)}\n`);
  return 0;
};

const [command, value] = process.argv.slice(2);

if (!command) {
  // Interactive selection: the plain `catpuccin-stylus` command from the brief.
  const state = await ask({ type: "get-state" });
  process.stdout.write(`current flavor: ${state.flavor ?? "unknown"}\n\n`);
  NAMES.forEach((flavor, index) => process.stdout.write(`  ${index + 1}) ${label(flavor).padEnd(20)} ${swatch(flavor)}\n`));
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question("\nselect a flavor (1-4, empty to cancel): ")).trim();
  rl.close();
  const chosen = NAMES[Number(answer) - 1];
  if (!chosen) {
    process.stdout.write("cancelled\n");
    process.exit(0);
  }
  process.exit(show(await ask({ type: "set-theme", flavor: chosen })));
} else if (command === "status" || command === "list") {
  process.exit(show(await ask({ type: "get-state" })));
} else if (command === "set" || command === "theme") {
  // One command, one state: the browser colours and the websites move together.
  const theme = await ask({ type: "set-theme", flavor: value });
  if (theme.type === "error") process.exit(show(theme));
  const code = show(theme);
  const styles = await ask({ type: "push-css", flavor: value });
  if (styles.type === "error") process.exit(show(styles));
  const applied = styles.tabs.filter((tab) => tab.applied).length;
  const detail = styles.tabs
    .filter((tab) => tab.applied)
    .map((tab) => `${tab.applied}→${new URL(tab.url).host}`)
    .join(", ");
  process.stdout.write(`websites: ${applied}/${styles.tabs.length} tab(s) styled${detail ? ` (${detail})` : ""}\n`);
  process.exit(code);
} else if (command === "exclude" || command === "include") {
  process.exit(show(await ask({ type: command === "exclude" ? "set-exclusion" : "remove-exclusion", domain: value })));
} else if (command === "push") {
  // Re-apply the current flavour's compiled stylesheets without touching colours.
  const state = await ask({ type: "get-state" });
  process.exit(show(await ask({ type: "push-css", flavor: value ?? state.flavor })));
} else if (command === "flavors") {
  for (const flavor of NAMES) process.stdout.write(`${label(flavor).padEnd(20)} ${swatch(flavor)}\n`);
  process.exit(0);
} else {
  process.stderr.write("usage: catpuccin-stylus [set <flavor>|status|exclude <domain>|include <domain>|flavors]\n");
  process.exit(2);
}
