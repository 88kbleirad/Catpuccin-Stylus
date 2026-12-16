// The collection's browser side: a Manifest V3 event page. It owns the Chrome — the
// Catppuccin flavour of the browser UI through browser.theme.update() — and the per-tab
// record of the one stylesheet it inserted, which the native host compiles and pushes.
// It never compiles anything: the stylesheets come from generated/ through the host.
//
// Three properties this file has to keep, each of them a gate:
//
//   * live switching: a flavour change repaints the chrome and every open tab without a
//     reload and without a restart (native/poc/verify-theme.mjs, verify-css.mjs);
//   * exactly one sheet per tab: the bytes inserted are the removal key, so the record
//     keeps them and a switch removes before it inserts (verify-css.mjs asserts that a
//     removal returns the page to its own paint after four switches);
//   * a background context that lost its memory recovers instead of stacking: an event
//     page can be suspended, so the sheet carries its own identity in a custom property
//     and the extension reads it back from the page when its record is gone
//     (verify-rapid-switch.mjs, through the debug-restart hook).

const HOST = "catpuccin_stylus";
const DEFAULTS = { flavor: "mocha", accent: "mauve", exclusions: [] };
// The burst window: a terminal command and a page that finishes loading within 120 ms are
// one repaint. A pass belongs to a tab, so the pushes that arrive while one is running are
// absorbed with no insertion at all, while a push that arrives after that pass finished gets
// its own pass and its own insertCSS. A burst therefore converges on the last push and costs
// at most one insertCSS per switch — never one per tab, which is what the comment here
// claimed until the gate measured twelve switches at 7 to 12 insertions
// (native/poc/verify-rapid-switch.mjs prints the count).
const BURST_MS = 120;
// A round trip to the host that loses its answer must not hold a tab's pass open.
const CALL_TIMEOUT_MS = 5000;
// The custom property the sheet stamps itself with. `:root` in a user-origin sheet wins
// over any author rule, including an inline style, so the value read back is ours.
const MARKER = "--catppuccin-stylus-sheet";
// Session storage survives an event-page suspension and extension reload, while tab ids
// remain valid. Keep only the current sheet per tab, never URLs or page content.
const sheetKey = (tabId) => `sheet:${tabId}`;

// --- session memory -----------------------------------------------------------
// A background context does not survive a suspension, and inserted CSS does. Everything
// below is therefore a cache: records is what this context inserted, and recovering says
// that a tab without a record has to be asked what it carries before anything is inserted.
let push = null;
const records = new Map();
const inserts = new Map();
const pendingTabs = new Map();
// Bounded: 32 lines are enough for a gate to see what a burst did, and the extension is not a
// log sink.
const insertLog = [];
const logInsert = (entry) => {
  insertLog.push({ at: new Date().toISOString(), ...entry });
  if (insertLog.length > 32) insertLog.shift();
};
let recovering = true;

let port = null;
let reconnectDelay = 1000;
let reconnects = 0;
let state = { ...DEFAULTS };
let lastError = null;

const pendingCalls = new Map();
let requestSeq = 0;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const load = async () => {
  const stored = await browser.storage.local.get(DEFAULTS);
  state = { ...DEFAULTS, ...stored };
  return state;
};

const persist = async (patch) => {
  state = { ...state, ...patch };
  await browser.storage.local.set(patch);
  return state;
};

// --- the visible error surface ------------------------------------------------
// A silent stderr is what the proof of concept had; a user gets a badge and a status page
// (`catppuccin-stylus@local/status.html`, opened from the toolbar button).
const note = (error, context) => {
  lastError = { at: new Date().toISOString(), context, reason: String(error?.message ?? error) };
  browser.action.setBadgeText({ text: "!" }).catch(() => {});
  browser.action.setBadgeBackgroundColor({ color: CATPPUCCIN_FLAVORS[state.flavor]?.red ?? CATPPUCCIN_FLAVORS.mocha.red }).catch(() => {});
  browser.action.setTitle({ title: `Catppuccin Stylus: ${context} — ${lastError.reason}` }).catch(() => {});
  return lastError;
};

