// Validates the release artifacts before anything is published. Every check reads
// what is committed in dist/ and compares it with what the current sources
// generate, so a release cannot ship a hand-edited artifact, a stale backup, a
// version that disagrees with the changelog, or an artifact whose metadata would
// break the Stylus installer.
//
//   node tools/release-check.mjs            # validate dist/
//   node tools/release-check.mjs --quiet    # only failures and the summary line
//
// Exits 1 with a list of failures. Never publishes anything.

import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postcss from "postcss";
import { RAW_EXPERIMENTAL_URL, RAW_ROOT, RAW_URL as RAW_DIST_URL, REPO_URL } from "./../build/repo.mjs";
import { build, EXPERIMENTAL_DIR, VERSION } from "./../build/build.mjs";
import { backup, checksums, parseStyle, unifiedArtifact } from "./../build/distribution.mjs";
import { adapters, extract, STATES, table } from "./lib/compatibility.mjs";

const ROOT = join(import.meta.dirname, "..");
const DIST = join(ROOT, "dist");
const EXPERIMENTAL = EXPERIMENTAL_DIR;
const RAW_URL = `${RAW_ROOT}/dist`;
const QUIET = process.argv.includes("--quiet");

const failures = [];
const fail = (scope, message) => failures.push(`${scope}: ${message}`);
const notes = [];
const sha1 = (text) => createHash("sha1").update(text).digest("hex");
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const read = (path) => readFile(join(ROOT, path), "utf8").catch(() => null);

const ARTIFACTS = ["catppuccin.user.css", "stylus-backup.json", "SHA256SUMS"];
const REQUIRED_META = ["@name", "@namespace", "@version", "@description", "@author", "@license", "@homepageURL", "@supportURL", "@updateURL", "@downloadURL", "@preprocessor less"];

// --- versions ----------------------------------------------------------------

