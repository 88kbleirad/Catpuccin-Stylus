// Live verification for an adapter whose site renders its DOM with JavaScript
// (TikTok, X). tools/verify-live.mjs snapshots the HTML a plain fetch returns,
// which for those sites is an empty shell and verifies nothing; this tool drives
// headless Chromium over CDP, lets the app render on its real origin, injects the
// compiled artifact the way Stylus does, and measures both states.
//
//   node tools/verify-live-rendered.mjs <slug> <url> [--flavor mocha,latte]
//        [--accent blue,mauve] [--switches 1,0] [--window 1280x1000]
//        [--wait <selector>] [--dismiss <button text>] [--label <prefix>]
//        [--user-agent <string>] [--min-elements <n>]
//
// The artifact is compiled for every combination of --flavor × --accent ×
// --switches (defaults: the adapter's own). What is asserted per variant: the
// custom properties the artifact declares with a hex value take over the site's
// own value (read on `:root`, falling back to `<body>`), a text input carries the
// shared font stack exactly when the typography switch is on (skipped for a
// rich-text editor, which the typography policy leaves alone), the
// radiused-element count falls when the artifact squares, nothing collapses and
// the page does not resize beyond the tolerance.
// Everything else (canvas colours, color-scheme, the survivors) is recorded in
// docs/evidence/<slug>/live-rendered.json and one screenshot per variant.
//
// The unthemed reading is taken on the same page load as the themed one, after
// the rendered element count stops moving: a lazy-loading page (YouTube's watch
// page) or a virtualised feed (TikTok) differs between two loads by more than a
// theme can move, so a cross-load comparison measured the site's own churn.
// `--user-agent` sets the agent the site sees (x.com refuses the headless one),
// `--min-elements` lowers the "this page rendered" threshold for a page that is
// legitimately sparse (a consent interstitial, a deprecation notice).
//
// Needs: chromium on PATH (override with CHROME), network access to the site.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import postcss from "postcss";
import { build } from "../build/build.mjs";
import { connect, delay } from "./lib/cdp.mjs";
import { selectionsFromArtifact, compileArtifact, unwrapDocument } from "./lib/adapter.mjs";

const ROOT = join(import.meta.dirname, "..");
const CHROME = process.env.CHROME ?? "chromium";
const [slug, url, ...rest] = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = rest.indexOf(name);
  return i === -1 ? fallback : rest[i + 1];
};
const WINDOW = arg("--window", "1280x1000");
const DISMISS = arg("--dismiss", "");
const READY_TIMEOUT = Number(arg("--ready-timeout", "60")) * 1000;
const list = (name) => (arg(name, "") || "").split(",").map((v) => v.trim()).filter(Boolean);

if (!slug || !url) {
  console.error("usage: node tools/verify-live-rendered.mjs <slug> <url> [--flavor a,b] [--accent x,y] [--switches 1,0] [--wait <selector>] [--dismiss <text>] [--label <prefix>]");
  process.exit(2);
}

const failures = [];
const fail = (scope, message) => failures.push(`${scope}: ${message}`);
const notes = [];
const normalize = (value) => value.toLowerCase().replace(/\s+/g, " ").trim();

// --- the artifact ------------------------------------------------------------

const built = await build({ only: [slug] });
const adapter = built.find((entry) => entry.slug === slug);
if (!adapter) {
  console.error(`verify-live-rendered FAILED (1)\n  - ${slug} is not an adapter under src/sites/`);
  process.exit(1);
}
const defaults = selectionsFromArtifact(adapter.file);

async function compileCss(selections) {
  return unwrapDocument(await compileArtifact(adapter.file, selections));
}