const clearError = () => {
  if (!lastError) return;
  lastError = null;
  browser.action.setBadgeText({ text: "" }).catch(() => {});
  browser.action.setTitle({ title: "Catppuccin Stylus" }).catch(() => {});
};

const statusReport = async () => ({
  host: HOST,
  flavor: state.flavor,
  accent: state.accent,
  exclusions: state.exclusions,
  permissions: {
    declared: browser.runtime.getManifest().host_permissions ?? [],
    optional: browser.runtime.getManifest().optional_host_permissions ?? [],
    granted: (await browser.permissions.getAll()).origins ?? [],
  },
  connected: Boolean(port),
  reconnects,
  recovered: !recovering,
  generation: push?.generation ?? null,
  revision: push?.revision ?? null,
  policy: push?.policy ?? null,
  styles: push?.adapters?.length ?? 0,
  generic: Boolean(push?.generic),
  lastError,
  tabs: [...records.entries()].map(([tabId, record]) => ({
    tabId,
    flavor: record.flavor,
    slug: record.slug,
    bytes: record.code?.length ?? 0,
    inserted: Boolean(record.code),
    inserts: inserts.get(tabId) ?? 0,
  })),
});

const appliedProbe = async () => {
  // getCurrent is per window; asking the focused window is what makes the
  // read-back match the pixels a screenshot shows.
  const window = await browser.windows.getLastFocused();
  const current = browser.theme.getCurrent(window.id);
  return Object.fromEntries(CATPPUCCIN_PROBE_KEYS.map((key) => [key, current?.colors?.[key] ?? null]));
};

// --- the sheet and its identity ------------------------------------------------
const hashes = new Map();

