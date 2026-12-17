// The acceptance gate of the distribution: a clean Chromium profile loads the
// real Stylus extension (pinned release, checksum verified), installs
// dist/catppuccin.user.css through the extension's own installer page, the theme
// is measured on live websites, the flavor is changed in the extension's Configure
// dialog, and both survive a browser restart. --backup imports
// dist/stylus-backup.json through the manager instead of the installer page.
//
//   node tools/verify-install.mjs [--backup] [--experimental] [--stylus <dir>]
//        [--keep] [--only tiktok.com] [--window 1280x1000] [--update-version 1.0.1]
//
// --backup imports the Stylus export instead of installing the artifact.
// `--experimental` verifies the *other* distribution channel: it installs
// `experimental/catppuccin-experimental.user.css` from the experimental path,
// asserts the installed style updates from that path and not from the release one,
// measures a page an experimental adapter scopes to, and runs the same
// update/restart cycle. The two channels must never share a path
// (docs/design/decisions/0013-experimental-distribution.md).
//
// Evidence: docs/evidence/install/<mode>-report.json, its screenshots, and the
// extension's own export (stylus-export.json) for the --url run.
//
// Needs: network access (the Stylus release and the verified websites), chromium
// on PATH (CHROME), unzip for the release archive. The extension runs from the
// cache directory; the browser profile is a temporary directory that the tool
// deletes unless --keep is passed.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { realpathSync } from "node:fs";
import { connect, delay } from "./lib/cdp.mjs";
import { EXPERIMENTAL_DIR, REPO_URL, RAW_EXPERIMENTAL_URL, RAW_URL, VERSION } from "../build/build.mjs";

const ROOT = join(import.meta.dirname, "..");
const DIST = join(ROOT, "dist");
const EVIDENCE = join(ROOT, "docs", "evidence", "install");
const CACHE = join(ROOT, ".cache", "stylus");

const STYLUS = {
  version: "2.4.19",
  file: "stylus-chrome-mv3-v2.4.19-id.zip",
  url: "https://github.com/openstyles/stylus/releases/download/v2.4.19/stylus-chrome-mv3-v2.4.19-id.zip",
  // Pinned so the gate cannot install a different build than the one verified
  // here; bump together with the version when re-verifying.
  sha256: "5fa0e9ea2e499f8afb5da279d4be4c4bf0d6c4d484d8b3be3c7b4ff3341c534b",
};

// The websites this gate measures, with the way each one signals that its app has
// rendered. Both are reachable from this environment (docs/audit/risk-register.md).
const SITES = [
  { slug: "tiktok.com", url: "https://www.tiktok.com/", wait: '[data-e2e="recommend-list-item-container"]', dismiss: "Skip", minElements: 200 },
  { slug: "senglish.net", url: "https://senglish.net/", wait: null, dismiss: null, minElements: 100 },
];
// The experimental channel is verified on a host an experimental adapter scopes
// to; facebook.com renders a public log-in page (docs/evidence/facebook.com/).
// The assertions there are deliberately weaker — "the style applies and the
// square engine reaches the page", not "the page wears a measured theme", which
// no experimental adapter claims.
const EXPERIMENTAL_SITES = [{ slug: "facebook.com", url: "https://www.facebook.com/", wait: null, dismiss: null, minElements: 100 }];

const rest = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = rest.indexOf(name);
  return i === -1 ? fallback : rest[i + 1];
};
const flag = (name) => rest.includes(name);
if (flag("--experimental") && flag("--backup")) {
  console.error("--experimental and --backup are separate runs: the backup is the release set's export");
  process.exit(2);
}
// The channel under test: the release set (`dist/`) or the experimental one.
const CHANNEL = flag("--experimental") ? "experimental" : "stable";
const CHANNEL_DIR = CHANNEL === "experimental" ? EXPERIMENTAL_DIR : DIST;
const ARTIFACT = CHANNEL === "experimental" ? "catppuccin-experimental.user.css" : "catppuccin.user.css";
const STYLE_NAME = CHANNEL === "experimental" ? "Catppuccin for the Web (experimental)" : "Catppuccin for the Web";
const RAW_CHANNEL = CHANNEL === "experimental" ? RAW_EXPERIMENTAL_URL : RAW_URL;
const MODE = CHANNEL === "experimental" ? "experimental" : flag("--backup") ? "backup" : "url";
const SITES_FOR_CHANNEL = CHANNEL === "experimental" ? EXPERIMENTAL_SITES : SITES;
const WINDOW = arg("--window", "1280x1000");
const ONLY = arg("--only", "");
const KEEP = flag("--keep");
const UPDATE_VERSION = arg("--update-version", bump(VERSION));

