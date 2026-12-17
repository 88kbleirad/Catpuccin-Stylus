// A small Chrome DevTools Protocol client, shared by the tools that need a real
// browser (tools/verify-live-rendered.mjs, tools/verify-install.mjs). It launches
// Chromium with a fresh profile unless the caller passes its own `--user-data-dir`,
// so a run never touches a user's browser state.
//
// Usage:
//   const chrome = await connect({ args: ["--load-extension=/tmp/ext"] });
//   const page = await chrome.newPage("https://example.com");
//   await page.evaluate(() => document.title);
//   await page.screenshot("shot.png");
//   await chrome.close();

import { spawn } from "node:child_process";
import { redactCaptured } from "./redact.mjs";
import { writeFile } from "node:fs/promises";

const ENDPOINT_TIMEOUT = 20000;

export async function connect({ chrome = process.env.CHROME ?? "chromium", args = [], window = null, timeout = ENDPOINT_TIMEOUT, env = process.env, hideScrollbars = true } = {}) {
  const child = spawn(
    chrome,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      ...(hideScrollbars ? ["--hide-scrollbars"] : []),
      "--no-first-run",
      "--no-default-browser-check",
      "--remote-debugging-port=0",
      ...(window ? [`--window-size=${window.replace("x", ",")}`] : []),
      ...args,
      "about:blank",
    ],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );

  const wsUrl = await new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => reject(new Error(`chromium did not report a DevTools endpoint within ${timeout / 1000}s`)), timeout);
    child.stderr.on("data", (chunk) => {
      buffer += chunk;
      const match = buffer.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`chromium exited early (code ${code})`));
    });
  });

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error("the DevTools socket did not open"));
  });

  let id = 0;
  const pending = new Map();
  const listeners = new Map();
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.method) {
      for (const handler of listeners.get(`${message.sessionId ?? "browser"}:${message.method}`) ?? []) handler(message.params);
      return;
    }
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  };

  // One-shot event subscription (`Page.fileChooserOpened`, …), per session.
  const on = (sessionId, method, handler) => {
    const key = `${sessionId ?? "browser"}:${method}`;
    if (!listeners.has(key)) listeners.set(key, new Set());
    listeners.get(key).add(handler);
    return () => listeners.get(key)?.delete(handler);
  };

  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      id += 1;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });

  const sessionOf = (sessionId, targetId) => {
    const call = (method, params) => send(method, params, sessionId);
    const evaluate = async (expression) => {
      // A freshly created target has no execution context for a moment; the
      // protocol answers "Cannot find default execution context" until it does.
      for (let attempt = 0; ; attempt += 1) {
        try {
          const { result, exceptionDetails } = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
          if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
          return result.value;
        } catch (error) {
          if (attempt >= 20 || !/execution context/.test(error.message)) throw error;
          await delay(100);
        }
      }
    };
    const page = {
      targetId,
      call,
      // `evaluate` takes a function (called in the page) or an expression string.
      evaluate: (fn) => evaluate(typeof fn === "string" ? fn : `(${fn})()`),
      evaluateFn: (fn, ...args) => evaluate(`(${fn})(${args.map((value) => JSON.stringify(value)).join(", ")})`),
      async navigate(url, { waitUntil = null, timeout = 30000 } = {}) {
        await call("Page.navigate", { url });
        if (!waitUntil) return;
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
          const state = await evaluate(`({ ready: document.readyState, url: location.href, hit: ${JSON.stringify(waitUntil)} ? !!document.querySelector(${JSON.stringify(waitUntil)}) : null })`);
          if (state.ready !== "loading" && (state.hit === null || state.hit)) return state;
          await delay(250);
        }
        throw new Error(`${url} did not settle within ${timeout / 1000}s (waited for ${waitUntil ?? "readystate"})`);
      },
      async waitUntil(expression, { timeout = 30000, poll = 250 } = {}) {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
          if (await evaluate(expression)) return true;
          await delay(poll);
        }
        return false;
      },
      async screenshot(path, { fullPage = false } = {}) {
        const { data } = await call("Page.captureScreenshot", { format: "png", captureBeyondViewport: fullPage });
        await writeFile(path, Buffer.from(data, "base64"));
        // A screenshot is evidence and evidence is published: a machine-readable
        // code in it can carry a credential (Telegram's login QR did), so it is
        // redacted here, before the file can be committed
        // (docs/design/decisions/0022-evidence-privacy.md). Without zbarimg this
        // throws unless CATPPUCCIN_ALLOW_UNREDACTED=1 is set for local debugging.
        redactCaptured(path);
        return path;
      },
      url: () => evaluate("location.href"),
      title: () => evaluate("document.title"),
      close: () => send("Target.closeTarget", { targetId }).catch(() => {}),
      on: (method, handler) => on(sessionId, method, handler),
    };
    return page;
  };

  // A tool that throws before `close()` — a page that never renders (the
  // chatgpt.com gate's Cloudflare interstitial did this twice), a CDP call that
  // fails — must not leave the browser behind: without this hook two headless
  // Chromium instances kept running after the tools that spawned them died.
  // `close()` removes the hook, so an intentional close is still the only teardown.
  const killOnExit = () => child.kill();
  process.once("exit", killOnExit);

  return {
    send,
    on: (method, handler) => on(null, method, handler),
    async targets() {
      const { targetInfos } = await send("Target.getTargets");
      return targetInfos;
    },
    async newPage(url = "about:blank") {
      const { targetId } = await send("Target.createTarget", { url });
      const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      const page = sessionOf(sessionId, targetId);
      await page.call("Page.enable");
      await page.call("Runtime.enable");
      return page;
    },
    async close() {
      process.removeListener("exit", killOnExit);
      ws.close();
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((resolve) => child.once("exit", resolve));
        child.kill();
        await exited;
      }
    },
  };
}

export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
