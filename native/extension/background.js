// Proof-of-concept background page: keeps the Catppuccin flavor in storage, holds
// one native-messaging port to the terminal host, and repaints the browser with
// browser.theme.update(). It never touches website content — the collection's
// UserCSS artifacts do that through the separately tested CSS engines.

const HOST = "catpuccin_stylus";
const DEFAULTS = { flavor: "mocha", accent: "mauve", exclusions: [] };

// One adapter per tab at a time, and the exact code string that was inserted, so
// a switch can remove precisely what it added instead of stacking stylesheets.
const injected = new Map();
let push = null;

let port = null;
let reconnectDelay = 1000;
let state = { ...DEFAULTS };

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

const appliedProbe = async () => {
  // getCurrent is per window; asking the focused window is what makes the
  // read-back match the pixels a screenshot shows.
  const window = await browser.windows.getLastFocused();
  const current = browser.theme.getCurrent(window.id);
  return Object.fromEntries(CATPPUCCIN_PROBE_KEYS.map((key) => [key, current?.colors?.[key] ?? null]));
};

const hostMatches = (domains, host) => (domains ?? []).some((domain) => host === domain || host.endsWith(`.${domain}`));

const codeFor = (tab) => {
  if (!push) return { reason: "no styles pushed yet" };
  let host;
  try {
    host = new URL(tab.url).hostname;
  } catch {
    return { reason: "not an http(s) tab" };
  }
  if (!/^https?:/.test(tab.url)) return { reason: "not an http(s) tab" };
  if (hostMatches(state.exclusions, host)) return { reason: "excluded" };
  const adapter = push.adapters.find((entry) => hostMatches(entry.domains, host));
  if (adapter) return { slug: adapter.slug, code: adapter.css, flavor: push.flavor };
  if (push.generic && hostMatches(push.generic.domains, host)) return { slug: "generic", code: push.generic.css, flavor: push.flavor, generic: true };
  return { reason: "no adapter and no generic fallback for this host" };
};

const clearTab = async (tabId) => {
  const current = injected.get(tabId);
  if (!current) return;
  injected.delete(tabId);
  await browser.tabs.removeCSS(tabId, { code: current.code, cssOrigin: "user" }).catch(() => {});
};

const applyToTab = async (tab) => {
  if (!tab.id) return { url: tab.url, reason: "tab has no id" };
  const wanted = codeFor(tab);
  const current = injected.get(tab.id);
  if (!wanted.code) {
    await clearTab(tab.id);
    return { url: tab.url, applied: null, reason: wanted.reason };
  }
  if (current && current.code === wanted.code) return { url: tab.url, applied: wanted.slug, flavor: wanted.flavor, reason: "already current" };
  // Replace: remove the previous sheet first so a site never carries two flavours.
  await clearTab(tab.id);
  await browser.tabs.insertCSS(tab.id, { code: wanted.code, cssOrigin: "user" });
  injected.set(tab.id, { slug: wanted.slug, code: wanted.code, flavor: wanted.flavor });
  return { url: tab.url, applied: wanted.slug, flavor: wanted.flavor, reloaded: false };
};

const applyAllTabs = async () => {
  const tabs = await browser.tabs.query({});
  const report = [];
  for (const tab of tabs) report.push(await applyToTab(tab));
  return report;
};

const applyTheme = async (flavor) => {
  if (!CATPPUCCIN_FLAVOR_NAMES.includes(flavor)) return { ok: false, reason: `unknown flavor ${flavor}` };
  const theme = catppuccinTheme(flavor, CATPPUCCIN_FLAVORS[flavor], state.accent);
  await browser.theme.update(theme);
  return { ok: true, theme };
};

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
        colors: await appliedProbe(),
      };
    // Test hooks, not used by the CLI: read the exact object the browser reports and
    // paint a supplied colour set to identify which surface each key controls.
    // The terminal side compiles the collection's adapters and pushes the result
    // here; the extension owns the per-tab decision and the removal bookkeeping.
    case "inject-css": {
      push = { flavor: message.flavor, adapters: message.adapters ?? [], generic: message.generic ?? null };
      return { type: "ack", request: message.request ?? null, flavor: message.flavor, tabs: await applyAllTabs(), styles: push.adapters.length, generic: !!push.generic };
    }
    case "debug-open-tab": {
      const tab = await browser.tabs.create({ url: message.url, active: false });
      return { type: "debug", request: message.request ?? null, tabId: tab.id, url: tab.url };
    }
    case "debug-activate-tab": {
      await browser.tabs.update(message.tabId, { active: true });
      return { type: "debug", request: message.request ?? null, tabId: message.tabId };
    }
    case "debug-eval": {
      const result = await browser.tabs.executeScript(message.tabId, { code: message.code });
      return { type: "debug", request: message.request ?? null, result };
    }
    case "debug-tab-state": {
      const tabs = await browser.tabs.query({});
      return {
        type: "debug",
        request: message.request ?? null,
        injected: [...injected.entries()].map(([tabId, value]) => ({ tabId, slug: value.slug, flavor: value.flavor, bytes: value.code.length })),
        tabs: tabs.map((tab) => ({ id: tab.id, url: tab.url })),
        exclusions: state.exclusions,
        granted: await browser.permissions.getAll(),
        declared: browser.runtime.getManifest().permissions,
      };
    }
    case "debug-state": {
      const window = await browser.windows.getLastFocused();
      return {
        type: "debug",
        request: message.request ?? null,
        focused: browser.theme.getCurrent(window.id) ?? null,
        all: browser.theme.getCurrent() ?? null,
      };
    }
    case "debug-apply": {
      const colors = message.colors ?? {};
      await browser.theme.update({ colors });
      return { type: "ack", request: message.request ?? null, colors: await appliedProbe() };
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
  port.onMessage.addListener((message) => {
    reconnectDelay = 1000;
    Promise.resolve(handle(message))
      .then((reply) => port?.postMessage(reply))
      .catch((error) => port?.postMessage({ type: "error", reason: String(error?.message ?? error), request: message?.request ?? null }));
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

// Navigation and new tabs: a tab that finishes loading after the push still gets
// the current flavour, without the terminal side having to know it exists.
browser.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (!push || changeInfo.status !== "complete") return;
  await clearTab(tabId).catch(() => {});
  await applyToTab(tab).catch(() => {});
});
browser.tabs.onRemoved.addListener((tabId) => {
  injected.delete(tabId);
});

// Persistent state: reopening Firefox keeps the last flavor without a new command.
load().then(async () => {
  await applyTheme(state.flavor);
  connect();
});