const digest = async (text) => {
  const cached = hashes.get(text);
  if (cached) return cached;
  const bytes = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const value = [...new Uint8Array(hash).slice(0, 4)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  // Bounded: only the sheets of the last few pushes are ever asked for again.
  if (hashes.size >= 16) hashes.delete(hashes.keys().next().value);
  hashes.set(text, value);
  return value;
};

// The bytes are the removal key, so the marker is a deterministic function of the sheet:
// the same flavour and slug produce the same identity, and the host can rebuild the same
// bytes from generated/ when the context that inserted them is gone.
const sheetWanted = async (flavor, slug, css) => {
  const identity = `${flavor}/${slug}/${await digest(css)}`;
  return { flavor, slug, identity, code: `${css}\n:root{${MARKER}:${identity}}\n` };
};

const markerOf = async (tabId) => {
  const [injected] = await browser.scripting
    .executeScript({
      target: { tabId },
      func: (name) => getComputedStyle(document.documentElement).getPropertyValue(name),
      args: [MARKER],
    })
    .catch(() => []);
  const identity = String(injected?.result ?? "").trim();
  const [flavor, slug, hash] = identity.split("/");
  if (!flavor || !slug || !hash) return null;
  return { flavor, slug, identity };
};

const callHost = (message) =>
  new Promise((resolve) => {
    if (!port) return resolve(null);
    const request = `bg${++requestSeq}`;
    const timer = setTimeout(() => {
      pendingCalls.delete(request);
      resolve(null);
    }, CALL_TIMEOUT_MS);
    pendingCalls.set(request, (reply) => {
      clearTimeout(timer);
      resolve(reply);
    });
    port.postMessage({ ...message, request });
  });

// --- the per-tab decision -------------------------------------------------------
const hostMatches = (domains, host) => (domains ?? []).some((domain) => host === domain || host.endsWith(`.${domain}`));

// The extension may only paint a tab it holds a host permission for: a declared pattern is
// an intent, and the browser is the authority on whether this profile granted it. The
// production model is the collection's own adapters plus the generic sheet's domains; every
// other site is an explicit opt-in (`optional_host_permissions`), so a tab outside it is a
// stated refusal rather than an insertCSS that fails and is recorded as an error.
// Cached per host because the answer changes only when a permission is granted or revoked,
// and `permissions.contains` accepts a narrower pattern than the granted one.
const permissionCache = new Map();
const permitted = async (host) => {
  if (permissionCache.has(host)) return permissionCache.get(host);
  const granted = await browser.permissions.contains({ origins: [`https://${host}/*`] }).catch(() => false);
  permissionCache.set(host, granted);
  return granted;
};

// The host filters the payload by the daemon's policy; the extension refuses as well, so
// a payload that reached it out of policy cannot paint anything.
const adapterAllowed = (entry) => !(push.policy?.experimentalAdapters === "deny" && entry.status === "experimental");

const codeFor = async (tab) => {
  if (!push) return { reason: "no styles pushed yet" };
  if (!/^https:/.test(tab.url ?? "")) return { reason: "not a permitted https tab" };
  let host;
  try {
    host = new URL(tab.url).hostname;
  } catch {
    return { reason: "not an http(s) tab" };
  }
  if (hostMatches(state.exclusions, host)) return { reason: "excluded" };
  if (!(await permitted(host))) return { reason: `no host permission for ${host}` };
  const adapter = (push.adapters ?? []).find((entry) => hostMatches(entry.domains, host));
  if (adapter) {
    if (!adapterAllowed(adapter)) return { reason: `the policy keeps ${adapter.slug} out` };
    return sheetWanted(push.flavor, adapter.slug, adapter.css);
  }
  if (!push.generic) return { reason: "no adapter and no generic fallback for this host" };
  if (push.policy?.genericFallback === "off") return { reason: "the policy keeps the generic fallback out" };
  if (!hostMatches(push.generic.domains, host)) return { reason: "no adapter and no generic fallback for this host" };
  // The fallback is for the domains no adapter claims, and the routing table decides that,
  // not the payload: an experimental adapter the policy kept out still claims its domain.
  if (hostMatches(push.covered ?? [], host)) return { reason: `a dedicated adapter covers ${host}, so the generic fallback is refused` };
  return sheetWanted(push.flavor, "generic", push.generic.css);
};

// removeCSS is keyed by the exact bytes that were inserted and cannot be asked "what did
// I put here". A record without its bytes is therefore rebuilt from the host's compiled
// sheet — and only used when its identity still matches what the page carries.
const dropSheet = async (tabId, record) => {
  if (!record) return { removed: false };
  let code = record.code;
  let orphan = false;
  if (!code) {
    const reply = await callHost({ type: "css-for", flavor: record.flavor, slug: record.slug });
    const css = reply?.type === "css" ? reply.css : null;
    if (css) {
      const identity = `${record.flavor}/${record.slug}/${await digest(css)}`;
      if (identity === record.identity) code = `${css}\n:root{${MARKER}:${identity}}\n`;
      else orphan = true;
    } else {
      orphan = true;
    }
  }
  if (code) {
    await browser.scripting.removeCSS({ target: { tabId }, css: code, origin: "USER" });
  }
  return { removed: Boolean(code), orphan };
};

const applyToTab = async (tab) => {
  if (!tab?.id) return { url: tab?.url, reason: "tab has no id" };
  // A pass with no payload knows nothing about what a tab should carry. It must not act on
  // that ignorance: a suspension clears `push` and the records together, and a pass that ran
  // in the gap before the host re-pushed would remove the sheet the page is still showing
  // (measured: it did, and the re-push then had to insert what was never gone).
  if (!push) return { url: tab.url, reason: "no styles pushed yet" };
  const wanted = await codeFor(tab);
  let record = records.get(tab.id) ?? null;
  // A tab without a record after a suspension may still carry a sheet this context inserted
  // before it lost its memory, and that sheet's identity is in the page.
  let adoption = null;
  if (!record && recovering && tab.url) {
    const live = await markerOf(tab.id);
    // The marker is the page's own account of what is in it: recording it as adopted is what
    // keeps a context that lost its memory from inserting a second copy.
    if (live) {
      const saved = (await browser.storage.session.get(sheetKey(tab.id)))[sheetKey(tab.id)];
      record = { ...live, code: saved?.identity === live.identity ? saved.code : undefined, adopted: true };
      adoption = `the page reported ${live.identity}`;
    } else {
      adoption = "the page reported no identity";
    }
  } else if (!record) {
    adoption = "not recovering and no record";
  }

  if (!wanted.code) {
    const dropped = await dropSheet(tab.id, record);
    if (dropped.orphan) {
      records.set(tab.id, record);
      note("the old stylesheet cannot be removed; reload this tab to recover", `tab ${tab.id}`);
      return { url: tab.url, applied: null, reason: "orphan stylesheet; reload required", removed: false };
    }
    records.delete(tab.id);
    await browser.storage.session.remove(sheetKey(tab.id));
    return { url: tab.url, applied: null, reason: wanted.reason, removed: dropped.removed };
  }
  if (record && record.identity === wanted.identity) {
    // Adopted without bytes or inserted by this context: either way the page already
    // carries the sheet, and recording the bytes now makes the next removal exact.
    records.set(tab.id, { flavor: wanted.flavor, slug: wanted.slug, identity: wanted.identity, code: wanted.code, adopted: Boolean(record.adopted) });
    if (record.adopted) await browser.storage.session.set({ [sheetKey(tab.id)]: { identity: wanted.identity, code: wanted.code } });
    return { url: tab.url, applied: wanted.slug, flavor: wanted.flavor, reason: "already current", inserted: false, adopted: Boolean(record.adopted) };
  }

  const dropped = await dropSheet(tab.id, record);
  if (dropped.orphan) {
    records.set(tab.id, record);
    note("the old stylesheet cannot be removed; reload this tab to recover", `tab ${tab.id}`);
    return { url: tab.url, applied: null, reason: "orphan stylesheet; reload required", inserted: false };
  }
  // Journal before inserting: a suspended context can recover the exact removal bytes
  // even when generated CSS has changed since the host last pushed it.
  await browser.storage.session.set({ [sheetKey(tab.id)]: { identity: wanted.identity, code: wanted.code } });
  await browser.scripting.insertCSS({ target: { tabId: tab.id }, css: wanted.code, origin: "USER" });
  records.set(tab.id, { flavor: wanted.flavor, slug: wanted.slug, identity: wanted.identity, code: wanted.code, adopted: false });
  inserts.set(tab.id, (inserts.get(tab.id) ?? 0) + 1);
  // One line per insertCSS, with what it replaced and why the page's own marker did not spare
  // it: this is what the rapid-switch gate reads to tell "the sheet was already there" apart
  // from "the sheet had to be replaced", and `adoption` is the reason a recovery inserted
  // where it should have adopted.
  logInsert({
    tabId: tab.id,
    identity: wanted.identity,
    replaced: record?.identity ?? null,
    adopted: Boolean(record?.adopted),
    removed: dropped.removed,
    recovering,
    adoption,
  });
  return { url: tab.url, applied: wanted.slug, flavor: wanted.flavor, reloaded: false, replaced: dropped.removed, inserted: true };
};

// A pass belongs to a tab, not to a push: a tab already being repainted joins that pass,
// which then reads the *current* state, so a burst ends on the last push and the pushes it
// absorbed cost no insertion.
const schedule = (tabId) => {
  const running = pendingTabs.get(tabId);
  if (running) return running;
  const pass = (async () => {
    await sleep(BURST_MS);
    // `push` can be replaced or dropped while a pass sleeps; applyToTab reads it again, and a
    // pass that wakes up without one returns without touching a record.
    let report;
    let appliedPush;
    do {
      appliedPush = push;
      const tab = await browser.tabs.get(tabId).catch(() => null);
      if (!tab) {
        records.delete(tabId);
        return { tabId, reason: "the tab is gone" };
      }
      report = await applyToTab(tab);
    } while (push !== appliedPush);
    return report;
  })().finally(() => pendingTabs.delete(tabId));
  pendingTabs.set(tabId, pass);
  return pass;
};

const applyAllTabs = async () => {
  const tabs = await browser.tabs.query({});
  const reports = await Promise.all(tabs.map((tab) => schedule(tab.id)));
  // The sweep above asked every tab that could carry a sheet, so a tab opened from now on
  // starts from a document that has none.
  recovering = false;
  return reports;
};

const applyTheme = async (flavor) => {
  if (!CATPPUCCIN_FLAVOR_NAMES.includes(flavor)) return { ok: false, reason: `unknown flavor ${flavor}` };
  const theme = catppuccinTheme(flavor, CATPPUCCIN_FLAVORS[flavor], state.accent);
  await browser.theme.update(theme);
  return { ok: true, theme };
};

// --- the two protocols: messages from the host, replies to our own calls --------
// A live theme switch must not restart Firefox and must not reload a page, so the
// theme is applied from the running background page and acked with what the
// browser reports afterwards.
const handle = async (message) => {
  if (!message || typeof message !== "object") return { type: "error", request: null, reason: "message must be an object" };
  switch (message.type) {
    case "set-theme": {
      const result = await applyTheme(message.flavor);
      if (!result.ok) return { type: "error", reason: result.reason };
      await persist({ flavor: message.flavor });
      const windows = await browser.windows.getAll();
      return {
        type: "ack",
        request: message.request ?? null,
        flavor: message.flavor,
        accent: state.accent,
        colors: await appliedProbe(),
        windows: windows.length,
      };
    }
    case "get-state":
      return {
        type: "state",
        request: message.request ?? null,
        flavor: state.flavor,
        accent: state.accent,
        exclusions: state.exclusions,
        generation: push?.generation ?? null,
        revision: push?.revision ?? null,
        colors: await appliedProbe(),
      };
    // The terminal side compiles the collection's adapters and pushes the result here;
    // the extension owns the per-tab decision and the removal bookkeeping.
    case "inject-css": {
      push = {
        flavor: message.flavor,
        adapters: message.adapters ?? [],
        generic: message.generic ?? null,
        covered: message.covered ?? [],
        policy: message.policy ?? null,
        generation: message.generation ?? null,
        revision: message.revision ?? null,
        resynced: Boolean(message.resynced),
      };
      // The daemon's history was lost or the host just met this context: what is in the
      // tabs cannot be assumed to match the records, so every pass asks the page again.
      if (push.resynced) recovering = true;
      // Clear earlier errors first, so an orphan found by this sweep stays visible.
      clearError();
      const tabs = await applyAllTabs();
      return {
        type: "ack",
        request: message.request ?? null,
        flavor: message.flavor,
        tabs,
        styles: push.adapters.length,
        generic: Boolean(push.generic),
        resynced: push.resynced,
      };
    }
    case "set-exclusion": {
      const domain = String(message.domain ?? "").toLowerCase();
      if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return { type: "error", reason: `not a domain: ${message.domain}` };
      const exclusions = [...new Set([...state.exclusions, domain])].sort();
      await persist({ exclusions });
      return { type: "ack", request: message.request ?? null, exclusions, tabs: await applyAllTabs() };
    }
    case "remove-exclusion": {
      const exclusions = state.exclusions.filter((entry) => entry !== String(message.domain ?? "").toLowerCase());
      await persist({ exclusions });
      return { type: "ack", request: message.request ?? null, exclusions, tabs: await applyAllTabs() };
    }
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
    case "status":
      return { type: "status", request: message.request ?? null, report: await statusReport() };
    default:
      return { type: "error", request: message.request ?? null, reason: `unknown message type ${String(message.type)}` };
  }
};

const connect = () => {
  try {
    port = browser.runtime.connectNative(HOST);
  } catch (error) {
    // The host can be unspawnable for a moment — the manifest is being rewritten
    // by the installer, the runtime directory is not there yet — so retry with the
    // same capped backoff instead of leaving the browser unthemed until a restart.
    port = null;
    setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 15000);
    return;
  }
  reconnects += 1;
  port.onMessage.addListener((message) => {
    reconnectDelay = 1000;
    // The host answers a css-for on the same port, so a reply to our own call is settled
    // here and never echoed back.
    if (message?.request && pendingCalls.has(message.request)) {
      const settle = pendingCalls.get(message.request);
      pendingCalls.delete(message.request);
      settle(message);
      return;
    }
    // The host marks every request with its own id, and a reply it did not ask for is read as
    // an unsolicited message — which would make two processes answer each other's answers. So
    // a message without a request id is recorded and never answered.
    if (!message?.request) {
      note(`unsolicited message of type ${String(message?.type)}`, "the native host");
      return;
    }
    Promise.resolve(handle(message))
      .then((reply) => port?.postMessage(reply))
      .catch((error) => {
        note(error, `handling ${String(message?.type)}`);
        port?.postMessage({ type: "error", reason: String(error?.message ?? error), request: message?.request ?? null });
      });
  });
  // The host answers a hello with the compiled stylesheets, so a browser restart
  // restores the websites too, not only the browser colours.
  port.postMessage({ type: "hello", flavor: state.flavor, exclusions: state.exclusions });
  port.onDisconnect.addListener(() => {
    port = null;
    // The browser may start before the terminal host has a socket; retry with a
    // capped backoff instead of giving up on the first failure.
    setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, 15000);
  });
};

