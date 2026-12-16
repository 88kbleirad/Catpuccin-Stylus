#!/usr/bin/env node
// Phase 18 gate — the browser's own interface.
//
//   source "$POC_ROOT/env.sh"      # written by native/poc/run-firefox-go.sh
//   node native/poc/verify-chrome.mjs
//
// Four things are proved, in the order the phase brief asks for them:
//
//   1. the installer's lifecycle on a temporary HOME, driving the shipped binary:
//      discovery, dry run, refusal to overwrite what it did not write, a byte-for-byte
//      backup, idempotency, status, and a rollback that gives the profile back;
//   2. the sheet belongs to this collection, not to a second one: its font stack is the
//      stack src/lib/typography.less declares, and `chrome print` is the file the
//      repository ships;
//   3. measured in a real Firefox, before and after the install: the radius-token
//      inventory and the radii of the surfaces, the font of the chrome's text, and the
//      geometry, icons, focus and text metrics that must not move — with the control
//      that says why the sheet needs `!important` at all: the same declarations without
//      it lose to the browser's own rules, measured in the same build;
//   4. in the live browser the other gates use: the sheet is installed, the Theme API
//      still paints the chrome, and all four flavours switch with no restart while the
//      chrome stays square — the two things that must not fight each other.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checked, expect, expectTrue, note, onExit, ROOT, section, tempTree, track, waitFor } from "../../tools/native/lib/harness.mjs";
import { CHROME_READY, chromeScript, marionette } from "../../tools/native/lib/marionette.mjs";

const require = createRequire(import.meta.url);
const { flavors } = require("../shared/flavors.json");
const NAMES = Object.keys(flavors);

const POC_ROOT = process.env.POC_ROOT;
const FIREFOX = process.env.FIREFOX;
const DISPLAY = process.env.DISPLAY;
const MARIONETTE_PORT = Number(process.env.POC_MARIONETTE_PORT ?? 0);
for (const [name, value] of Object.entries({ POC_ROOT, FIREFOX, DISPLAY, POC_MARIONETTE_PORT: MARIONETTE_PORT })) {
  if (!value) {
    console.error(`this gate needs ${name}; source the runner's env.sh first (native/poc/run-firefox-go.sh)`);
    process.exit(2);
  }
}

const binary = join(POC_ROOT, "bin", "catpuccin-stylus");
const repoSheet = join(ROOT, "native", "go", "internal", "chrome", "userChrome.css");
const sheetBytes = readFileSync(repoSheet);
const sheetHash = createHash("sha256").update(sheetBytes).digest("hex");
const work = tempTree("catp18-chrome-");
const daemonSocket = join(process.env.XDG_RUNTIME_DIR ?? "", "catpuccin-stylus", "control.sock");

