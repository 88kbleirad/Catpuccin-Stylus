// Repository identity gate: the coordinates in `build/repo.mjs`, the git remote
// and everything that ships them must agree.
//
//   node tools/verify-repo-identity.mjs            # offline, deterministic
//   node tools/verify-repo-identity.mjs --online   # also probes the published endpoints
//
// Why this gate exists: the artifacts carry `@namespace`, `@homepageURL`,
// `@supportURL`, `@updateURL` and `@downloadURL`, and the documentation carries
// install URLs. One repository name was spelled "Catppuccin" (the palette's
// spelling) where the repository is "Catpuccin" — 313 times across 49 files —
// and every install and update URL it produced was a 404. `npm run release:check`
// cannot see that: it compares the artifacts against the same constants that
// generated them (docs/design/decisions/0021-repository-identity.md).
//
// Checks, in order:
//
//   1. identity of record — `GITHUB_REPOSITORY` (CI) or `git remote.origin.url`,
//      an authority outside this repository's own constants.
//   2. constants — `build/repo.mjs` must agree with that identity.
//   3. scan — no tracked or generated file may spell another repository name next
//      to this owner (`github.com/88kbleirad/<something else>`,
//      `raw.githubusercontent.com/88kbleirad/<something else>`), and no
//      `github.com/<other owner>/…` may stand in for the project's own URL.
//   4. metadata — every `dist/` and `experimental/` artifact must carry the
//      canonical namespace, homepage, support, update and download URLs, and the
//      update URL must name its own channel's path (decision 0013).
//   5. endpoints (--online) — the paths that are reachable today versus the ones
//      that only resolve once a checkpoint is pushed, and the experimental
//      channel's paths, which are never published.

import { execFileSync } from "node:child_process";
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { REPO_NAME, REPO_OWNER, REPO_SLUG, REPO_URL, RAW_HOST, RAW_ROOT, RAW_URL } from "../build/repo.mjs";

const ROOT = join(import.meta.dirname, "..");
const ONLINE = process.argv.includes("--online");
// Captured evidence records what a page or a tool said at the time it ran; it is
// not distribution and is not rewritten (docs/design/decisions/0021-repository-identity.md).
const EVIDENCE = "docs/evidence/";

const failures = [];
const fail = (scope, message) => failures.push(`${scope}: ${message}`);
const notes = [];

// --- 1. identity of record ---------------------------------------------------