// --- lifecycle -----------------------------------------------------------------
// A document that is loading is a document whose sheet is gone with the old one, so the
// record goes with it; the pass itself is debounced, which is what keeps a page that
// loads in one burst from being walked twice.
browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading") {
    records.delete(tabId);
    browser.storage.session.remove(sheetKey(tabId)).catch((error) => note(error, "forgetting a navigated sheet"));
  }
  if (!push || changeInfo.status !== "complete") return;
  schedule(tabId).catch((error) => note(error, `tab ${tabId} after a navigation`));
});
browser.tabs.onRemoved.addListener((tabId) => {
  records.delete(tabId);
  inserts.delete(tabId);
  browser.storage.session.remove(sheetKey(tabId)).catch((error) => note(error, "forgetting a closed tab"));
});

// Firefox keeps a non-persistent background alive while a native messaging port is open
// (ext-backgroundPage.js, reason "nativeapp"), but it can still be suspended: an update,
// a disable/enable, a crash. Either event means this context's records describe a page
// state it did not create, so it re-derives them from the tabs.
browser.runtime.onStartup.addListener(() => {
  records.clear();
  recovering = true;
});
// A permission granted (the status page's opt-in) or revoked changes which tabs may be
// painted at all, so the answer is not cached and every tab is re-decided.
browser.permissions.onAdded.addListener(() => {
  permissionCache.clear();
  applyAllTabs().catch((error) => note(error, "repainting after a permission was granted"));
});
browser.permissions.onRemoved.addListener(() => {
  permissionCache.clear();
  applyAllTabs().catch((error) => note(error, "repainting after a permission was removed"));
});
browser.runtime.onInstalled.addListener(() => {
  records.clear();
  recovering = true;
});

browser.action.onClicked.addListener(() => {
  browser.tabs.create({ url: browser.runtime.getURL("status.html") }).catch((error) => note(error, "opening the status page"));
});

// The status page asks the background for the same report the debug hook returns; it is
// an extension page, so it never travels the native port.
browser.runtime.onMessage.addListener((message) => {
  if (message?.type !== "status") return undefined;
  return statusReport().then((report) => ({ type: "status", request: null, report }));
});

// Persistent state: reopening Firefox keeps the last flavor without a new command.
load().then(async () => {
  await applyTheme(state.flavor);
  connect();
});