const pkg = JSON.parse(await read("package.json"));
const changelog = (await read("CHANGELOG.md")) ?? "";
const released = [...changelog.matchAll(/^## \[(\d+\.\d+\.\d+)\] - (\d{4}-\d{2}-\d{2})$/gm)].map(([, version, date]) => ({ version, date }));
if (!released.length) fail("changelog", "no released section (## [x.y.z] - YYYY-MM-DD) in CHANGELOG.md");
const top = released[0];
if (top && top.version !== VERSION) fail("version", `package.json says ${VERSION}, CHANGELOG's newest release is ${top.version}`);
if (pkg.version !== VERSION) fail("version", `package.json ${pkg.version} and build/build.mjs ${VERSION} disagree`);

// --- artifacts ---------------------------------------------------------------

const dist = (await readdir(DIST)).sort();
// `experimental/` is built by the same generators, but it also holds the generic
// fallback's output (`build/generic.mjs` writes `generic.*` there), so the two
// directories are treated the same way where the build owns the files and the
// reproducibility comparison allows the foreign ones.
const experimental = (await readdir(EXPERIMENTAL)).sort();
// Every style updates from its own channel: a release artifact from `dist/`, an
// experimental one from `experimental/` (decision 0013). A style that polled the
// other set's path would either pull an unverified style into a reader's profile
// or 404 forever.
for (const [label, dir, listing, rawRoot] of [["dist", DIST, dist, RAW_DIST_URL], ["experimental", EXPERIMENTAL, experimental, RAW_EXPERIMENTAL_URL]]) {
  for (const file of listing.filter((name) => /\.user\.(less|css)$/.test(name))) {
    const source = await readFile(join(dir, file), "utf8");
    // `experimental/generic.user.css` is the generic fallback, not an adapter of
    // either channel: it is generated outside both sets (build/generic.mjs) and
    // deliberately has no update path. Every style of either set does carry one.
    if (file === "generic.user.css") continue;
    const updateUrl = source.match(/^@updateURL\s+(\S+)/m)?.[1] ?? "";
    const downloadUrl = source.match(/^@downloadURL\s+(\S+)/m)?.[1] ?? "";
    if (!updateUrl.startsWith(`${rawRoot}/`)) fail("channel", `${label}/${file} carries @updateURL ${updateUrl || "(none)"}, not the ${label} path ${rawRoot}/`);
    if (downloadUrl !== updateUrl) fail("channel", `${label}/${file} downloads from ${downloadUrl || "(none)"} but updates from ${updateUrl || "(none)"}`);
  }
}
for (const file of ARTIFACTS) if (!dist.includes(file)) fail("artifacts", `dist/${file} is missing`);
const styles = dist.filter((file) => /\.user\.(less|css)$/.test(file));
if (!styles.includes("catppuccin.user.css")) fail("artifacts", "the unified artifact dist/catppuccin.user.css is missing");
for (const file of dist) {
  if (ARTIFACTS.includes(file) || styles.includes(file)) continue;
  fail("artifacts", `dist/${file} is not a published artifact`);
}
for (const file of dist) {
  const size = (await stat(join(DIST, file)).catch(() => ({ size: 0 }))).size;
  // A checksum list is small by nature; the styles themselves must not be.
  if (size < (file === "SHA256SUMS" ? 128 : 4096)) fail("artifacts", `dist/${file} is only ${size} bytes`);
}

// --- metadata contract -------------------------------------------------------

const declaredVersions = new Map();
for (const file of styles) {
  const text = await readFile(join(DIST, file), "utf8");
  const block = text.match(/\/\* ==UserStyle==([\s\S]*?)==\/UserStyle== \*\//)?.[1];
  if (!block) {
    fail(file, "no ==UserStyle== block");
    continue;
  }
  const key = (name) => block.match(new RegExp(`^@${name}\\s+(.*)$`, "m"))?.[1]?.trim() ?? "";
  for (const required of REQUIRED_META) {
    if (!new RegExp(`^${required.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`, "m").test(block)) fail(file, `metadata is missing ${required}`);
  }
  if (key("version") !== VERSION) fail(file, `@version is ${key("version")}, package.json says ${VERSION}`);
  for (const field of ["updateURL", "downloadURL"]) {
    if (key(field) !== `${RAW_URL}/${file}`) fail(file, `@${field} is ${key(field)}, expected ${RAW_URL}/${file}`);
  }
  if (!/^MIT$/.test(key("license"))) fail(file, `@license is ${key("license")}`);
  const vars = [...block.matchAll(/@var\s+\w+\s+(\w+)/g)].map(([, name]) => name);
  for (const name of ["flavor", "accentColor"]) {
    if (!vars.includes(name)) fail(file, `no @var ${name}`);
  }
  declaredVersions.set(file, key("version"));
}

// --- the Stylus backup -------------------------------------------------------

const backupText = await readFile(join(DIST, "stylus-backup.json"), "utf8").catch(() => null);
let backupJson = null;
if (backupText) {
  try {
    backupJson = JSON.parse(backupText);
  } catch (error) {
    fail("stylus-backup.json", `does not parse: ${error.message}`);
  }
}
if (backupJson) {
  if (!Array.isArray(backupJson) || !backupJson.length) fail("stylus-backup.json", "is not a non-empty array");
  else {
    const [storage, ...entries] = backupJson;
    if (storage.id || !storage.settings || typeof storage.settings !== "object") {
      fail("stylus-backup.json", "element 0 is not a Stylus storage object ({settings, order})");
    }
    const order = storage.order;
    if (order && (order.main?.length || order.prio?.length)) notes.push("the backup carries an injection order; importing it reorders the reader's styles");

    const sourceOf = new Map([[ "catppuccin.user.css", await readFile(join(DIST, "catppuccin.user.css"), "utf8") ]]);
    for (const file of styles.filter((name) => name !== "catppuccin.user.css")) sourceOf.set(file, await readFile(join(DIST, file), "utf8"));

    const ids = new Set();
    const uuids = new Set();
    const names = new Set();
    for (const entry of entries) {
      if (!entry || typeof entry !== "object") {
        fail("stylus-backup.json", `an entry is not an object: ${JSON.stringify(entry)?.slice(0, 60)}`);
        continue;
      }
      for (const field of ["_id", "id", "name", "enabled", "installDate", "sourceCode", "usercssData", "sections", "originalDigest", "updateUrl", "url"]) {
        if (!(field in entry)) fail("stylus-backup.json", `${entry.name ?? "?"}: missing ${field}`);
      }
      if (ids.has(entry.id)) fail("stylus-backup.json", `duplicate id ${entry.id}`);
      if (uuids.has(entry._id)) fail("stylus-backup.json", `duplicate _id ${entry._id}`);
      if (names.has(entry.name)) fail("stylus-backup.json", `duplicate name ${entry.name}`);
      ids.add(entry.id);
      uuids.add(entry._id);
      names.add(entry.name);
      if (entry.originalDigest !== sha1(entry.sourceCode ?? "")) fail("stylus-backup.json", `${entry.name}: originalDigest is not sha1(sourceCode)`);
      if (entry.usercssData?.version !== VERSION) fail("stylus-backup.json", `${entry.name}: usercssData.version is ${entry.usercssData?.version}, expected ${VERSION}`);
      if (entry.usercssData?.preprocessor !== "less") fail("stylus-backup.json", `${entry.name}: usercssData.preprocessor is ${entry.usercssData?.preprocessor}`);
      if (entry.usercssData?.updateURL !== entry.updateUrl) fail("stylus-backup.json", `${entry.name}: updateUrl disagrees with usercssData.updateURL`);
      if (!Array.isArray(entry.sections) || !entry.sections.length) fail("stylus-backup.json", `${entry.name}: no sections array`);
      const parsed = parseStyle(entry.sourceCode ?? "");
      if (parsed.name !== entry.name) fail("stylus-backup.json", `${entry.name}: the source code declares ${parsed.name}`);
      if (JSON.stringify(parsed.vars) !== JSON.stringify(entry.usercssData?.vars)) fail("stylus-backup.json", `${entry.name}: usercssData.vars differs from the artifact's metadata block`);
      const file = styles.find((name) => sourceOf.get(name) === entry.sourceCode);
      if (!file) fail("stylus-backup.json", `${entry.name}: sourceCode matches no artifact in dist/`);
      else if (declaredVersions.get(file) !== entry.usercssData?.version) fail("stylus-backup.json", `${entry.name}: version disagrees with ${file}`);
    }
    const enabled = entries.filter((entry) => entry.enabled);
    if (enabled.length !== 1) fail("stylus-backup.json", `${enabled.length} enabled entr(ies); exactly the unified style is enabled`);
    else if (enabled[0].name !== parseStyle(sourceOf.get("catppuccin.user.css")).name) fail("stylus-backup.json", `the enabled entry is ${enabled[0].name}, not the unified style`);
    const covered = new Set(entries.map((entry) => entry.name));
    for (const file of styles) {
      const parsed = parseStyle(await readFile(join(DIST, file), "utf8"));
      if (!covered.has(parsed.name)) fail("stylus-backup.json", `${file} (${parsed.name}) is not in the backup`);
    }
  }
}

// --- checksums ---------------------------------------------------------------

for (const [label, dir, listing] of [["dist", DIST, dist], ["experimental", EXPERIMENTAL, experimental]]) {
  const sums = await readFile(join(dir, "SHA256SUMS"), "utf8").catch(() => "");
  const sumsLines = sums.trim().split("\n").filter(Boolean);
  const summed = new Map(sumsLines.map((line) => {
    const match = line.match(/^([0-9a-f]{64}) {2}(.+)$/);
    return match ? [match[2], match[1]] : [`?${line}`, null];
  }));
  for (const file of listing.filter((name) => name !== "SHA256SUMS")) {
    const expected = sha256(await readFile(join(dir, file)));
    if (summed.get(file) !== expected) fail("SHA256SUMS", `${label}/${file} is ${summed.get(file) ?? "missing"}, file hashes to ${expected}`);
  }
  if (summed.size !== listing.length - 1) fail("SHA256SUMS", `${label}/SHA256SUMS has ${summed.size} line(s) for ${listing.length - 1} file(s)`);
}

// --- reproducibility ---------------------------------------------------------

// Both sets are replayed: the release set and the experimental one are separate
// directories, so a byte-for-byte comparison has to rebuild the same pair
// (`build({ experimentalDir })`, decision 0013).
const tmp = await mkdtemp(join(tmpdir(), "catppuccin-release-"));
const tmpDist = join(tmp, "dist");
const tmpExperimental = join(tmp, "experimental");
try {
  await build({ outDir: tmpDist, experimentalDir: tmpExperimental });
  await unifiedArtifact({ outDir: tmpDist, set: "stable" });
  await backup({ outDir: tmpDist, set: "stable" });
  await checksums({ outDir: tmpDist });
  await unifiedArtifact({ outDir: tmpExperimental, set: "experimental" });
  await backup({ outDir: tmpExperimental, set: "experimental" });
  await checksums({ outDir: tmpExperimental });
  for (const [label, rebuiltDir, heldDir] of [["dist", tmpDist, DIST], ["experimental", tmpExperimental, EXPERIMENTAL]]) {
    const [rebuilt, held] = await Promise.all([readdir(rebuiltDir).then((names) => names.sort()), readdir(heldDir).then((names) => names.sort()).catch(() => [])]);
    const foreign = held.filter((name) => !rebuilt.includes(name));
    if (foreign.length && label === "dist") fail("reproducible", `dist/ holds files a fresh build does not write: [${foreign}]`);
    const missing = rebuilt.filter((name) => !held.includes(name));
    if (missing.length) fail("reproducible", `a fresh build yields ${label}/[${missing}] that the tree does not hold`);
    for (const file of rebuilt.filter((name) => held.includes(name))) {
      const [a, b] = await Promise.all([readFile(join(heldDir, file)), readFile(join(rebuiltDir, file))]);
      if (a.equals(b)) continue;
      // `experimental/SHA256SUMS` also covers the generic fallback's files, which
      // this replay does not generate: every line the build writes must be in it,
      // byte for byte, but the file as a whole may carry more.
      if (file === "SHA256SUMS" && foreign.length) {
        const lines = b.toString().trim().split("\n");
        const heldLines = new Set(a.toString().trim().split("\n"));
        const absent = lines.filter((line) => !heldLines.has(line));
        if (absent.length) fail("reproducible", `${label}/SHA256SUMS does not carry the fresh build's line(s): ${absent.join(", ")}`);
        continue;
      }
      fail("reproducible", `${label}/${file} differs from a fresh build (a hand edit, or non-deterministic output)`);
    }
  }
} finally {
  await rm(tmp, { recursive: true, force: true });
}

// --- licence and documentation ----------------------------------------------

const license = (await read("LICENSE")) ?? "";
if (!/MIT License/i.test(license)) fail("LICENSE", "does not look like the MIT licence text");
const readme = (await read("README.md")) ?? "";
if (!readme) fail("README.md", "is missing");
for (const [what, pattern] of [
  ["the Catppuccin palette attribution", /catppuccin\/catppuccin/i],
  ["the Maple Mono attribution", /maple-font|Maple Mono/i],
  ["the project licence", /MIT/i],
  ["the install URL of the unified artifact", /dist\/catppuccin\.user\.css/],
]) {
  if (!pattern.test(readme)) fail("README.md", `does not mention ${what}`);
}
for (const file of ["CHANGELOG.md", "docs/distribution.md", "docs/release-checklist.md"]) {
  if (!(await read(file))) fail("docs", `${file} is missing`);
}
const checklist = (await read("docs/release-checklist.md")) ?? "";
if (!/needs an approval|explicit authorization|without authorization/i.test(checklist)) {
  fail("docs/release-checklist.md", "does not state that publishing needs explicit authorization");
}
if (checklist && !/npm run release:check/.test(checklist)) fail("docs/release-checklist.md", "does not run npm run release:check");

// Every markdown image link in the public docs must resolve.
for (const file of ["README.md", "docs/release-checklist.md", "docs/distribution.md"]) {
  const text = (await read(file)) ?? "";
  for (const [, target] of text.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)) {
    if (/^https?:/.test(target)) continue;
    if (!(await stat(join(ROOT, target)).catch(() => null))) fail(file, `image link does not resolve: ${target}`);
  }
}

// --- compatibility states ----------------------------------------------------

const compatibility = await read("docs/maintenance/compatibility.md");
if (!compatibility) fail("docs", "docs/maintenance/compatibility.md is missing");
else {
  const rows = await adapters();
  for (const row of rows) {
    if (!STATES.includes(row.status)) fail("compatibility", `${row.slug}: status "${row.status}" is not one of ${STATES.join(", ")}`);
    if (row.status !== "supported" && !row.note) fail("compatibility", `${row.slug}: status "${row.status}" has no statusNote`);
  }
  const documented = extract(compatibility);
  if (!documented) fail("compatibility", "docs/maintenance/compatibility.md has no compatibility-table markers");
  else if (documented !== table(rows)) fail("compatibility", "the documented compatibility table differs from src/sites/*/meta.json (run: npm run verify:compatibility -- --write)");
  const shipped = styles.filter((file) => file !== "catppuccin.user.css").map((file) => file.replace(/\.user\.less$/, ""));
  for (const slug of shipped) {
    if (!rows.some((row) => row.slug === slug)) fail("compatibility", `${slug} ships an artifact but declares no state`);
  }
  // An experimental adapter is not part of a release: its artifact lives in
  // experimental/ and only the per-site artifact of a measured adapter may ship
  // (docs/design/decisions/0013-experimental-distribution.md).
  for (const slug of shipped) {
    const row = rows.find((entry) => entry.slug === slug);
    if (row?.status === "experimental") fail("compatibility", `dist/${slug}.user.less ships an experimental adapter`);
  }
  const experimentalStyles = (await readdir(join(ROOT, "experimental")).catch(() => [])).filter((file) => file.endsWith(".user.less"));
  for (const file of experimentalStyles) {
    const slug = file.replace(/\.user\.less$/, "");
    const row = rows.find((entry) => entry.slug === slug);
    if (row && row.status !== "experimental") fail("compatibility", `experimental/${file} ships a ${row.status} adapter; it belongs in dist/`);
  }
}

// --- acceptance evidence -----------------------------------------------------

for (const mode of ["url", "backup", "experimental"]) {
  const raw = await read(`docs/evidence/install/${mode}-report.json`);
  if (!raw) {
    fail("evidence", `docs/evidence/install/${mode}-report.json is missing (run: npm run verify:install${mode === "backup" ? " -- --backup" : ""})`);
    continue;
  }
  const report = JSON.parse(raw);
  if (report.failures?.length) fail("evidence", `docs/evidence/install/${mode}-report.json records ${report.failures.length} failure(s)`);
  if (!report.sites?.length) fail("evidence", `docs/evidence/install/${mode}-report.json names no website`);
  // The unified artifact changes with every adapter and every version, so the
  // acceptance evidence has to come from the artifact being released.
  if (report.artifact?.version !== VERSION) {
    fail("evidence", `docs/evidence/install/${mode}-report.json was produced for ${report.artifact?.version}, not ${VERSION} — re-run: npm run verify:install${mode === "backup" ? " -- --backup" : ""}`);
  }
}

// --- summary -----------------------------------------------------------------

const checked = {
  releaseArtifacts: dist.length,
  experimentalArtifacts: experimental.length,
  backupEntries: backupJson?.filter((entry) => entry.id).length ?? 0,
  sums: (await readFile(join(DIST, "SHA256SUMS"), "utf8")).trim().split("\n").filter(Boolean).length,
};
if (failures.length) {
  console.error(`release-check FAILED (${failures.length})`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
if (!QUIET) {
  for (const note of notes) console.log(`  note: ${note}`);
}
console.log(
  `release-check OK — ${VERSION} (${top.date}): dist/ holds ${checked.releaseArtifacts} artifact(s) and experimental/ ${checked.experimentalArtifacts}, ${checked.backupEntries} backup entr(ies), ${checked.sums} checksum(s) in dist/SHA256SUMS; metadata, backup schema, both sets' reproducibility, licence and evidence verified`,
);
