// Marionette frames count UTF-8 bytes. Replies are matched by command ID; neither
// an early greeting nor a closed connection may silently strand a command.
import { connect } from "node:net";

export async function marionette(port, timeout = 30000) {
  const deadline = Date.now() + timeout;
  let socket;
  for (;;) {
    socket = connect(port, "127.0.0.1");
    const error = await new Promise((resolve) => {
      const finish = error => { clearTimeout(timer); resolve(error); };
      const timer = setTimeout(() => {
        socket.destroy();
        finish(new Error("Marionette connection timed out"));
      }, Math.max(1, deadline - Date.now()));
      socket.once("connect", () => finish(null));
      socket.once("error", finish);
    });
    if (!error) break;
    socket.destroy();
    if (error.code !== "ECONNREFUSED" || Date.now() >= deadline) throw error;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  let buffer = Buffer.alloc(0);
  let id = 0;
  const pending = new Map();
  let greet;
  let failGreeting;
  const greeting = new Promise((resolve, reject) => { greet = resolve; failGreeting = reject; });
  const fail = (error) => {
    failGreeting(error);
    for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(error); }
    pending.clear();
    socket.destroy();
  };
  socket.on("error", fail);
  socket.on("close", () => fail(new Error("Marionette connection closed")));
  socket.on("data", (chunk) => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    try {
      for (;;) {
        const colon = buffer.indexOf(58);
        if (colon < 0) return;
        const length = Number(buffer.subarray(0, colon).toString("ascii"));
        if (!Number.isSafeInteger(length) || length < 1) throw new Error("invalid Marionette frame length");
        if (buffer.length < colon + 1 + length) return;
        const body = JSON.parse(buffer.subarray(colon + 1, colon + 1 + length).toString("utf8"));
        buffer = buffer.subarray(colon + 1 + length);
        if (!Array.isArray(body)) { greet(body); continue; }
        const [type, commandID, error, result] = body;
        const waiter = pending.get(commandID);
        if (type !== 1 || !waiter) throw new Error(`unexpected Marionette reply ${commandID}`);
        pending.delete(commandID);
        clearTimeout(waiter.timer);
        if (error) waiter.reject(new Error(`${waiter.name}: ${error.message ?? JSON.stringify(error)}`));
        else waiter.resolve(result);
      }
    } catch (error) { fail(error); }
  });
  const greetingTimer = setTimeout(() => fail(new Error("Marionette greeting timed out")), Math.max(1, deadline - Date.now()));
  try { await greeting; } finally { clearTimeout(greetingTimer); }
  const call = (name, params = {}, timeoutMs = 30000) => new Promise((resolve, reject) => {
    const commandID = ++id;
    const timer = setTimeout(() => fail(new Error(`${name} did not answer within ${timeoutMs}ms`)), timeoutMs);
    pending.set(commandID, { resolve, reject, timer, name });
    const frame = Buffer.from(JSON.stringify([0, commandID, name, params]));
    socket.write(`${frame.length}:`);
    socket.write(frame);
  });
  try {
    await call("WebDriver:NewSession", { capabilities: {} }, Math.max(1, deadline - Date.now()));
  } catch (error) { socket.destroy(); throw error; }
  return { call, close: () => socket.destroy() };
}

// The browser's own installer, driven from a chrome context. A permanent install is the path
// a user takes when they open an XPI file, so the browser's signature verification applies;
// `installTemporaryAddon` bypasses it and is only for unsigned work. The confirmation dialog
// is auto-accepted because a headless gate has no user — that is not a signature bypass:
// `xpinstall.signatures.required` and the reported `signedState` stay in force.
// Pass the XPI path in `args[0]`.
export const INSTALL_PERMANENT = `
  const done = arguments[arguments.length - 1];
  const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(arguments[0]);
  AddonManager.getInstallForFile(file).then((install) => {
    if (install.error) { done({ refused: install.error }); return; }
    install.promptHandler = () => {};
    install.addListener({
      // Neither the add-on object handed to onInstallEnded nor its AddonManager wrapper
      // exposes isTemporary in Firefox 128/162 (only AddonManager.isTemporaryInstallID does),
      // so temporariness is read through that API: true only for installTemporaryAddon.
      onInstallEnded: (installer, addon) => {
        AddonManager.getAddonByID(addon.id).then(
          (current) => done({ id: addon.id, version: addon.version, signedState: addon.signedState, isTemporary: typeof AddonManager.isTemporaryInstallID === "function" ? AddonManager.isTemporaryInstallID(addon.id) : null, isActive: current ? current.isActive ?? null : null, location: current?.location?.name ?? null }),
          (error) => done({ refused: String(error) }));
      },
      onInstallFailed: (installer) => done({ refused: installer.error ?? installer.state }),
    });
    install.install();
  }, (error) => done({ refused: String(error) }));
`;

export async function chromeScript(client, script, timeoutMs = 30000) {
  await client.call("Marionette:SetContext", { value: "chrome" }, timeoutMs);
  const reply = await client.call("WebDriver:ExecuteAsyncScript", {
    script: `const done = arguments[arguments.length - 1];
      (async () => { ${script} })().then(
        value => done({ value }), error => done({ error: String(error.stack ?? error) }));`,
    args: [],
    scriptTimeout: timeoutMs,
  }, timeoutMs);
  if (reply.value.error) throw new Error(reply.value.error);
  return JSON.parse(reply.value.value);
}

// A Marionette session can exist before delayed browser startup and popup layout.
// Wait on the browser's completion signals, never a fixed sleep or a retry of a
// measurement that already failed.
export const CHROME_READY = `
  const w = Services.wm.getMostRecentWindow("navigator:browser");
  if (!w) throw new Error("no browser window");
  if (!w.gBrowserInit.delayedStartupFinished) await new Promise(resolve => {
    const observer = subject => {
      if (subject !== w) return;
      Services.obs.removeObserver(observer, "browser-delayed-startup-finished");
      resolve();
    };
    Services.obs.addObserver(observer, "browser-delayed-startup-finished");
  });
  await w.document.fonts.ready;
  await new Promise(resolve => w.requestAnimationFrame(() => w.requestAnimationFrame(resolve)));
`;