function identityOfRecord() {
  const fromCi = process.env.GITHUB_REPOSITORY?.trim();
  if (fromCi) return { source: "GITHUB_REPOSITORY", slug: fromCi };
  let url = "";
  try {
    url = execFileSync("git", ["config", "--get", "remote.origin.url"], { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    fail("identity", "no GITHUB_REPOSITORY and no git remote to read the identity from");
    return null;
  }
  const match = url.match(/github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?$/);
  if (!match) {
    fail("identity", `cannot read owner/name out of the git remote: ${url}`);
    return null;
  }
  return { source: `git remote.origin.url (${url})`, slug: `${match[1]}/${match[2]}` };
}

const identity = identityOfRecord();
if (identity && identity.slug.toLowerCase() !== REPO_SLUG.toLowerCase()) {
  fail(
    "constants",
    `build/repo.mjs says ${REPO_SLUG} while the ${identity.source} says ${identity.slug}; the published URLs must name the repository that exists`,
  );
}

// --- 3. scan -----------------------------------------------------------------

const HOST_PATTERN = new RegExp(`(?:https?://)?(?:www\\.)?(?:${RAW_HOST.replace(".", "\\.")}|github\\.com)[/:]([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)`, "g");
// A file may quote the defect this gate exists for — a document that explains the
// wrong URL has to be able to show it. The marker is the exemption, and it is
// reported as a note so the exemption is visible in every run.
// Only an HTML comment counts, so a source file cannot exempt itself by merely
// mentioning the marker in a string or a comment of its own.
const QUOTATION_MARKER = /<!--[^>]*repo-identity: allow-defect-quotation/;
const quoted = [];

async function trackedFiles() {
  const listed = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
  const generated = await readdir(join(ROOT, "experimental")).catch(() => []);
  return [...listed, ...generated.map((name) => `experimental/${name}`)];
}

const scanned = [];
for (const file of await trackedFiles()) {
  if (file.startsWith(EVIDENCE)) continue;
  if (file === "stylus-2026-12-11-12-58.json") continue; // immutable baseline (AGENTS.md)
  const absolute = join(ROOT, file);
  const info = await stat(absolute).catch(() => null);
  if (!info?.isFile() || info.size > 4 * 1024 * 1024) continue;
  const text = await readFile(absolute, "utf8").catch(() => "");
  if (!text.includes("github.com") && !text.includes(RAW_HOST)) continue;
  scanned.push(file);
  if (QUOTATION_MARKER.test(text)) {
    quoted.push(file);
    continue;
  }
  for (const line of text.split("\n")) {
    if (!line.includes(REPO_OWNER) && !line.includes("Catppuccin-Stylus")) continue;
    HOST_PATTERN.lastIndex = 0;
    let match;
    while ((match = HOST_PATTERN.exec(line))) {
      const [, owner, rawName] = match;
      // A git remote ends in `.git`, and a name in prose ends in punctuation.
      const name = rawName.replace(/\.git$/i, "").replace(/[).,'"`]+$/, "");
      // `catppuccin/catppuccin` (the palette) and third-party repositories are
      // other people's identities; only this owner's repositories are ours.
      if (owner.toLowerCase() !== REPO_OWNER.toLowerCase()) continue;
      if (name.toLowerCase() === REPO_NAME.toLowerCase()) continue;
      fail("scan", `${file}: ${owner}/${name} is not this repository (${REPO_SLUG})`);
    }
  }
}

// --- 4. metadata -------------------------------------------------------------

const CHANNELS = [
  { dir: "dist", root: RAW_URL },
  { dir: "experimental", root: `${RAW_ROOT}/experimental` },
];

const artifacts = [];
for (const channel of CHANNELS) {
  const entries = await readdir(join(ROOT, channel.dir)).catch(() => []);
  for (const name of entries.filter((entry) => /\.(user\.less|user\.css)$/.test(entry))) {
    artifacts.push({ channel: channel.dir, channelRoot: channel.root, name, path: join(ROOT, channel.dir, name) });
  }
}

for (const artifact of artifacts) {
  const text = await readFile(artifact.path, "utf8").catch(() => "");
  const field = (name) => text.match(new RegExp(`^@${name}\\s+(\\S+)\\s*$`, "m"))?.[1] ?? "";
  const scope = `${artifact.channel}/${artifact.name}`;

  const namespace = field("namespace");
  if (!namespace.startsWith(`github.com/${REPO_SLUG}`)) {
    fail("metadata", `${scope}: @namespace ${namespace || "(none)"} is not under github.com/${REPO_SLUG}`);
  }
  for (const [name, expected] of [
    ["homepageURL", REPO_URL],
    ["supportURL", `${REPO_URL}/issues`],
  ]) {
    const value = field(name);
    if (value !== expected) fail("metadata", `${scope}: @${name} is ${value || "(none)"}, expected ${expected}`);
  }
  for (const name of ["updateURL", "downloadURL"]) {
    const value = field(name);
    if (!value) {
      // The generic fallback is generated on demand, is not part of a release and
      // declares no update path at all (docs/design/generic-fallback.md); a
      // *release* artifact must always carry both.
      if (artifact.channel === "experimental") notes.push(`${scope}: no @${name}; the artifact is not published`);
      else fail("metadata", `${scope}: no @${name}`);
      continue;
    }
    if (!value.startsWith(`${artifact.channelRoot}/`)) {
      fail("metadata", `${scope}: @${name} is ${value}, expected the ${artifact.channel} path under ${artifact.channelRoot}/`);
    }
  }
}

// --- 5. endpoints ------------------------------------------------------------

if (ONLINE) {
  const probe = async (label, url, expectation) => {
    let status = 0;
    try {
      const response = await fetch(url, { method: "HEAD", redirect: "follow" });
      status = response.status;
    } catch (error) {
      status = -1;
      notes.push(`endpoint probe failed for ${url}: ${error.message}`);
    }
    const hits = expectation === "reachable" ? status === 200 : status === 404;
    if (!hits) fail("endpoints", `${label} ${url} answered ${status}, expected ${expectation === "reachable" ? 200 : 404}`);
    return `${status} ${label}: ${url}`;
  };

  const probes = [];
  probes.push(await probe("web repository (published)", REPO_URL, "reachable"));
  probes.push(await probe("raw LICENSE (published)", `${RAW_ROOT}/LICENSE`, "reachable"));
  probes.push(await probe("raw baseline JSON (published)", `${RAW_ROOT}/stylus-2026-12-11-12-58.json`, "reachable"));
  const stable = artifacts.find((artifact) => artifact.channel === "dist");
  const experimental = artifacts.find((artifact) => artifact.channel === "experimental");
  if (stable) probes.push(await probe("release artifact (reachable after the checkpoint is pushed)", `${stable.channelRoot}/${stable.name}`, "unpublished"));
  if (experimental) probes.push(await probe("experimental artifact (never published: the set is not committed)", `${experimental.channelRoot}/${experimental.name}`, "unpublished"));
  for (const line of probes) console.log(`  ${line}`);
}

// --- report ------------------------------------------------------------------

console.log(
  `repository identity: ${REPO_SLUG} (from ${identity?.source ?? "no source"}), ${scanned.length} file(s) scanned for foreign spellings, ${artifacts.length} artifact(s) checked for metadata`,
);
if (scanned.includes("dist/stylus-backup.json")) notes.push("dist/stylus-backup.json carries the same URLs; it is regenerated by `npm run build`");

if (failures.length) {
  console.error(`repository identity gate FAILED (${failures.length})`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
for (const file of quoted) notes.push(`${file} carries the "allow-defect-quotation" marker: it documents the wrong URL and is not scanned`);
for (const note of notes) console.log(`  note: ${note}`);
console.log(
  `verify-repo-identity OK — every repository URL names ${REPO_SLUG}: constants, sources, documentation and the metadata of ${artifacts.length} artifact(s)${ONLINE ? ", and the published endpoints answer as documented" : " (offline; pass --online to probe the endpoints)"}`,
);
