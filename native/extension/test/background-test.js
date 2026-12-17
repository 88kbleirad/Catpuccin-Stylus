// Test-only native messaging hooks. Loaded only by assemble.mjs after the shared event page.
const insertLog = [];
const insertCSS = browser.scripting.insertCSS.bind(browser.scripting);
browser.scripting.insertCSS = async (details) => {
  await insertCSS(details);
  const record = records.get(details.target.tabId);
  insertLog.push({ tabId: details.target.tabId, replaced: record?.identity ?? null, recovering });
  if (insertLog.length > 32) insertLog.shift();
};

const productionHandle = handle;
// The debug hooks speak for the browser, and the gates read the browser's own refusal (an
// illegal URL, a denied host permission) to tell a policy refusal from a broken gate. They
// are test-only, so their failures keep the browser's message here. A production message
// that fails still leaves as the fixed category the host receives: that is asserted against
// the production files by tools/native/verify-routing.mjs and verify-production-extension.mjs.
const debugHandle = async (message) => {
  switch (message?.type) {
    // Test hooks, not used by the CLI: read the exact object the browser reports and
    // paint a supplied colour set to identify which surface each key controls.
    case "debug-open-tab": {
      const tab = await browser.tabs.create({ url: message.url, active: false });
      return { type: "debug", request: message.request ?? null, tabId: tab.id, url: tab.url };
    }
    case "debug-navigate": {
      const tab = await browser.tabs.update(message.tabId, { url: message.url });
      return { type: "debug", request: message.request ?? null, tabId: tab.id };
    }
    case "debug-window": {
      const window = await browser.windows.create({ url: message.url });
      return { type: "debug", request: message.request ?? null, windowId: window.id, tabId: window.tabs[0].id };
    }
    case "debug-close-tab": {
      await browser.tabs.remove(message.tabId);
      return { type: "debug", request: message.request ?? null };
    }
    case "debug-activate-tab": {
      await browser.tabs.update(message.tabId, { active: true });
      return { type: "debug", request: message.request ?? null, tabId: message.tabId };
    }
    // Manifest V3 refuses eval and Function() in the extension *and* in the injected
    // sandbox ("call to Function() blocked by CSP"), so a probe the gates want evaluated
    // cannot travel as a string. It travels as a file instead: the browser compiles an
    // injected file as a content script, which is the same privilege an eval'd string had
    // in the Manifest V2 proof of concept, and returns the file's completion value.
    case "debug-eval": {
      if (!message.file) {
        return { type: "error", request: message.request ?? null, reason: "debug-eval needs a file inside the extension (Manifest V3 refuses eval)" };
      }
      const results = await browser.scripting.executeScript({ target: { tabId: message.tabId }, files: [message.file] });
      // A frame that went away between the request and the injection comes back as an empty
      // entry, not as a refusal, so the search tolerates a missing one.
      const failed = results.find((entry) => entry?.error);
      if (failed) return { type: "error", request: message.request ?? null, reason: `the probe failed in the page: ${failed.error?.message ?? "unknown error"}` };
      return { type: "debug", request: message.request ?? null, result: results.map((entry) => entry?.result) };
    }
    case "debug-tab-state": {
      const tabs = await browser.tabs.query({});
      return {
        type: "debug",
        request: message.request ?? null,
        injected: [...records.entries()].map(([tabId, record]) => ({
          tabId,
          slug: record.slug,
          flavor: record.flavor,
          identity: record.identity,
          bytes: record.code?.length ?? 0,
          inserts: inserts.get(tabId) ?? 0,
          adopted: Boolean(record.adopted),
        })),
        insertLog: [...insertLog],
        pending: pendingTabs.size,
        tabs: tabs.map((tab) => ({ id: tab.id, url: tab.url, title: tab.title })),
        exclusions: state.exclusions,
        recovering,
        port: Boolean(port),
        reconnects,
        badge: await browser.action.getBadgeText({}),
        error: lastError,
        generation: push?.generation ?? null,
        revision: push?.revision ?? null,
        policy: push?.policy ?? null,
        covered: push?.covered ?? [],
        granted: await browser.permissions.getAll(),
        declared: browser.runtime.getManifest().permissions,
        hosts: browser.runtime.getManifest().host_permissions,
        statusUrl: browser.runtime.getURL("status.html"),
        manifest: { version: browser.runtime.getManifest().manifest_version, background: browser.runtime.getManifest().background },
      };
    }
    case "debug-state": {
      const window = await browser.windows.getLastFocused();
      return { type: "debug", request: message.request ?? null, focused: browser.theme.getCurrent(window.id) ?? null, all: browser.theme.getCurrent() ?? null };
    }
    case "debug-apply": {
      const colors = message.colors ?? {};
      await browser.theme.update({ colors });
      return { type: "ack", request: message.request ?? null, colors: await appliedProbe() };
    }
    // The payload the host would send, applied through the same handler. The host filters the
    // policy out of the payload before it gets here, so a gate that has to put a policy the
    // host would have caught in front of the extension needs this hook.
    case "debug-push":
      return handle({ ...message, type: "inject-css" });
    // An event page can be suspended without a chance to run anything: the sheets stay in
    // the tabs while this context's memory goes away. The hook does exactly what a
    // suspension does — drop the memory and reconnect — so the gate can watch recovery.
    case "debug-restart": {
      records.clear();
      inserts.clear();
      insertLog.length = 0;
      pendingTabs.clear();
      push = null;
      recovering = true;
      hashes.clear();
      // The answer to this hook has to leave before the port does, so the port is dropped a
      // moment later — and then the module's own start-up path runs again, which is what a
      // suspension does: the host dies with the port, Firefox spawns the next one, the hello
      // gets the state back and the tabs are re-derived from their markers.
      setTimeout(() => {
        try {
          port?.disconnect();
        } catch {
          // A port that is already gone is the state this hook is simulating.
        }
        port = null;
        connect();
      }, 250);
      return { type: "debug", request: message.request ?? null, restarted: true, records: records.size };
    }
    default:
      return null;
  }
};

handle = async (message) => {
  const kind = String(message?.type ?? "");
  if (kind.startsWith("debug-")) {
    return debugHandle(message).catch((error) => {
      // A debug hook speaks for the browser, and the gates read a real failure off the same
      // surface a user sees — the badge and the status page — so the failure is recorded the
      // way production records one. Only the frame carries the browser's own detail here.
      note(error, `handling ${kind}`);
      return { type: "error", request: message?.request ?? null, reason: String(error?.message ?? error) };
    });
  }
  const reply = await productionHandle(message);
  // Production acks carry the request id alone: a repaint's per-tab decision and the
  // window count are not sent to the host. The gates were written against those fields, so
  // this module — which is never packaged into the XPI — puts them back for the debug
  // client. The pass itself comes from the variable production keeps in memory.
  if (reply?.type === "ack") {
    if (["inject-css", "set-exclusion", "remove-exclusion"].includes(kind)) reply.tabs = lastPass ?? [];
    if (kind === "set-theme") reply.windows = (await browser.windows.getAll()).length;
  }
  return reply;
};