const run = (...args) => {
  const result = spawnSync(binary, args, { encoding: "utf8" });
  return { code: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
};
const parse = (text) => JSON.parse(text);
const text = (path) => readFileSync(path, "utf8");
const exists = (path) => {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
};

// --- 1. the installer's lifecycle ---------------------------------------------

section("the installer, on a temporary HOME");

const home = join(work, "lifecycle-home");
const firefoxDir = join(home, ".mozilla", "firefox");
const profiles = {
  default: join(firefoxDir, "aaaa.default"),
  work: join(firefoxDir, "bbbb.work"),
  enabled: join(firefoxDir, "cccc.enabled"),
  // Listed by profiles.ini, absent from the disk: discovery reports it, never invents it.
  absent: join(firefoxDir, "dddd.absent"),
};
for (const dir of [profiles.default, profiles.work, profiles.enabled]) mkdirSync(dir, { recursive: true });
mkdirSync(join(profiles.default, "chrome"), { recursive: true });
writeFileSync(join(profiles.default, "prefs.js"), "// Mozilla User Preferences\n");
writeFileSync(join(profiles.enabled, "prefs.js"), `user_pref("toolkit.legacyUserProfileCustomizations.stylesheets", true);\n`);
writeFileSync(
  join(firefoxDir, "profiles.ini"),
  `[Install4f96]\nDefault=${profiles.default.split("/").pop()}\nLocked=1\n\n[Profile0]\nName=default\nIsRelative=1\nPath=aaaa.default\nDefault=1\n\n[Profile1]\nName=work\nIsRelative=1\nPath=bbbb.work\n\n[Profile2]\nName=enabled\nIsRelative=1\nPath=cccc.enabled\n\n[Profile3]\nName=absent\nIsRelative=1\nPath=dddd.absent\n`,
);
// A userChrome.css this tool did not write, which must survive a refusal untouched.
const mine = ":root { --tab-border-radius: 4px; }\n/* mine */\n";
writeFileSync(join(profiles.default, "chrome", "userChrome.css"), mine);
const recordPath = join(profiles.default, "chrome", ".catppuccin-stylus.json");
const sheetPath = join(profiles.default, "chrome", "userChrome.css");
const userJSPath = join(profiles.default, "user.js");

{
  const entries = parse(run("chrome", "profiles", "--home", home, "--json").stdout);
  const listed = run("chrome", "profiles", "--home", home);
  expect("profiles lists them all", entries.length, 4);
  expect("profiles marks the default", entries.filter((entry) => entry.default).map((entry) => entry.name).join(), "default");
  expect("profiles resolves the path it read", entries.find((entry) => entry.name === "work").dir, profiles.work);
  expect("profiles reports what is not on disk", entries.filter((entry) => !entry.exists).map((entry) => entry.name).join(), "absent");
  expect("profiles prints it as missing", listed.stdout.includes("(missing)"), true);
  // The [Install…] section is not a profile: it must not appear in the list.
  expect("profiles ignores [Install…]", listed.stdout.includes("Install4f96"), false);
}

{
  const planned = run("chrome", "install", "--home", home, "--dry-run", "--json");
  const result = parse(planned.stdout);
  expect("the dry run names the action", result.action, "dry-run");
  expect("the dry run plans the backup", result.changes.map((change) => change.action).join(), "backup,write,create,write");
  expect("the dry run changed nothing", text(sheetPath), mine);
  expect("the dry run left no record", exists(recordPath), false);
  expect("the dry run left no user.js", exists(userJSPath), false);
}

{
  const refused = run("chrome", "install", "--home", home);
  expectTrue("install refuses a sheet it did not write", refused.code !== 0, refused.stderr.trim());
  expectTrue("the refusal says how to authorize it", refused.stderr.includes("--force"), refused.stderr.trim());
  expect("the refusal changed nothing", text(sheetPath), mine);
  expect("the refusal left no user.js", exists(userJSPath), false);
}

let backupPath = "";
{
  const installed = run("chrome", "install", "--home", home, "--force", "--json");
  const result = parse(installed.stdout);
  expect("install reports what it did", result.action, "installed");
  expect("the sheet on disk is the shipped sheet", createHash("sha256").update(text(sheetPath)).digest("hex"), sheetHash);
  backupPath = result.backup;
  expect("install kept the file that was there", text(backupPath), mine);
  expectTrue("user.js carries the preference", text(userJSPath).includes('user_pref("toolkit.legacyUserProfileCustomizations.stylesheets", true);'), text(userJSPath));
  expect("the record keeps the sheet identity", parse(text(recordPath)).sheetSha256, sheetHash);

  const before = text(recordPath);
  const state = parse(run("chrome", "status", "--home", home, "--json").stdout);
  expect("status reads the sheet as ours", state.sheet, "ours");
  expect("status reads the preference", `${state.prefEnabled} ${state.prefSource}`, "true user.js (managed)");
  expect("status lists the backup", state.backups.length, 1);

  const again = run("chrome", "install", "--home", home, "--json");
  expect("a second install is a no-op", parse(again.stdout).action, "already-installed");
  expect("a second install rewrote nothing", text(recordPath), before);
  expect("a second install took no backup", parse(run("chrome", "status", "--home", home, "--json").stdout).backups.length, 1);
}

{
  const rolled = run("chrome", "rollback", "--home", home, "--json");
  expect("rollback restores the original byte for byte", text(sheetPath), mine);
  expect("rollback left no record", exists(recordPath), false);
  expect("rollback left no user.js it created", exists(userJSPath), false);
  expect("rollback moved the backup back", exists(backupPath), false);
  expect("rollback left only the file that was there", readdirSync(join(profiles.default, "chrome")).sort().join(), "userChrome.css");
  expect("rollback reports what it undid", parse(rolled.stdout).action, "rolled-back");
  const twice = run("chrome", "rollback", "--home", home);
  expectTrue("a second rollback refuses", twice.code !== 0 && twice.stderr.includes("no catppuccin-stylus chrome install recorded here"), twice.stderr.trim());
}

{
  // A profile whose preference is already on needs no user.js, and a rollback must not
  // touch prefs.js.
  const prefs = text(join(profiles.enabled, "prefs.js"));
  const installed = run("chrome", "install", "--home", home, "--name", "enabled", "--json");
  expect("install respects an enabled preference", parse(installed.stdout).state.prefSource, "prefs.js");
  expect("an enabled preference needs no user.js", exists(join(profiles.enabled, "user.js")), false);
  run("chrome", "rollback", "--home", home, "--name", "enabled");
  expect("rollback leaves prefs.js alone", text(join(profiles.enabled, "prefs.js")), prefs);
  expect("rollback removes the sheet it wrote", exists(join(profiles.enabled, "chrome", "userChrome.css")), false);
}

{
  const notAProfile = join(work, "not-a-profile");
  mkdirSync(notAProfile, { recursive: true });
  writeFileSync(join(notAProfile, "notes.txt"), "hello\n");
  const refused = run("chrome", "install", "--profile", notAProfile);
  expectTrue("install refuses a directory that is not a profile", refused.code !== 0 && refused.stderr.includes("does not look like a Firefox profile"), refused.stderr.trim());
  const noProfile = run("chrome", "install", "--profile", join(work, "missing"));
  expectTrue("install refuses a directory that does not exist", noProfile.code !== 0, noProfile.stderr.trim());
}

// --- 2. the sheet is this collection's ----------------------------------------

section("the sheet is the collection's own");

{
  const less = text(join(ROOT, "src", "lib", "typography.less"));
  const declared = less.match(/@font-stack:\s*([\s\S]*?);/);
  const inSheet = sheetBytes.toString("utf8").match(/font-family:\s*([\s\S]*?)!important/);
  if (!declared || !inSheet) {
    throw new Error("the font stack is no longer declared in both src/lib/typography.less and the sheet");
  }
  const normalise = (value) => value.replace(/\s+/g, " ").trim();
  // One stack, two files: the sheet is static and installed outside the build, so a gate
  // is what keeps it the same list rather than a copy that drifts.
  expect("the chrome font stack is the collection's stack", normalise(inSheet[1]), normalise(declared[1]));
  expect("the binary embeds the sheet the repository ships", createHash("sha256").update(run("chrome", "print").stdout).digest("hex"), sheetHash);
  expect("the sheet declares no colour", /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/.test(sheetBytes.toString("utf8")), false);
}

// --- 3. before and after, measured in Firefox ---------------------------------

// The measurement reads computed styles in the chrome context. `#urlbar` and its
// children exist only once the address bar has been upgraded, which focusing it does —
// the same thing a user does.
const MEASURE = `${CHROME_READY}
return await (async () => {
  const w = Services.wm.getMostRecentWindow("navigator:browser");
  const d = w.document;
  const cs = (el) => (el ? getComputedStyle(el) : null);
  const rad = (el) => { const s = cs(el); return s ? s.borderRadius : "missing"; };
  const fam = (el) => { const s = cs(el); return s ? s.fontFamily : "missing"; };
  const rendered = (el) => {
    const range = d.createRange();
    range.selectNodeContents(el);
    return Array.from(InspectorUtils.getUsedFontFaces(range), face => ({ name: face.name, family: face.CSSFamilyName }));
  };
  const rect = (el) => { if (!el) return "missing"; const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
  const pick = (...sels) => { for (const s of sels) { const el = d.querySelector(s); if (el) return el; } return null; };
  d.getElementById("urlbar").focus();
  w.gBrowser.selectedTab.focus();
  const tab = w.gBrowser.selectedTab;
  const rootStyle = cs(d.documentElement);
  const tokens = {};
  for (let i = 0; i < rootStyle.length; i += 1) { const name = rootStyle[i]; if (name.includes("radius")) tokens[name] = rootStyle.getPropertyValue(name).trim(); }
  const clipped = [];
  for (const sel of [".tab-label", "#urlbar-input", ".toolbarbutton-text"]) {
    for (const el of d.querySelectorAll(sel)) if (el.scrollWidth > el.clientWidth + 1) clipped.push(sel);
  }
  const result = {
    version: Services.appinfo.version,
    rendered: { tabLabel: rendered(tab.querySelector(".tab-label")) },
    tokens,
    radii: {
      tabBackground: rad(tab.querySelector(".tab-background")),
      backIcon: rad(pick("#back-button .toolbarbutton-icon")),
      newTabIcon: rad(pick("#tabs-newtab-button .toolbarbutton-icon")),
      urlbarBackground: rad(pick("#urlbar-background", ".urlbar-background")),
      urlbarInput: rad(pick("#urlbar-input-container", ".urlbar-input-container")),
      sidebarBox: rad(pick("#sidebar-box")),
      windowControl: rad(pick(".titlebar-button")),
    },
    fonts: {
      // The document root is the surface that carries the stack into chrome text the
      // sheet does not name (dialogs, prompts, the browser's own about: text): the reason
      // the font declaration carries the priority at all.
      root: fam(d.documentElement),
      tabLabel: fam(pick(".tab-label")),
      urlbarInput: fam(pick("#urlbar-input")),
      navBar: fam(pick("#nav-bar")),
      statusPanel: fam(pick("#statuspanel-label")),
      bookmarksBar: fam(pick("#PersonalToolbar")),
    },
    geometry: {
      toolbox: rect(pick("#navigator-toolbox")),
      tab: rect(tab),
      tabBar: rect(pick("#tabbrowser-tabs")),
      navbar: rect(pick("#nav-bar")),
      urlbar: rect(pick("#urlbar")),
    },
    icons: {
      back: cs(pick("#back-button .toolbarbutton-icon")).listStyleImage,
      reload: cs(pick("#reload-button .toolbarbutton-icon")).listStyleImage,
    },
    focus: { outlineWidth: rootStyle.getPropertyValue("--focus-outline-width").trim(), outline: cs(pick("#back-button")).outline },
    clipped,
  };
  // A menu is the deepest surface a keyboard or a screen reader reaches, so one is
  // measured open rather than inferred from its token. Measured on this build: the
  // menupopup's own box is 0px while its items carry 4px, so the items are what rounds a
  // menu here, and they are what --menuitem-border-radius moves.
  const menu = d.getElementById("tabContextMenu");
  const shown = new Promise(resolve => menu.addEventListener("popupshown", resolve, { once: true }));
  menu.openPopup(tab, "after_start");
  const openingState = menu.state;
  await shown;
  try {
    const item = menu.querySelector("menuitem");
    result.menus = { openingState, state: menu.state, popup: rad(menu), item: rad(item), itemFont: fam(item) };
  } finally {
    const hidden = new Promise(resolve => menu.addEventListener("popuphidden", resolve, { once: true }));
    menu.hidePopup();
    await hidden;
  }
  return JSON.stringify(result);
})()`;

// A measurement the browser never answers must fail the gate, not hang it: a browser
// under memory pressure can leave a chrome-context script without a reply.
const withDeadline = (promise, ms, what) => {
  let timeout = null;
  const deadline = new Promise((_, fail) => {
    timeout = setTimeout(() => fail(new Error(`${what} did not answer within ${ms}ms`)), ms);
    timeout.unref?.();
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timeout));
};

const evaluate = chromeScript;

// `firefox` is a wrapper script, so the process this file spawns is not the browser: a
// launch that is interrupted must be killed as a *group*, or the real browser stays
// behind holding the profile and the port the next run binds. Measured: an interrupted
// run left a browser on the measurement port, and the next run talked to that corpse and
// hung on a reply that never came.
const browsers = [];
const browserGroup = (child) => {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    /* already gone */
  }
};
onExit(() => browsers.forEach((child) => browserGroup(child)));