// The custom properties the artifact states as a hex colour or as the number 0:
// those are the ones whose computed value is compared as text (Chromium returns
// a hex custom property verbatim, whereas it re-serialises other colour syntaxes).
// Computed per variant, because a token behind a switch is not declared when the
// switch is off. A token may be declared for several selectors with different
// values — a port keeps the site's own component-scoped overrides (Gemini's
// composer redeclares `--mat-form-field-filled-container-color`) — so the map holds
// every distinct value in source order and the assertion accepts any of them: the
// element the probe reads can only see a declaration that matches it.
function tokensOf(css) {
  const declared = {};
  postcss.parse(css).walkDecls((decl) => {
    const value = decl.value.trim();
    if (!decl.prop.startsWith("--") || !/^(#[0-9a-f]{3,8}|0)$/i.test(value)) return;
    const values = (declared[decl.prop] ??= []);
    if (!values.includes(value)) values.push(value);
  });
  return declared;
}

const flavors = list("--flavor").length ? list("--flavor") : [defaults.flavor];
const accents = list("--accent").length ? list("--accent") : [defaults.accentColor];
const switches = list("--switches").length ? list("--switches") : ["1"];
const switchNames = ["squareUI", "typography"];
// One adapter may be measured on several pages (`--label watch`); the label prefix
// keeps the report's variants from overwriting each other, and every record names
// the page it measured.
const LABEL = arg("--label", "");
const labelPrefix = LABEL ? `${LABEL}-` : "";

const variants = [];
for (const flavor of flavors) {
  for (const accent of accents) {
    for (const state of switches) {
      const selections = { ...defaults, flavor, accentColor: accent };
      for (const name of switchNames) selections[name] = state;
      variants.push({ label: `${labelPrefix}${flavor}-${accent}-sw${state}`, selections });
    }
  }
}

// --- CDP ---------------------------------------------------------------------

const windowSize = WINDOW.split("x").map(Number);
const chrome = await connect({ window: WINDOW });
const page = await chrome.newPage("about:blank");
// A site that refuses the browser's own user agent (x.com answers the headless
// Chromium UA with HTTP 403 and the real desktop one with 200) is measurable by
// naming the agent, the same way the audit's reachability probe does it.
const USER_AGENT = arg("--user-agent", "");
if (USER_AGENT) await page.call("Network.setUserAgentOverride", { userAgent: USER_AGENT });
await page.call("Emulation.setDeviceMetricsOverride", {
  width: windowSize[0],
  height: windowSize[1],
  deviceScaleFactor: 1,
  mobile: false,
});
const evaluate = page.evaluate;
const evaluateFn = page.evaluateFn;

const probe = (tokens) => {
  const root = document.documentElement;
  const cs = (el, prop) => (el ? getComputedStyle(el).getPropertyValue(prop).trim() : "");
  const radius = (el) => (el ? getComputedStyle(el).borderRadius : "");
  const all = [...document.querySelectorAll("body *")];
  const round = all.filter((el) => {
    const value = getComputedStyle(el).borderRadius;
    return value && value !== "0px" && value !== "0%";
  });
  // Textual controls only: a form control that cannot show text (a file, checkbox,
  // radio or button input, which YouTube hides on its search box) keeps the UA's
  // own font by policy, and sampling one made the stack assertion meaningless.
  // `monoSurface` records whether the sampled element is one the typography engine
  // actually targets: a rich-text editor (`[contenteditable]` outside `pre`/`code`)
  // is deliberately outside the policy (src/lib/typography.less), so the stack
  // assertion is skipped for it instead of failing on a rule the collection never
  // makes (Gemini's composer is such an editor and has no `input`/`textarea`).
  const MONO = 'textarea, input[type="text"], input[type="search"], input[type="email"], input[type="password"], input[type="url"], input[type="tel"], input[type="number"], input:not([type]), code, pre, kbd, samp';
  const input = document.querySelector(`${MONO}, [contenteditable="true"]`);
  const button = document.querySelector("button");
  return {
    url: location.href,
    scheme: cs(root, "color-scheme"),
    canvas: { html: cs(root, "background-color"), body: cs(document.body, "background-color"), ink: cs(document.body, "color") },
    // `:root` first, then `<body>`: a site may declare its token layer on the body
    // (Gemini declares `--gem-sys-color--*` there, so a root-only read measured
    // nothing and the takeover assertion was vacuous), and `getComputedStyle`
    // returns an inherited value on either element.
    tokens: Object.fromEntries(tokens.map((name) => [name, cs(root, name) || cs(document.body, name)])),
    counts: {
      elements: all.length,
      round: round.length,
      pillOrCircle: all.filter((el) => {
        const value = getComputedStyle(el).borderRadius;
        return value === "50%" || Number.parseFloat(value) >= 99;
      }).length,
      // Elements the site itself hides (display: none) are 0x0 as well, so they
      // are excluded; what is left is a layout that lost its box.
      collapsed: all.filter((el) => {
        const box = el.getBoundingClientRect();
        return getComputedStyle(el).display !== "none" && box.width === 0 && box.height === 0;
      }).length,
      visible: all.filter((el) => {
        const box = el.getBoundingClientRect();
        return box.width > 0 && box.height > 0;
      }).length,
      roundSample: round.slice(0, 8).map((el) => `${el.tagName}.${String(el.className).slice(0, 32)} ${getComputedStyle(el).borderRadius}`),
    },
    // The page height has to come from the element that actually scrolls: on
    // YouTube and TikTok `document.body` is not the scroller (its scrollHeight was
    // 0 and one viewport respectively), so a `document.body.scrollHeight` reading
    // made the height comparison vacuous — batch 3 fixed it. The measured element
    // and the deepest inner scroller are recorded so the number can be judged.
    layout: (() => {
      const scroller = document.scrollingElement ?? root;
      const inner = [...document.querySelectorAll("body *")]
        .map((el) => ({ el, style: getComputedStyle(el) }))
        .filter(({ el, style }) => /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1)
        .map(({ el }) => ({ tag: el.tagName.toLowerCase(), id: el.id, className: String(el.className).slice(0, 40), scrollHeight: el.scrollHeight }))
        .sort((a, b) => b.scrollHeight - a.scrollHeight);
      const height = Math.max(scroller.scrollHeight, document.documentElement.scrollHeight, document.body.scrollHeight);
      return {
        height,
        width: Math.max(scroller.scrollWidth, document.body.scrollWidth),
        element: scroller === document.documentElement ? "html" : scroller === document.body ? "body" : scroller.tagName.toLowerCase(),
        bodyHeight: document.body.scrollHeight,
        innerScroller: inner[0] ?? null,
      };
    })(),
    samples: {
      input: input ? { family: cs(input, "font-family"), radius: radius(input), tag: input.tagName.toLowerCase(), monoSurface: input.matches(MONO) } : null,
      button: button ? { radius: radius(button), color: cs(button, "color"), background: cs(button, "background-color") } : null,
    },
  };
};

const renderPage = async (waitSelector) => {
  await page.call("Page.navigate", { url });
  const deadline = Date.now() + READY_TIMEOUT;
  let state = null;
  while (Date.now() < deadline) {
    state = await evaluate(
      `({ url: location.href, title: document.title, ready: document.readyState, elements: document.body ? document.body.querySelectorAll("*").length : 0, hit: ${JSON.stringify(
        waitSelector,
      )} ? !!document.querySelector(${JSON.stringify(waitSelector)}) : null, text: document.body ? document.body.innerText.slice(0, 200) : "" })`,
    );
    // A single-page app keeps requests open, so readyState rarely reaches
    // "complete": the rendered element count is the signal, and --wait is an
    // extra one a redirect (TikTok sends / to /explore) can legitimately miss.
    if (state.elements > MIN_ELEMENTS && (!waitSelector || state.hit)) return;
    await delay(500);
  }
  if (state && state.elements > MIN_ELEMENTS) {
    notes.push(`${state.url} rendered ${state.elements} element(s) without ${waitSelector}; measured anyway`);
    return;
  }
  throw new Error(`the page did not render within ${READY_TIMEOUT / 1000}s (waited for ${waitSelector || `>${MIN_ELEMENTS} elements`}): ${JSON.stringify(state)}`);
};

// A lazy-loading page keeps growing after the first paint (YouTube's watch page
// loads its comments), so a height compared across two probes taken at different
// moments measures the loading, not the theme. Both probes wait for the rendered
// element count to hold still first.
const settlePage = async ({ seconds = 12, quiet = 1200 } = {}) => {
  const deadline = Date.now() + seconds * 1000;
  let previous = -1;
  let stableSince = Date.now();
  while (Date.now() < deadline) {
    const count = await evaluate("document.body ? document.body.querySelectorAll('*').length : 0");
    if (count === previous) {
      if (Date.now() - stableSince >= quiet) return count;
    } else {
      previous = count;
      stableSince = Date.now();
    }
    await delay(300);
  }
  return previous;
};

const dismissDialog = async (text) => {
  if (!text) return;
  try {
    await evaluateFn((label) => {
      const target = [...document.querySelectorAll("button, [role=button], a")].find((el) => el.textContent.trim() === label);
      target?.click();
    }, text);
    // A consent dialog can navigate the page (music.youtube.com leaves
    // consent.youtube.com and lands on the app), so wait for the document to
    // settle instead of probing mid-flight.
    let previous = -1;
    for (let i = 0; i < 20; i += 1) {
      await delay(400);
      const count = await evaluate("document.body ? document.body.querySelectorAll('*').length : 0");
      if (count === previous && count > 0) return;
      previous = count;
    }
  } catch {
    /* a site without the dialog is the normal case */
  }
};

const inject = (css) =>
  evaluateFn((content) => {
    const style = document.createElement("style");
    style.setAttribute("data-catppuccin", "verify-live-rendered");
    style.textContent = content;
    document.head.append(style);
  }, css);

const waitRendered = () => delay(1500);

// --- run ---------------------------------------------------------------------

const waitSelector = arg("--wait", "body *");
// A page that legitimately renders very few elements (a consent interstitial, a
// browser-deprecation notice) is measurable by naming its own threshold.
const MIN_ELEMENTS = Number(arg("--min-elements", "50"));
const evidenceDir = join(ROOT, "docs", "evidence", slug);
await mkdir(evidenceDir, { recursive: true });
const reportPath = join(evidenceDir, "live-rendered.json");

await renderPage(waitSelector === "body *" ? "" : waitSelector);
await dismissDialog(DISMISS);
await settlePage();

// Every variant is compiled up front so the unthemed probe reads the same token
// set the themed probes do (a token is only compared when both sides state it).
const compiled = new Map();
const tokenUnion = new Set();
for (const variant of variants) {
  const css = await compileCss(variant.selections);
  compiled.set(variant.label, css);
  for (const name of Object.keys(tokensOf(css))) tokenUnion.add(name);
}

// The unthemed page as the report records it, and as the token comparison reads it.
const beforeProbe = await evaluateFn(probe, [...tokenUnion]);
const records = {};

for (const variant of variants) {
  const css = compiled.get(variant.label);
  const declaredTokens = tokensOf(css);
  // Each variant reloads the page, and the unthemed reading is taken on *that*
  // load, right before the style goes in. On a virtualised feed (TikTok) or a
  // lazy-loading page (YouTube's comments) two loads differ by more elements than
  // the theme could ever move, so comparing across loads measured the site's own
  // churn — batch 3 folded this in, the same reason as the settle above.
  await renderPage(waitSelector === "body *" ? "" : waitSelector);
  await dismissDialog(DISMISS);
  await settlePage({ seconds: 8 });
  const before = await evaluateFn(probe, [...tokenUnion]);
  await inject(css);
  await waitRendered();
  await settlePage({ seconds: 8 });
  const data = await evaluateFn(probe, Object.keys(declaredTokens));
  // Tokens the artifact overwrites *and* the site already defines with another
  // value: comparing those proves the artifact wins the cascade, instead of only
  // adding a property the site never read.
  const takeover = Object.keys(declaredTokens).filter(
    (name) => before.tokens[name] && !declaredTokens[name].some((value) => normalize(before.tokens[name]) === normalize(value)),
  );
  const screenshot = join(evidenceDir, `live-rendered-${variant.label}.png`);
  await page.screenshot(screenshot);

  const squareDeclared = /border-radius: 0 !important/.test(css);
  const typographyDeclared = /font-family: "Maple Mono NF CN"/.test(css);
  const switched = Object.fromEntries(
    await Promise.all(takeover.map(async (name) => [name, declaredTokens[name].some((value) => normalize(data.tokens[name]) === normalize(value))])),
  );

  // A themed page must keep the site's boxes: a style that collapses content
  // (a mis-scoped `display` or an over-broad selector) shows up here.
  if (data.counts.visible < before.counts.visible * 0.9) {
    fail(variant.label, `visible elements drop ${before.counts.visible} -> ${data.counts.visible}`);
  }
  const delta = Math.abs(data.layout.height - before.layout.height) / Math.max(before.layout.height, 1);
  if (delta > 0.1) fail(variant.label, `page height moves ${(delta * 100).toFixed(1)}% (${before.layout.height} -> ${data.layout.height})`);
  for (const [name, yes] of Object.entries(switched)) {
    if (!yes) fail(variant.label, `${name} is "${data.tokens[name]}", the artifact declares ${declaredTokens[name].map((value) => `"${value}"`).join(" / ")}`);
  }
  if (squareDeclared && data.counts.round >= before.counts.round) {
    fail(variant.label, `the artifact declares a radius reset but the round-element count did not fall (${before.counts.round} -> ${data.counts.round})`);
  }
  // Half, not the exact number: a page re-rendered with the style in place can
  // still differ slightly (a feed item replacing another), which is noise.
  if (!squareDeclared && data.counts.round < before.counts.round * 0.5) {
    fail(variant.label, `the round-element count fell (${before.counts.round} -> ${data.counts.round}) with no radius reset declared`);
  }
  // Only asserted when the page has a textual control, exactly like
  // tools/verify-live.mjs: a page with none (a consent interstitial, a
  // deprecated-browser notice) cannot say anything about the font stack, and
  // failing it would be a false negative rather than a finding.
  if (!data.samples.input) {
    notes.push(`${variant.label}: no textual form control on the page, the shared font stack is unverified there`);
  } else if (!data.samples.input.monoSurface) {
    notes.push(
      `${variant.label}: the sampled control (<${data.samples.input.tag}>) is a rich-text editor, which the typography policy leaves alone; the shared stack is unverified there`,
    );
  } else if (typographyDeclared && !(data.samples.input.family ?? "").includes("Maple Mono")) {
    fail(variant.label, `form controls do not use the shared stack: ${data.samples.input.family}`);
  } else if (!typographyDeclared && (data.samples.input.family ?? "").includes("Maple Mono")) {
    fail(variant.label, `form controls still use the shared stack with the typography switch off: ${data.samples.input.family}`);
  }
  if (data.counts.round > 0) {
    const left = data.counts.round - before.counts.round;
    notes.push(`${variant.label}: ${data.counts.round} element(s) keep a radius (${left > 0 ? `+${left}` : left} against the unthemed page, circles: ${data.counts.pillOrCircle})`);
  }

  records[variant.label] = {
    url: data.url,
    selections: variant.selections,
    scheme: data.scheme,
    canvas: data.canvas,
    counts: {
      elements: data.counts.elements,
      roundBefore: before.counts.round,
      roundAfter: data.counts.round,
      collapsed: data.counts.collapsed,
      visible: data.counts.visible,
      roundSample: data.counts.roundSample,
    },
    layout: { heightBefore: before.layout.height, heightAfter: data.layout.height },
    // Per-variant unthemed reading (same load), so a token comparison is never
    // made against another render of the page.
    tokens: takeover.map((name) => ({
      name,
      before: before.tokens[name],
      after: data.tokens[name],
      declared: declaredTokens[name].length === 1 ? declaredTokens[name][0] : declaredTokens[name],
      tookOver: switched[name],
    })),
    samples: data.samples,
    squareDeclared,
    typographyDeclared,
    screenshot: screenshot.replace(`${ROOT}/`, ""),
  };
  console.log(
    `  ${variant.label}: round ${before.counts.round} -> ${data.counts.round}, height ${before.layout.height} -> ${data.layout.height}, tokens taken over ${Object.values(switched).filter(Boolean).length}/${takeover.length}, screenshot ${records[variant.label].screenshot}`,
  );
}

await chrome.close();

const previous = await readFile(reportPath, "utf8").then(JSON.parse).catch(() => null);
// Invocations accumulate: `variants` merges by label, and every run keeps the
// unthemed page it measured, because a second invocation sees another render.
const run = {
  at: new Date().toISOString().slice(0, 10),
  window: WINDOW,
  waitSelector,
  dismiss: DISMISS,
  variants: variants.map((variant) => variant.label),
  notes: [...new Set(notes)],
  before: {
    url: beforeProbe.url,
    scheme: beforeProbe.scheme,
    canvas: beforeProbe.canvas,
    counts: {
      elements: beforeProbe.counts.elements,
      round: beforeProbe.counts.round,
      pillOrCircle: beforeProbe.counts.pillOrCircle,
      collapsed: beforeProbe.counts.collapsed,
      visible: beforeProbe.counts.visible,
      roundSample: beforeProbe.counts.roundSample,
    },
    layout: beforeProbe.layout,
    samples: beforeProbe.samples,
  },
};
const report = {
  slug,
  url,
  fetchedAt: new Date().toISOString().slice(0, 10),
  runs: [...(previous?.runs ?? []), run],
  variants: { ...(previous?.variants ?? {}), ...records },
};
await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");

for (const note of notes) console.log(`  note: ${note}`);
console.log(`live report: docs/evidence/${slug}/live-rendered.json`);
if (failures.length) {
  console.error(`verify-live-rendered FAILED (${failures.length})`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`verify-live-rendered OK — ${slug} on ${url} (${variants.length} variant(s) over CDP)`);