function bump(version) {
  const [major, minor, patch] = version.split(".").map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

const failures = [];
const fail = (step, message) => failures.push(`${step}: ${message}`);
const notes = [];
const steps = [];

const screenshotDir = join(EVIDENCE, MODE);
await mkdir(screenshotDir, { recursive: true });

// --- the extension -----------------------------------------------------------

async function stylusDir() {
  const given = arg("--stylus", "");
  if (given) return given;
  const dir = join(CACHE, STYLUS.version);
  const manifest = join(dir, "manifest.json");
  if (await readFile(manifest, "utf8").catch(() => null)) return dir;

  const zip = join(CACHE, STYLUS.file);
  if (!(await readFile(zip).catch(() => null))) {
    await mkdir(CACHE, { recursive: true });
    const response = await fetch(STYLUS.url);
    if (!response.ok) throw new Error(`${STYLUS.url} answered HTTP ${response.status}`);
    await writeFile(zip, Buffer.from(await response.arrayBuffer()));
  }
  const digest = createHash("sha256").update(await readFile(zip)).digest("hex");
  if (digest !== STYLUS.sha256) throw new Error(`${STYLUS.file} sha256 ${digest} does not match the pinned ${STYLUS.sha256}`);
  await mkdir(dir, { recursive: true });
  execFileSync("unzip", ["-q", "-o", zip, "-d", dir], { stdio: ["ignore", "ignore", "inherit"] });
  return dir;
}

// --- a static server for dist/ and the update copy ---------------------------

const TYPES = { ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".less": "text/plain; charset=utf-8", ".png": "image/png", ".txt": "text/plain; charset=utf-8" };

const serve = async (roots) => {
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const root = roots.find((entry) => url.pathname === entry.prefix || url.pathname.startsWith(`${entry.prefix}/`));
    const relative = root ? url.pathname.slice(root.prefix.length).replace(/^\/+/, "") : null;
    const file = relative && root ? join(root.dir, normalize(relative)) : null;
    const body = file ? await readFile(file).catch(() => null) : null;
    if (!body) {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("not found\n");
      return;
    }
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
    response.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
};

// --- browser helpers ---------------------------------------------------------

const palette = Object.fromEntries(
  [...(await readFile(join(ROOT, "src", "lib", "palette.less"), "utf8")).matchAll(/@(latte|frappe|macchiato|mocha):\s*\{([^}]*)\}/g)].map(([, flavor, block]) => [
    flavor,
    Object.fromEntries([...block.matchAll(/@([\w]+):\s*(#[0-9a-f]{6})/g)].map(([, name, hex]) => [name, hex.toLowerCase()])),
  ]),
);

const probe = () => {
  const root = document.documentElement;
  const cs = (el, prop) => (el ? getComputedStyle(el).getPropertyValue(prop).trim() : "");
  const all = [...document.querySelectorAll("body *")];
  const round = all.filter((el) => {
    const value = getComputedStyle(el).borderRadius;
    return value && value !== "0px" && value !== "0%";
  });
  const input = document.querySelector('input:not([type="hidden"]), textarea, [contenteditable="true"]');
  return {
    url: location.href,
    stylesheets: [...document.querySelectorAll("style")].filter((el) => el.dataset.catppuccin || /Catppuccin/i.test(el.textContent.slice(0, 400))).length,
    scheme: cs(root, "color-scheme"),
    updateProbe: cs(root, "--catppuccin-update-probe"),
    canvas: { html: cs(root, "background-color"), body: cs(document.body, "background-color"), ink: cs(document.body, "color") },
    tokens: { tuxPrimary: cs(root, "--tux-colorPrimary"), semiPrimary: cs(root, "--semi-color-primary"), background: cs(root, "--background") },
    elements: all.length,
    round: round.length,
    inputFont: (cs(input, "font-family") || "").slice(0, 40),
  };
};

const measureSite = async (chrome, site, label) => {
  const page = await chrome.newPage("about:blank");
  await page.navigate(site.url);
  const ready = await page.waitUntil(
    `document.body && document.body.querySelectorAll("*").length > ${site.minElements}${site.wait ? ` && !!document.querySelector(${JSON.stringify(site.wait)})` : ""}`,
    { timeout: 60000 },
  );
  if (!ready) {
    const state = await page.evaluate(() => ({ url: location.href, elements: document.body?.querySelectorAll("*").length ?? 0 }));
    notes.push(`${site.slug}: ${label} measured without the site's own selector (${JSON.stringify(state)})`);
  }
  if (site.dismiss) {
    await page
      .evaluateFn((text) => {
        const target = [...document.querySelectorAll("button, [role=button], a")].find((el) => el.textContent.trim() === text);
        target?.click();
      }, site.dismiss)
      .catch(() => {});
    await delay(800);
  }
  const data = await page.evaluateFn(probe);
  const shot = join(screenshotDir, `${site.slug}-${label}.png`);
  await page.screenshot(shot);
  return { page, data, screenshot: shot.replace(`${ROOT}/`, "") };
};

// --- run ---------------------------------------------------------------------

const extension = await stylusDir();
// Which extension the browser is running is asserted, never assumed: a branded
// Google Chrome shows chrome-extension:// targets of its own built-ins, and the
// gate used to accept the first one it saw as Stylus (Phase 23; reproduced here
// on Chrome 159). The id comes from the build itself — SHA-256 of the DER `key`
// in the manifest, the first 16 bytes written as the letters a–p — and from the
// path Chromium hashes when a build carries no key (`--stylus <dir>`).
const manifest = JSON.parse(await readFile(join(extension, "manifest.json"), "utf8"));
const extensionName = `${manifest.name} ${manifest.version}`;
const idFromBytes = (bytes) => [...bytes.subarray(0, 16)].map((byte) => String.fromCharCode(97 + (byte >> 4)) + String.fromCharCode(97 + (byte & 15))).join("");
const extensionId = manifest.key
  ? idFromBytes(createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest())
  : idFromBytes(createHash("sha256").update(realpathSync(extension)).digest());
const profile = await mkdtemp(join(tmpdir(), "catppuccin-profile-"));
const updateDir = await mkdtemp(join(tmpdir(), "catppuccin-updates-"));
const downloadDir = await mkdtemp(join(tmpdir(), "catppuccin-downloads-"));

// The update copy: same style, next version, one extra declaration the gate can
// read back from the page (`--catppuccin-update-probe`).
{
  const source = await readFile(join(CHANNEL_DIR, ARTIFACT), "utf8");
  const updated = source.replace(`@version      ${VERSION}`, `@version      ${UPDATE_VERSION}`);
  await writeFile(join(updateDir, ARTIFACT), `${updated}\nhtml {\n  --catppuccin-update-probe: 1 !important;\n}\n`);
}

// The channel's own directory is served at its published path, so a style that
// carries `experimental/…` URLs and one that carries `dist/…` URLs are exercised
// the way a reader would install them.
const server = await serve([
  { prefix: "/updates", dir: updateDir },
  { prefix: "", dir: CHANNEL_DIR },
]);

const launch = () =>
  connect({
    window: WINDOW,
    // Without --disable-extensions-except: branded Google Chrome compiles the
    // loading half of that pair out but honours the disabling half, which then
    // disables every extension, the loaded Stylus included.
    args: [`--user-data-dir=${profile}`, `--load-extension=${extension}`, "--lang=en-US"],
  });

// `--load-extension` is ignored by branded Google Chrome since 137 (the refusal
// sits under GOOGLE_CHROME_BRANDING), where `Extensions.loadUnpacked` is the
// route that loads the folder; on a build that honours the switch, the same call
// answers "Method not available." Both routes are tried, and the extension is
// then required as a live target of the derived id.
const attach = async (chrome) => {
  const { product } = await chrome.send("Browser.getVersion").catch(() => ({ product: "unknown" }));
  const exposed = (await chrome.targets()).filter(({ url }) => url.startsWith("chrome-extension://")).map(({ url }) => new URL(url).host);
  const loaded = await chrome.send("Extensions.loadUnpacked", { path: extension }).then(({ id }) => id).catch((error) => error.message);
  const origin = `chrome-extension://${extensionId}/`;
  let live = false;
  for (let attempt = 0; attempt < 60 && !live; attempt += 1) {
    live = (await chrome.targets()).some(({ url }) => url.startsWith(origin));
    if (!live) await delay(250);
  }
  if (!live) {
    fail(
      "extension",
      `${extensionName} (${extensionId}) is not running in ${product}: --load-extension is ignored by branded Google Chrome 137+, ` +
        `Extensions.loadUnpacked answered ${JSON.stringify(loaded)}, and the browser exposed ${exposed.join(", ") || "no extension target"}`,
    );
  }
  return {
    browser: product,
    source: extension,
    name: extensionName,
    id: extensionId,
    live,
    loadedVia: live ? (loaded === extensionId ? "Extensions.loadUnpacked" : "command line switch") : null,
    loadUnpacked: loaded,
    exposedBeforeLoad: exposed,
  };
};

const managerStyles = (page) =>
  page.evaluateFn(() =>
    [...document.querySelectorAll("#installed > .entry")].map((entry) => {
      const version = entry.querySelector('.style-info[data-type="version"]')?.textContent.trim() ?? "";
      const name = (entry.querySelector(".style-name-link")?.textContent ?? "").replace(version, "").trim();
      return {
      name,
      version,
      // The manager marks the state on the entry: `classList.toggle("enabled", style.enabled)`.
      enabled: entry.classList.contains("enabled"),
      updateOffered: !!entry.querySelector(".update") && !entry.querySelector(".update").hidden,
      updateNote: entry.querySelector(".update-note")?.textContent.trim() ?? "",
      id: entry.styleId ?? null,
      };
    }),
  );

let chrome = await launch();
steps.push({ step: "extension", detail: await attach(chrome) });
const id = extensionId;

const sites = SITES_FOR_CHANNEL.filter((site) => !ONLY || ONLY.split(",").includes(site.slug));
const before = {};
for (const site of sites) {
  before[site.slug] = await measureSite(chrome, site, "before");
  await before[site.slug].page.close();
}

// --- install -----------------------------------------------------------------

const installEntry = {
  mode: MODE,
  channel: CHANNEL,
  installUrl: null,
  artifact: CHANNEL === "experimental" ? `experimental/${ARTIFACT}` : MODE === "backup" ? "dist/stylus-backup.json" : `dist/${ARTIFACT}`,
};
{
  // The channel's own separation, observed on the file the extension installs:
  // one @-moz-document block per adapter of this set and no mention of the other
  // set's artifacts (build/check.mjs is the authority; this records it per run).
  const source = await readFile(join(CHANNEL_DIR, ARTIFACT), "utf8");
  const blocks = (source.match(/@-moz-document/g) ?? []).length;
  const updateUrl = source.match(/^@updateURL\s+(\S+)/m)?.[1] ?? "";
  installEntry.source = { blocks, updateUrl, channelRoot: `${RAW_CHANNEL}/` };
  if (!updateUrl.startsWith(`${RAW_CHANNEL}/`)) {
    fail("channel", `${installEntry.artifact} carries @updateURL ${updateUrl}, which is not the ${CHANNEL} path ${RAW_CHANNEL}/`);
  }
  // The other channel's *scopes* must not appear in this file: its metadata header
  // names the repository host (`github.com`) and its comments name sibling
  // adapters, so only a real `@-moz-document` scope counts.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const otherDir = CHANNEL === "experimental" ? DIST : EXPERIMENTAL_DIR;
  for (const file of (await readdir(otherDir)).filter((name) => name.endsWith(".user.less"))) {
    const slug = file.replace(".user.less", "");
    const meta = JSON.parse(await readFile(join(ROOT, "src", "sites", slug, "meta.json"), "utf8").catch(() => "null"));
    for (const scope of meta?.match ?? []) {
      if (code.includes(scope)) fail("channel", `${installEntry.artifact} carries ${slug}'s scope (${scope}), which belongs to the other channel`);
    }
  }
  if (!blocks) fail("channel", `${installEntry.artifact} carries no @-moz-document block`);
}
if (MODE === "url" || MODE === "experimental") {
  const url = `${server.origin}/${ARTIFACT}`;
  const page = await chrome.newPage(url);
  const landed = await page.waitUntil(`location.href.includes("install-usercss.html")`, { timeout: 20000 });
  if (!landed) {
    fail("install", `opening ${url} did not reach the Stylus installer page (got ${await page.evaluate(() => location.href)})`);
  } else {
    installEntry.installUrl = await page.evaluate(() => location.href);
    await page.waitUntil(`!![...document.querySelectorAll("button")].find((b) => /install style/i.test(b.textContent))`, { timeout: 20000 });
    // The metadata and the @var controls render together, but not in one frame.
    await page.waitUntil(`!!document.querySelector("select")`, { timeout: 15000 });
    const meta = await page.evaluateFn(() => ({
      name: document.querySelector(".meta-name")?.textContent.trim() ?? "",
      version: document.querySelector(".meta-version")?.textContent.trim() ?? "",
      author: document.querySelector(".meta-author")?.textContent.trim() ?? "",
      license: document.querySelector(".meta-license")?.textContent.trim() ?? "",
      vars: document.querySelectorAll("select").length,
    }));
    installEntry.metadata = meta;
    await page.screenshot(join(screenshotDir, "installer-page.png"));
    if (!meta.vars) fail("install", "the installer page rendered no configuration control");
    await page.evaluateFn(() => {
      const button = [...document.querySelectorAll("button")].find((b) => /install style/i.test(b.textContent));
      button.click();
      return button.textContent.trim();
    });
    await delay(1500);
    installEntry.url = await page.url();
    await page.close();
  }
} else {
  const page = await chrome.newPage(`chrome-extension://${id}/manage.html`);
  await page.waitUntil(`!!document.querySelector("#import")`, { timeout: 15000 });
  // The manager builds a throwaway <input type=file> when Import is pressed and
  // reads it in its change handler; setting the files through the protocol fires
  // that handler, so no file chooser (which headless has none of) is involved.
  await page.evaluateFn(() => document.querySelector("#import").click());
  await delay(800);
  const { root } = await page.call("DOM.getDocument", { depth: -1 });
  const { nodeId } = await page.call("DOM.querySelector", { nodeId: root.nodeId, selector: 'input[type="file"]' });
  if (!nodeId) fail("import", "pressing Import created no file input");
  await page.call("DOM.setFileInputFiles", { files: [join(DIST, "stylus-backup.json")], nodeId });
  await delay(4000);
  installEntry.importDialog = await page.evaluateFn(() => [...document.querySelectorAll("dialog, .message-box, #message-box")].map((node) => node.textContent.replace(/\s+/g, " ").trim()).join(" | ").slice(0, 400));
  await page.screenshot(join(screenshotDir, "import-report.png"));
  await page.evaluateFn(() => document.querySelector(".message-box button, dialog button, .message-box .close")?.click());
  await page.close();
}

// --- what the manager holds --------------------------------------------------

// The evidence file is written on every way out, including a run that cannot see the
// manager: a gate that fails before its report leaves only a stack trace, and remote CI
// (Phase 23) showed exactly that — an empty list turned into a `TypeError` and the
// recorded reason never reached the log.
const writeReport = async () =>
  writeFile(
    join(EVIDENCE, `${MODE}-report.json`),
    JSON.stringify(
      {
        mode: MODE,
        ranAt: new Date().toISOString().slice(0, 10),
        stylus: { version: STYLUS.version, sha256: STYLUS.sha256, source: STYLUS.url },
        channel: CHANNEL,
        artifact: { file: installEntry.artifact, version: VERSION, repo: REPO_URL, updateVersion: UPDATE_VERSION },
        sites: sites.map((site) => site.url),
        install: installEntry,
        steps,
        notes,
        failures,
      },
      null,
      2,
    ) + "\n",
  );
const stop = async () => {
  await chrome.close().catch(() => {});
  await server.close();
  if (KEEP) console.log(`profile kept at ${profile}`);
  else {
    for (const tree of [profile, updateDir, downloadDir]) await rm(tree, { recursive: true, force: true }).catch(() => {});
  }
};
// One way to report a failure, on every way out.
const reportFailure = () => {
  for (const note of notes) console.log(`  note: ${note}`);
  console.log(`install report: docs/evidence/install/${MODE}-report.json`);
  if (!failures.length) return false;
  console.error(`verify-install FAILED (${failures.length})`);
  for (const failure of failures) console.error(`  - ${failure}`);
  return true;
};

const manager = await chrome.newPage(`chrome-extension://${id}/manage.html`);
await manager.waitUntil(`!!document.querySelector("#installed")`, { timeout: 15000 });
await delay(1000);
const installed = await managerStyles(manager);
steps.push({ step: "installed", detail: installed });
if (!installed.length) {
  fail(MODE, "the manager lists no style after the install");
  // Record what the manager actually rendered, so a CI failure names its cause: the
  // installer page that was reached (or not), the manager's own markup, and a screenshot.
  steps.push({ step: "manager-html", detail: (await manager.evaluate(() => document.querySelector("#installed")?.outerHTML ?? "")).slice(0, 2000) });
  await manager.screenshot(join(screenshotDir, "manager-empty.png")).catch(() => {});
  await writeReport();
  await stop();
  reportFailure();
  process.exit(1);
}
if (MODE === "url" || MODE === "experimental") {
  // One artifact, one style — enabled, or it would not be applied at all. An empty list is
  // already recorded above; dereferencing it here used to turn a reported failure into a
  // `TypeError` that hid the reason (Phase 23 remote CI), so every assertion below is
  // guarded and the recorded failure is what the run reports.
  if (installed.length !== 1) fail(MODE, `the manager lists ${installed.length} styles for one installed artifact`);
  // Stylus renders a long style name with a soft hyphen (`&shy;`) at its wrap
  // point, so the comparison ignores those and zero-width characters.
  const plain = (text) => String(text).replace(/[\u00ad\u200b\u200c\u200d]/g, "").trim();
  const [first] = installed;
  installEntry.installedName = first?.name ?? "";
  if (first && !plain(first.name).includes(STYLE_NAME)) fail(MODE, `the installed style is ${plain(first.name)}, expected ${STYLE_NAME}`);
  if (installed.some((style) => !style.enabled)) fail(MODE, `an installed style is disabled: ${installed.filter((s) => !s.enabled).map((s) => s.name).join(", ")}`);
} else {
  // The backup ships the unified style on and the per-site styles off, so an
  // import cannot apply two styles to one website.
  const unifiedStyle = installed.filter((style) => style.enabled);
  if (unifiedStyle.length !== 1) fail(MODE, `${unifiedStyle.length} style(s) enabled by the import; exactly the unified one may be`);
  else if (unifiedStyle[0].name !== "Catppuccin for the Web") fail(MODE, `the import enabled ${unifiedStyle[0].name}`);
  notes.push(`the import created ${installed.length} styles: ${installed.map((s) => `${s.name}${s.enabled ? " (enabled)" : ""}`).join(", ")}`);
}
await manager.screenshot(join(screenshotDir, "manager.png"));

// The extension's own export is the ground truth for dist/stylus-backup.json; the
// experimental channel exports too much of the same shape to be a new signal, so
// the release run stays the one that records it.
if (MODE === "url") {
  await chrome.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDir });
  await manager.evaluateFn(() => document.querySelector("#export").click());
  for (let i = 0; i < 40; i += 1) {
    const files = await readdir(downloadDir).catch(() => []);
    const exported = files.find((file) => file.endsWith(".json"));
    if (exported) {
      await writeFile(join(EVIDENCE, "stylus-export.json"), await readFile(join(downloadDir, exported)));
      steps.push({ step: "export", detail: `the extension exported ${exported}` });
      break;
    }
    await delay(250);
  }
}

// --- the theme on live websites ---------------------------------------------

const after = {};
for (const site of sites) {
  const result = await measureSite(chrome, site, "after");
  after[site.slug] = result;
  const base = after[site.slug].data.canvas.body;
  if (result.data.elements < site.minElements) fail(site.slug, `the page holds ${result.data.elements} element(s)`);
  if (before[site.slug].data.canvas.body === base) fail(site.slug, "the extension did not change the canvas");
  if (before[site.slug].data.round > 0 && result.data.round >= before[site.slug].data.round) {
    fail(site.slug, `the round-element count did not fall (${before[site.slug].data.round} -> ${result.data.round})`);
  }
  if (!before[site.slug].data.round) {
    notes.push(`${site.slug}: the unthemed page had no radiused element, so the square switch is unmeasured there`);
  }
  if (CHANNEL === "stable") {
    // The measured sites of the release set are the ones the ports were verified
    // on, so the exact flavor colours are asserted there.
    const expected = palette.mocha.base;
    const wanted = `rgb(${[1, 3, 5].map((i) => Number.parseInt(expected.slice(i, i + 2), 16)).join(", ")})`;
    if (base !== wanted) fail(site.slug, `the canvas paints ${base}, mocha @base is ${wanted}`);
    if (result.data.scheme !== "dark") fail(site.slug, `color-scheme is ${result.data.scheme}, mocha is dark`);
    if (!result.data.inputFont) notes.push(`${site.slug}: no form control on the page, the shared font stack is unverified there`);
    else if (!result.data.inputFont.includes("Maple Mono")) fail(site.slug, `form controls do not use the shared stack: ${result.data.inputFont}`);
  } else {
    notes.push(`${site.slug}: mocha canvas ${base}, scheme ${result.data.scheme}, radiused elements ${before[site.slug].data.round} -> ${result.data.round} (the adapter was never measured on this page; only "the style applies" is asserted)`);
  }
  await result.page.close();
}
steps.push({ step: "apply", detail: Object.fromEntries(sites.map((site) => [site.slug, { before: before[site.slug].data, after: after[site.slug].data }])) });

// --- configure the flavor in the extension's dialog --------------------------

const configure = await chrome.newPage(`chrome-extension://${id}/manage.html`);
await configure.waitUntil(`!!document.querySelector("#installed > .entry")`, { timeout: 20000 });
await delay(800);
// The unified style is the one under test; a backup import also creates the
// per-site styles (disabled), and they come first in the manager's order.
// The name comparison strips `&shy;`/zero-width characters, exactly like the
// install check above: Stylus hyphenates a long style name.
const UNIFIED_ENTRY = `[...document.querySelectorAll("#installed > .entry")].find((entry) => (entry.querySelector(".style-name-link")?.textContent ?? "").replace(/[\\u00ad\\u200b\\u200c\\u200d]/g, "").includes(${JSON.stringify(STYLE_NAME)}))`;
const styleId = await configure.evaluate(`(${UNIFIED_ENTRY})?.styleId ?? null`);
if (!styleId) fail("configure", "the manager entry carries no style id");

// The Configure dialog is the gear on the style row: it renders one control per
// @var, so the flavor is picked the way a user picks it.
const openConfig = async () =>
  configure.evaluate(`(() => { const button = (${UNIFIED_ENTRY})?.querySelector(".configure-usercss"); if (!button) return false; button.click(); return true; })()`);
const pickFlavor = async (flavor) =>
  configure.evaluateFn((value) => {
    const selects = [...document.querySelectorAll("select")];
    const target = selects.find((select) => [...select.options].some((option) => option.value === value));
    if (!target) return { found: false, selects: selects.map((select) => [...select.options].map((option) => option.value)) };
    target.value = value;
    target.dispatchEvent(new Event("change", { bubbles: true }));
    return { found: true, id: target.id, value: target.value, options: [...target.options].map((option) => option.value) };
  }, flavor);

if (!(await openConfig())) fail("configure", "the style row has no Configure button");
await delay(800);
const flavorControl = await pickFlavor("latte");
if (!flavorControl.found) fail("configure", `no flavor control in the Configure dialog: ${JSON.stringify(flavorControl)}`);
await configure.screenshot(join(screenshotDir, "configure-latte.png"));
await configure.evaluateFn(() => {
  const dialog = document.querySelector(".message-box, #message-box, dialog, .config");
  const buttons = [...(dialog?.querySelectorAll("button") ?? document.querySelectorAll("button"))];
  const save = buttons.find((button) => /^save$/i.test(button.textContent.trim()));
  (save ?? buttons[0])?.click();
});
await delay(2000);

// Read the dialog back: the extension must hold the selection it was given.
await configure.navigate(`chrome-extension://${id}/manage.html`, { waitUntil: "#installed > .entry" });
await delay(800);
await openConfig();
await delay(800);
const persistedVar = await configure.evaluateFn(() => {
  const selects = [...document.querySelectorAll("select")];
  const target = selects.find((select) => [...select.options].some((option) => option.value === "latte"));
  return target ? target.value : null;
});
steps.push({ step: "configure", detail: { control: flavorControl, persistedValue: persistedVar } });
if (persistedVar !== "latte") fail("configure", `the Configure dialog shows "${persistedVar}" after saving latte`);
await configure.screenshot(join(screenshotDir, "configure-persisted.png"));
await configure.close();

// --- the flavor applied, and survives a restart ------------------------------

const checkFlavor = async (chrome_, label) => {
  const results = {};
  for (const site of sites) {
    const result = await measureSite(chrome_, site, label);
    results[site.slug] = result.data;
    if (CHANNEL === "stable") {
      const expected = palette.latte.base;
      const wanted = `rgb(${[1, 3, 5].map((i) => Number.parseInt(expected.slice(i, i + 2), 16)).join(", ")})`;
      if (result.data.canvas.body !== wanted) fail(site.slug, `${label}: the canvas paints ${result.data.canvas.body}, latte @base is ${wanted}`);
      if (result.data.scheme !== "light") fail(site.slug, `${label}: color-scheme is ${result.data.scheme}, latte is light`);
    } else if (after[site.slug] && result.data.canvas.body === after[site.slug].data.canvas.body) {
      // The pages of this channel were never measured, so the flavor is asserted
      // as "latte changed what mocha painted", not as one exact colour.
      fail(site.slug, `${label}: the canvas is unchanged from mocha (${result.data.canvas.body}); the flavor selection did not reach the page`);
    }
    await result.page.close();
  }
  return results;
};
const latte = await checkFlavor(chrome, "latte");
steps.push({ step: "reconfigure", detail: latte });

await chrome.close();
chrome = await launch();
steps.push({ step: "extension-after-restart", detail: await attach(chrome) });
const persisted = await checkFlavor(chrome, "persisted-latte");
steps.push({ step: "persistence", detail: persisted });

// --- update behaviour --------------------------------------------------------

const updates = await chrome.newPage(`chrome-extension://${id}/manage.html`);
await updates.waitUntil(`!!document.querySelector("#installed > .entry")`, { timeout: 20000 });
const editAfter = await chrome.newPage(`chrome-extension://${id}/edit.html?id=${styleId}`);
await editAfter.waitUntil(`!!document.querySelector("#ss-update-url")`, { timeout: 20000 });
await delay(1500);
const updateUrlField = await editAfter.evaluateFn((value) => {
  const input = document.querySelector("#ss-update-url");
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  const updatable = document.querySelector("#ss-updatable");
  if (updatable && !updatable.checked) updatable.click();
  return { value: input.value, updatable: updatable?.checked ?? null };
}, `${server.origin}/updates/${ARTIFACT}`);
await editAfter.evaluateFn(() => document.querySelector("#save").click());
await delay(2500);
await editAfter.close();
steps.push({ step: "update-url", detail: updateUrlField });

const clickCheck = (selector) =>
  updates.evaluateFn((sel) => {
    const button = document.querySelector(sel);
    if (!button) return false;
    button.click();
    return true;
  }, selector);
const updateOffered = `(() => { const link = (${UNIFIED_ENTRY})?.querySelector(".update"); return !!link && !link.hidden; })()`;
await clickCheck("#check-all-updates");
let offered = await updates.waitUntil(updateOffered, { timeout: 12000 });
if (!offered) {
  // A second check can be refused as "checked recently"; the manager's force
  // button skips that cache.
  await clickCheck("#check-all-updates-force");
  offered = await updates.waitUntil(updateOffered, { timeout: 20000 });
}
await updates.screenshot(join(screenshotDir, "update-available.png"));
const beforeApply = await managerStyles(updates);
steps.push({ step: "update-check", detail: { offered, styles: beforeApply } });

if (offered) {
  // Apply through the style row's own update link (the manager's "apply all"
  // button is only rendered with the update-all dialog); then wait for the
  // version the manager reports to become the served one.
  await updates.evaluate(`(() => {
    const link = (${UNIFIED_ENTRY})?.querySelector(".update");
    if (link) link.click();
    else document.querySelector("#apply-all-updates")?.click();
    return true;
  })()`);
  // The proof that the update landed is the served page: the copy the gate
  // publishes declares `--catppuccin-update-probe: 1`, which the 1.0.0 artifact
  // does not. The manager may need a reload before it re-reads the version.
  const site = sites[0];
  let updated = null;
  let lastProbe = null;
  for (let attempt = 0; attempt < 6 && !updated; attempt += 1) {
    const result = await measureSite(chrome, site, "updated");
    lastProbe = result.data.updateProbe;
    if (result.data.updateProbe === "1") updated = result;
    else {
      await result.page.close();
      await delay(3000);
    }
  }
  if (!updated) fail("update", `${site.slug} never carried the ${UPDATE_VERSION} declaration (--catppuccin-update-probe stayed "${lastProbe}")`);
  else await updated.page.close();
  await updates.navigate(`chrome-extension://${id}/manage.html`, { waitUntil: "#installed > .entry" });
  await delay(1200);
  const appliedList = await managerStyles(updates);
  const unifiedStyle = appliedList.find((style) => style.name.includes(STYLE_NAME)) ?? appliedList[0];
  steps.push({ step: "update-apply", detail: { styles: appliedList } });
  // The proof is the served page above: `--catppuccin-update-probe` comes from the
  // copy the gate publishes and does not exist in the installed version. Stylus
  // keeps displaying the version the style was installed with until the next
  // install, which is recorded here instead of asserted.
  if (unifiedStyle?.version !== UPDATE_VERSION) {
    notes.push(
      `after the update the manager still shows ${unifiedStyle?.name} at version ${unifiedStyle?.version} while the served page carries the ${UPDATE_VERSION} code (--catppuccin-update-probe = ${updated?.data.updateProbe})`,
    );
  }
  steps.push({
    step: "update-verified",
    detail: { servedVersion: UPDATE_VERSION, probe: updated?.data.updateProbe ?? null, managerVersion: unifiedStyle?.version ?? null },
  });
} else {
  notes.push("the update check offered nothing within 30s; the update path is unverified in this run");
  fail("update", "no update was offered for the local update copy");
}

await updates.close();
await chrome.close();
await server.close();

// --- evidence ----------------------------------------------------------------

await writeReport();
// `chrome` and `server` are already closed here; stop() tolerates being called twice and
// removes the trees this run made.
await chrome.close().catch(() => {});
await server.close();
if (KEEP) console.log(`profile kept at ${profile}`);
else for (const tree of [profile, updateDir, downloadDir]) await rm(tree, { recursive: true, force: true }).catch(() => {});
if (reportFailure()) process.exit(1);
console.log(`verify-install OK — ${MODE} install of ${VERSION} (${CHANNEL} channel, ${installEntry.artifact}), ${sites.length} website(s), update from its own path, flavor change + restart verified`);