// The three measurement browsers get a port each, allocated per run: a fixed port is what
// a browser left behind can hold.
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
const ports = [await freePort(), await freePort(), await freePort()];

// One browser, its own profile. `prepare` is what the phase is about: nothing for the
// baseline, the shipping installer for the sheet.
async function launch(name, port, prepare) {
  const root = join(work, name);
  const profile = join(root, "profile");
  mkdirSync(profile, { recursive: true });
  mkdirSync(join(root, "home"), { recursive: true });
  if (prepare) prepare(profile);
  const lines = [];
  if (exists(join(profile, "user.js"))) lines.push(text(join(profile, "user.js")).trimEnd());
  lines.push(`user_pref("marionette.port", ${port});`);
  writeFileSync(join(profile, "user.js"), lines.join("\n") + "\n");
  const child = track(spawn(FIREFOX, ["--profile", profile, "--marionette", "--no-remote", "about:blank"], {
    env: { ...process.env, HOME: join(root, "home"), DISPLAY, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" },
    stdio: "ignore",
    detached: true,
  }));
  browsers.push(child);
  const client = await marionette(port, 60000);
  const measured = await evaluate(client, MEASURE);
  await withDeadline(client.call("Marionette:Quit", { flags: ["eForceQuit"] }), 10000, "the browser's quit").catch(() => {});
  client.close();
  browserGroup(child);
  browsers.splice(browsers.indexOf(child), 1);
  return measured;
}

section("before and after, in Firefox " + String(process.env.FIREFOX_VERSION ?? "").trim());

const baseline = await launch("baseline", ports[0], null);
const after = await launch("sheet", ports[1], (profile) => {
  const result = run("chrome", "install", "--profile", profile);
  if (result.code !== 0) throw new Error(`the installer refused its own profile: ${result.stderr}`);
});
note(`measured baseline: ${JSON.stringify(baseline)}`);
note(`measured installed sheet: ${JSON.stringify(after)}`);
note(`baseline sheet absent, after installed by \`catpuccin-stylus chrome install\``);

{
  const squared = (value) => value === "0" || value === "0px";
  const stillRound = Object.keys(baseline.tokens).filter((name) => baseline.tokens[name] !== "0" && baseline.tokens[name] !== "0px");
  const circles = ["--border-radius-circle", "--badge-border-radius"];
  expectTrue("the baseline is a round chrome", stillRound.length > 0, `${stillRound.length} non-zero radius token(s)`);
  const round = Object.entries(after.tokens).filter(([name, value]) => !squared(value) && !circles.includes(name));
  expect(`every radius token is squared (${round.length} left)`, round.map(([name, value]) => `${name}: ${value}`).join(", "), "");
  for (const circle of circles.filter(name => name in baseline.tokens)) {
    expect(`${circle} stays a circle`, after.tokens[circle], baseline.tokens[circle]);
  }
}

{
  for (const surface of ["tabBackground", "backIcon", "newTabIcon", "urlbarBackground", "urlbarInput", "sidebarBox"]) {
    expectTrue(`${surface} exists before the install`, baseline.radii[surface] !== "missing", baseline.radii[surface]);
    expect(`${surface} is square after it`, after.radii[surface], "0px");
  }
  expect("the menu is fully open for the measurement", baseline.menus.state, "open");
  expect("the installed menu is fully open too", after.menus.state, "open");
  expect("in this build the menupopup box is already square", baseline.menus.popup, "0px");
  expectTrue("the menu items are what rounds a menu", baseline.menus.item !== "0px", baseline.menus.item);
  expect("the menu item is square after it", after.menus.item, "0px");
  // The surface the sheet must not decide for the user — a window control, which this
  // build already draws square. That it is measured at all is asserted too: a control
  // this build stopped naming would otherwise make the comparison vacuous.
  expectTrue("the window control is there to be measured", baseline.radii.windowControl !== "missing", baseline.radii.windowControl);
  expect("the window control is left exactly as it was", after.radii.windowControl, baseline.radii.windowControl);
  for (const [name, value] of Object.entries(after.geometry)) {
    expect(`geometry ${name} is unchanged`, JSON.stringify(value), JSON.stringify(baseline.geometry[name]));
  }
  expect("the same text is clipped as before", after.clipped.join(), baseline.clipped.join());
  expect("the back icon is still its own image", after.icons.back, baseline.icons.back);
  expect("the reload icon is still its own image", after.icons.reload, baseline.icons.reload);
  expect("the focus ring is the browser's", after.focus.outlineWidth, baseline.focus.outlineWidth);
  expect("the focus ring of a button is unchanged", after.focus.outline, baseline.focus.outline);
}
{
  const stack = baseline.fonts.tabLabel;
  for (const surface of Object.keys(after.fonts)) {
    expect(`chrome font ${surface} is not the browser's stack`, baseline.fonts[surface] === stack, true);
    expectTrue(`chrome font ${surface} is the Maple stack`, after.fonts[surface].startsWith('"Maple Mono NF CN"') || after.fonts[surface].startsWith("Maple Mono NF CN"), after.fonts[surface].slice(0, 40));
  }
  expectTrue("the menu item takes the Maple stack too", after.menus.itemFont.includes("Maple Mono NF CN"), after.menus.itemFont.slice(0, 40));
  note(`browser version: ${after.version}`);
  for (const [surface, faces] of Object.entries(after.rendered)) {
    expectTrue(`chrome ${surface} actually renders Maple`, faces.some(face => face.family === "Maple Mono NF CN"), JSON.stringify(faces));
    note(`rendered ${surface}: ${JSON.stringify(faces)}`);
  }
}

// --- 3b. the same declarations without `!important` ---------------------------
//
// The sheet's `!important` is a measurement, not a habit: Firefox declares its radius
// tokens and the address bar's font at a priority a normal rule loses to. This variant
// writes the shipped sheet with every `!important` stripped — the preference comes from
// the file the installer wrote, so the only variable is the priority — and measures the
// same surfaces. Its value is the delta: without it, "square the chrome" would be a
// claim; with it, the phase's evidence carries the numbers.

const naiveSheet = `${sheetBytes.toString("utf8").replace(/ ?!important/g, "")}
:root { /* the gate's own read-back marker: the sheet above was loaded */ --gate-naive-radius-marker: 1; }
`;
if (naiveSheet.includes("!important")) throw new Error("the sheet no longer spells its priority the way this gate strips it");
const installedPref = text(join(work, "sheet", "profile", "user.js")).match(/user_pref\("([^"]+)"/)?.[1];
if (!installedPref) throw new Error("the installed profile carries no preference for the control to set");
const naive = await launch("naive", ports[2], (profile) => {
  mkdirSync(join(profile, "chrome"), { recursive: true });
  writeFileSync(join(profile, "chrome", "userChrome.css"), naiveSheet);
  writeFileSync(join(profile, "user.js"), `user_pref(${JSON.stringify(installedPref)}, true);\n`);
});
note(`control: the shipped sheet with every !important stripped, ${installedPref} = true`);

{
  const circles = ["--border-radius-circle", "--badge-border-radius"];
  const own = ["--gate-naive-radius-marker"];
  const round = (measured, exclude) =>
    Object.entries(measured.tokens).filter(([name, value]) => value !== "0" && value !== "0px" && !exclude.includes(name));
  const baselineRound = round(baseline, circles);
  const naiveRound = round(naive, circles.concat(own));
  const afterRound = round(after, circles);
  expect("the stripped sheet was read at all", naive.tokens["--gate-naive-radius-marker"], "1");
  note(`radius inventory: ${Object.keys(baseline.tokens).length} tokens in the browser alone, ${Object.keys(after.tokens).length} with the sheet`);
  note(`  still round: baseline ${baselineRound.length}, without !important ${naiveRound.length}, with !important ${afterRound.length}`);
  note(`  --tab-border-radius: ${baseline.tokens["--tab-border-radius"]} → without !important ${naive.tokens["--tab-border-radius"]} → with it ${after.tokens["--tab-border-radius"]}`);
  expect("the tab token loses to the browser without !important", naive.tokens["--tab-border-radius"], baseline.tokens["--tab-border-radius"]);
  expectTrue("and the token is not square", naive.tokens["--tab-border-radius"] !== "0" && naive.tokens["--tab-border-radius"] !== "0px", naive.tokens["--tab-border-radius"]);
  expect("the tab loses to the browser without !important", naive.radii.tabBackground, baseline.radii.tabBackground);
  expect("the toolbar icon loses too", naive.radii.backIcon, baseline.radii.backIcon);
  const lost = Object.keys(baseline.fonts).filter((name) => naive.fonts[name] === baseline.fonts[name]);
  const moved = Object.keys(baseline.fonts).filter((name) => naive.fonts[name] !== baseline.fonts[name]);
  note(`  chrome text without !important: ${lost.length} surface(s) keep the browser's stack (${lost.join(", ") || "none"}), ${moved.length} take Maple anyway (${moved.join(", ") || "none"})`);
  note(`  with !important every surface takes it: ${Object.keys(after.fonts).join(", ")}`);
  expect("the document root keeps the browser's font without !important", naive.fonts.root, baseline.fonts.root);
  expectTrue("and the root is not on the Maple stack there", !naive.fonts.root.includes("Maple Mono NF CN"), naive.fonts.root);
  expect("the browser's own stack is what the root had", baseline.fonts.root, baseline.fonts.tabLabel);
}

// --- 4. the live browser: chrome square, Theme API still painting -------------

section("the live browser: the sheet and the Theme API together");

const live = await marionette(MARIONETTE_PORT, 30000);

const LIVE_MEASURE = `${CHROME_READY}
return (() => {
  const w = Services.wm.getMostRecentWindow("navigator:browser");
  const d = w.document;
  const cs = (el) => (el ? getComputedStyle(el) : null);
  const pick = (...sels) => { for (const s of sels) { const el = d.querySelector(s); if (el) return el; } return null; };
  d.getElementById("urlbar").focus();
  const range = d.createRange();
  range.selectNodeContents(w.gBrowser.selectedTab.querySelector(".tab-label"));
  return JSON.stringify({
    rendered: Array.from(InspectorUtils.getUsedFontFaces(range), face => ({ name: face.name, family: face.CSSFamilyName })),
    painted: {
      toolbar: cs(pick("#nav-bar")) ? cs(pick("#nav-bar")).backgroundColor : "missing",
      // The selected tab is the only one the Theme API paints, and it is not necessarily the
      // first tab in document order: a gate that ran after another one left unselected tabs
      // ahead of it, and a bare tab-background lookup then measured a transparent tab.
      tab: cs(w.gBrowser.selectedTab.querySelector(".tab-background")) ? cs(w.gBrowser.selectedTab.querySelector(".tab-background")).backgroundColor : "missing",
      sidebar: cs(pick("#sidebar-box")) ? cs(pick("#sidebar-box")).backgroundColor : "missing",
    },
    radii: {
      tabBackground: cs(pick(".tab-background")) ? cs(pick(".tab-background")).borderRadius : "missing",
      backIcon: cs(pick("#back-button .toolbarbutton-icon")) ? cs(pick("#back-button .toolbarbutton-icon")).borderRadius : "missing",
      urlbarBackground: cs(pick("#urlbar-background", ".urlbar-background")) ? cs(pick("#urlbar-background", ".urlbar-background")).borderRadius : "missing",
      sidebarBox: cs(pick("#sidebar-box")) ? cs(pick("#sidebar-box")).borderRadius : "missing",
    },
    font: cs(pick(".tab-label")) ? cs(pick(".tab-label")).fontFamily : "missing",
  });
})()`;

const paint = (hex) => `rgb(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)})`;

{
  const state = parse(run("chrome", "status", "--profile", join(POC_ROOT, "profile"), "--json").stdout);
  expect("the browser's own profile carries the sheet", state.sheet, "ours");
  expect("and the preference that makes Firefox read it", `${state.prefEnabled} ${state.prefSource}`, "true user.js (managed)");
}

for (const flavor of NAMES) {
  const palette = flavors[flavor];
  const switched = run("set", flavor, "--socket", daemonSocket);
  if (switched.code !== 0) throw new Error(`set ${flavor}: ${switched.stderr}`);
  const started = performance.now();
  const want = { toolbar: palette.base, tab: palette.surface0, sidebar: palette.mantle };
  const seen = await waitFor(
    `the chrome to paint ${flavor}`,
    async () => {
      const measured = await evaluate(live, LIVE_MEASURE);
      return Object.entries(want).every(([surface, hex]) => measured.painted[surface] === paint(hex)) ? measured : null;
    },
    4000,
    150,
  );
  expect(`${flavor} toolbar painted by the Theme API`, seen.painted.toolbar, paint(want.toolbar));
  expect(`${flavor} selected tab painted by the Theme API`, seen.painted.tab, paint(want.tab));
  expect(`${flavor} sidebar painted by the Theme API`, seen.painted.sidebar, paint(want.sidebar));
  const square = Object.entries(seen.radii).filter(([, value]) => value !== "0px");
  expect(`${flavor} chrome still square after the switch`, square.map(([name, value]) => `${name}: ${value}`).join(", "), "");
  expectTrue(`${flavor} chrome still on the Maple stack`, seen.font.includes("Maple Mono NF CN"), seen.font.slice(0, 40));
  expectTrue(`${flavor} live tab actually renders Maple`, seen.rendered.some(face => face.family === "Maple Mono NF CN"), JSON.stringify(seen.rendered));
  note(`${flavor}: no restart, all three chrome surfaces converged in ${(performance.now() - started).toFixed(1)}ms after CLI acknowledgement`);
}

{
  const back = run("set", "mocha", "--socket", daemonSocket);
  if (back.code !== 0) throw new Error(`set mocha: ${back.stderr}`);
  const seen = await waitFor(
    "the chrome to paint mocha again",
    async () => {
      const measured = await evaluate(live, LIVE_MEASURE);
      return measured.painted.toolbar === paint(flavors.mocha.base) &&
        measured.painted.tab === paint(flavors.mocha.surface0) &&
        measured.painted.sidebar === paint(flavors.mocha.mantle) ? measured : null;
    },
    4000,
    150,
  );
  expect("the daemon is back on the default flavour", seen.painted.toolbar, paint(flavors.mocha.base));
  expectTrue("and the chrome is still square", Object.values(seen.radii).every((value) => value === "0px"), JSON.stringify(seen.radii));
  live.close();
}

console.log(`\nchrome gate OK — ${checked()} assertions; the sheet installs, squares, refonts, and leaves the Theme API alone`);
