#!/usr/bin/env node
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { comparePayload } from "./lib/payload.mjs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { command, METADATA, packageRelease, RELEASE, ROOT, sha256, STEM, XPI } from "./package-release.mjs";

// Read USTAR directly so unsafe names, links, duplicates and hidden extra files are
// rejected before the only executable is extracted into a private temporary directory.
function tarEntries(bytes) {
  assert.equal(bytes.readUInt32LE(4), 0, "gzip timestamp must be zero");
  const tar = gunzipSync(bytes);
  const entries = new Map();
  let offset = 0;
  const text = (block, start, length) => block.subarray(start, start + length).toString("utf8").replace(/\0.*$/s, "");
  while (offset + 512 <= tar.length) {
    const block = tar.subarray(offset, offset + 512);
    if (block.every((byte) => byte === 0)) break;
    const name = text(block, 0, 100);
    const prefix = text(block, 345, 155);
    const path = prefix ? `${prefix}/${name}` : name;
    assert.ok(path && !path.startsWith("/") && path.split("/").every((part) => part && part !== "." && part !== ".."), `unsafe tar path: ${path}`);
    assert.ok(!entries.has(path), `duplicate tar entry: ${path}`);
    assert.ok(block[156] === 0 || block[156] === 48, `non-file tar entry: ${path}`);
    assert.equal(text(block, 257, 6), "ustar", "archive uses USTAR");
    const number = (start, length) => Number.parseInt(text(block, start, length).trim() || "0", 8);
    const size = number(124, 12);
    assert.ok(Number.isSafeInteger(size) && size >= 0 && offset + 512 + size <= tar.length, `invalid tar size: ${path}`);
    const checksum = block.reduce((sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte), 0);
    assert.equal(number(148, 8), checksum, `tar checksum: ${path}`);
    assert.equal(number(108, 8), 0, "archive uid");
    assert.equal(number(116, 8), 0, "archive gid");
    assert.equal(number(136, 12), 0, "archive mtime");
    entries.set(path, { bytes: tar.subarray(offset + 512, offset + 512 + size), mode: number(100, 8) });
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  assert.ok(tar.subarray(offset).every((byte) => byte === 0), "tar trailing data");
  assert.ok(tar.length - offset >= 1024, "tar terminator");
  assert.deepEqual([...entries.keys()], [...entries.keys()].sort(), "archive file order");
  return entries;
}

function verifyExtension(path) {
  const names = command("unzip", ["-Z1", path]).trim().split("\n");
  assert.equal(new Set(names).size, names.length, "XPI duplicate entries");
  assert.ok(names.every((name) => !name.startsWith("/") && !name.split("/").includes("..")), "XPI safe paths");
  assert.ok(names.every((name) => !/(^|\/)(META-INF|\.git)(\/|$)|probe|test|debug/i.test(name)), "XPI contains no signing, test, or debug files");
  const manifest = JSON.parse(command("unzip", ["-p", path, "manifest.json"]));
  assert.equal(manifest.version, RELEASE.version, "extension native version");
  assert.equal(manifest.browser_specific_settings.gecko.id, RELEASE.extensionId, "stable extension ID");
  assert.equal(manifest.browser_specific_settings.gecko.strict_min_version, RELEASE.strictMinVersion, "minimum Firefox version");
  assert.deepEqual(manifest.browser_specific_settings.gecko.data_collection_permissions, RELEASE.dataCollection, "data collection declaration");
  const background = command("unzip", ["-p", path, "background.js"]);
  assert.ok(!background.includes('case "debug-') && !background.includes("debug-open-tab") && !background.includes("debug-eval"), "production extension debug dispatch absent");
  return { version: manifest.version, extensionId: manifest.browser_specific_settings.gecko.id, signed: false };
}

export function verifyRelease(directory) {
  directory = resolve(directory);
  const metadata = JSON.parse(readFileSync(join(directory, METADATA), "utf8"));
  assert.equal(metadata.schema, 1);
  assert.equal(metadata.complete, true, "complete release includes unsigned extension");
  assert.equal(metadata.version, RELEASE.version);
  assert.equal(metadata.protocol, RELEASE.protocol);
  assert.equal(metadata.extensionId, RELEASE.extensionId);
  assert.equal(metadata.goToolchain, RELEASE.goToolchain);
  assert.deepEqual(metadata.buildTags, ["production"]);
  assert.equal(metadata.cgoEnabled, false);
  assert.equal(metadata.trimpath, true);
  assert.equal(metadata.buildVcs, false);
  const signedName = `${STEM}-signed.xpi`;
  const signedArtifacts = metadata.artifacts.filter((artifact) => artifact.signed === true);
  assert.ok(signedArtifacts.length <= 1, "at most one signed artifact");
  const signedEntry = signedArtifacts[0] ?? null;
  if (signedEntry) assert.equal(signedEntry.name, signedName, "signed artifact name");
  const expectedNames = [...RELEASE.architectures.map((arch) => `${STEM}-linux-${arch}.tar.gz`), XPI, ...(signedEntry ? [signedName] : [])];
  assert.deepEqual(metadata.artifacts.map((artifact) => artifact.name).sort(), expectedNames.sort(), "release artifact inventory");
  const sumLines = readFileSync(join(directory, "SHA256SUMS"), "utf8").trim().split("\n");
  const sums = new Map(sumLines.map((line) => {
    assert.match(line, /^[0-9a-f]{64}  [a-zA-Z0-9._-]+$/);
    return [line.slice(66), line.slice(0, 64)];
  }));
  assert.equal(sums.size, sumLines.length, "unique checksum entries");
  assert.deepEqual([...sums.keys()].sort(), [...expectedNames, METADATA].sort(), "checksum inventory");
  for (const [name, hash] of sums) assert.equal(sha256(readFileSync(join(directory, name))), hash, `SHA256SUMS: ${name}`);
  if (signedEntry) {
    // The signed artifact is AMO's output: verify its signature block, the extension identity,
    // and that its payload still equals the reproducible unsigned candidate (the manifest is
    // re-serialized by AMO, so it is compared as canonical JSON).
    assert.equal(signedEntry.signedState, 2, "signed artifact records a browser-verified Mozilla signature");
    assert.ok(["META-INF/mozilla.rsa", "META-INF/cose.sig"].includes(signedEntry.signatureBlock), "signed artifact records a Mozilla signature block");
    assert.equal(signedEntry.reproducibleCandidate?.name, XPI, "signed artifact names its reproducible candidate");
    assert.equal(signedEntry.reproducibleCandidate?.sha256, sums.get(XPI), "signed artifact points at the shipped unsigned candidate");
    const signedNames = command("unzip", ["-Z1", join(directory, signedName)]).trim().split("\n");
    assert.ok(signedNames.includes(signedEntry.signatureBlock), "signed artifact carries the recorded signature block");
    const signedManifest = JSON.parse(command("unzip", ["-p", join(directory, signedName), "manifest.json"]));
    assert.equal(signedManifest.version, RELEASE.version, "signed extension version");
    assert.equal(signedManifest.browser_specific_settings.gecko.id, RELEASE.extensionId, "signed extension stable ID");
    const signedTree = mkdtempSync(join(tmpdir(), "catpuccin-signed-verify-"));
    const candidateTree = mkdtempSync(join(tmpdir(), "catpuccin-unsigned-verify-"));
    try {
      command("unzip", ["-q", "-o", join(directory, signedName), "-d", signedTree]);
      command("unzip", ["-q", "-o", join(directory, XPI), "-d", candidateTree]);
      const comparison = comparePayload(candidateTree, signedTree);
      assert.ok(comparison.ok, `signed payload equals the unsigned candidate: ${comparison.problems.join("; ")}`);
    } finally {
      rmSync(signedTree, { recursive: true, force: true });
      rmSync(candidateTree, { recursive: true, force: true });
    }
  }
  const temp = mkdtempSync(join(tmpdir(), "catpuccin-release-verify-"));
  const versions = {};
  try {
    for (const artifact of metadata.artifacts) {
      const bytes = readFileSync(join(directory, artifact.name));
      assert.equal(bytes.length, artifact.size, `size: ${artifact.name}`);
      assert.equal(sha256(bytes), artifact.sha256, `hash: ${artifact.name}`);
      if (artifact.name === XPI || artifact.name === signedName) continue;
      assert.equal(artifact.os, "linux");
      assert.ok(RELEASE.architectures.includes(artifact.arch));
      const entries = tarEntries(bytes);
      assert.deepEqual([...entries.keys()], artifact.entries.map((entry) => entry.path), "archive metadata inventory");
      for (const entry of artifact.entries) {
        const actual = entries.get(entry.path);
        assert.equal(actual.bytes.length, entry.size, `entry size: ${entry.path}`);
        assert.equal(sha256(actual.bytes), entry.sha256, `entry hash: ${entry.path}`);
        assert.equal(actual.mode, Number.parseInt(entry.mode, 8), `entry mode: ${entry.path}`);
        assert.equal(actual.mode, entry.path === "bin/catpuccin-stylus" ? 0o755 : 0o644, `release file permission: ${entry.path}`);
      }
      for (const name of ["bin/catpuccin-stylus", "share/catpuccin-stylus/systemd/catpuccin-stylus.service", "share/catpuccin-stylus/systemd/catpuccin-stylus.socket", "share/catpuccin-stylus/flavors.json", "share/catpuccin-stylus/routing.json", "share/catpuccin-stylus/generic.json", `share/catpuccin-stylus/extension/${XPI}`, ...(signedEntry ? [`share/catpuccin-stylus/extension/${signedName}`] : []), ...["README.md", "LICENSE", "release.md", "THIRD_PARTY_NOTICES.txt", "GO-LICENSE"].map((name) => `share/doc/catpuccin-stylus/${name}`)]) assert.ok(entries.has(name), `required archive file: ${name}`);
      const share = "share/catpuccin-stylus";
      const table = JSON.parse(entries.get(`${share}/flavors.json`).bytes);
      const routing = JSON.parse(entries.get(`${share}/routing.json`).bytes);
      assert.deepEqual(table.order, ["latte", "frappe", "macchiato", "mocha"], "all four release flavors");
      const stylesheetPaths = table.order.flatMap((flavor) => [...routing.adapters.map((adapter) => adapter.slug), "generic"].map((slug) => `${share}/generated/${flavor}/${slug}.css`)).sort();
      assert.deepEqual([...entries.keys()].filter((path) => path.startsWith(`${share}/generated/`)), stylesheetPaths, "complete stylesheet inventory");
      const allowed = new Set(["bin/catpuccin-stylus", `${share}/systemd/catpuccin-stylus.service`, `${share}/systemd/catpuccin-stylus.socket`, `${share}/flavors.json`, `${share}/routing.json`, `${share}/generic.json`, `${share}/extension/${XPI}`, ...(signedEntry ? [`${share}/extension/${signedName}`] : []), ...stylesheetPaths, ...["README.md", "LICENSE", "release.md", "THIRD_PARTY_NOTICES.txt", "GO-LICENSE"].map((name) => `share/doc/catpuccin-stylus/${name}`)]);
      assert.deepEqual([...entries.keys()], [...allowed].sort(), "archive contains only production runtime and documentation files");
      assert.equal(sha256(entries.get(`share/catpuccin-stylus/extension/${XPI}`).bytes), sums.get(XPI), "bundled XPI equals standalone XPI");
      if (signedEntry) assert.equal(sha256(entries.get(`share/catpuccin-stylus/extension/${signedName}`).bytes), sums.get(signedName), "bundled signed XPI equals standalone signed XPI");
      const binary = entries.get("bin/catpuccin-stylus").bytes;
      assert.equal(binary.subarray(0, 4).toString("hex"), "7f454c46", "ELF binary");
      assert.equal(binary[4], 2, "ELF64");
      assert.equal(binary[5], 1, "little-endian ELF");
      assert.equal(binary.readUInt16LE(18), artifact.arch === "amd64" ? 62 : 183, "ELF target architecture");
      const target = join(temp, artifact.arch);
      command("tar", ["-xzf", join(directory, artifact.name), "-C", temp, "--transform", `s,^bin/catpuccin-stylus$,${artifact.arch},`, "bin/catpuccin-stylus"]);
      const buildInfo = command("go", ["version", "-m", target], { env: { ...process.env, GOTOOLCHAIN: RELEASE.goToolchain, GOENV: "off" } });
      for (const setting of [RELEASE.goToolchain, "-buildmode=exe", "-tags=production", "-trimpath=true", "CGO_ENABLED=0", `GOARCH=${artifact.arch}`, "GOOS=linux"]) assert.ok(buildInfo.includes(setting), `Go build setting ${setting}`);
      assert.ok(!buildInfo.includes("vcs.revision") && !buildInfo.includes("vcs.time"), "no VCS stamps");
      const runningArch = process.arch === "x64" ? "amd64" : process.arch;
      if (process.platform === "linux" && runningArch === artifact.arch) {
        const version = command(target, ["--version"]).trim();
        assert.equal(version, `catpuccin-stylus ${RELEASE.version} (protocol ${RELEASE.protocol})`);
        const debugSocket = join(temp, "forbidden-debug.sock");
        const request = Buffer.from(JSON.stringify({ type: "debug-eval", tabId: 1, code: "1" }));
        const header = Buffer.alloc(4);
        header.writeUInt32LE(request.length);
        const output = command(target, ["host", "--allow-debug", "--debug-socket", debugSocket], {
          encoding: null,
          input: Buffer.concat([header, request]),
          timeout: 5000,
          env: { ...process.env, HOME: temp, XDG_CONFIG_HOME: join(temp, "config"), XDG_DATA_HOME: join(temp, "data"), XDG_STATE_HOME: join(temp, "state"), XDG_RUNTIME_DIR: temp, CATPPUCCIN_STYLUS_SOURCE: "", CATPPUCCIN_STYLUS_DEBUG: "1", CATPPUCCIN_STYLUS_HOST_SOCKET: debugSocket, CATPPUCCIN_STYLUS_SOCKET: join(temp, "absent-daemon.sock") },
        });
        const messages = [];
        let frameOffset = 0;
        while (frameOffset < output.length) {
          assert.ok(frameOffset + 4 <= output.length, "native frame header");
          const length = output.readUInt32LE(frameOffset);
          frameOffset += 4;
          assert.ok(frameOffset + length <= output.length, "native frame body");
          messages.push(JSON.parse(output.subarray(frameOffset, frameOffset + length)));
          frameOffset += length;
        }
        assert.ok(messages.some((message) => message.type === "error" && /debug.*disabled/i.test(message.reason)), "production host refuses debug despite flag and environment");
        assert.equal(existsSync(debugSocket), false, "production host never opens debug socket");
        versions[artifact.arch] = version;
      } else versions[artifact.arch] = "cross-compiled; runtime unverified";
    }
    const extension = verifyExtension(join(directory, XPI));
    return { version: RELEASE.version, goToolchain: RELEASE.goToolchain, binaries: versions, extension, signed: signedEntry ? { name: signedName, signatureBlock: signedEntry.signatureBlock, signedState: signedEntry.signedState, reproducibleCandidate: signedEntry.reproducibleCandidate, manifestSerialization: signedEntry.manifestSerialization } : null, artifacts: metadata.artifacts.map(({ name, size, sha256 }) => ({ name, size, sha256 })) };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function main() {
  const args = process.argv.slice(2);
  let out = join(ROOT, "release/native");
  let reproduce = false;
  while (args.length) {
    const arg = args.shift();
    if (arg === "--out") {
      if (!args[0]) throw new Error("--out requires a directory");
      out = resolve(args.shift());
    } else if (arg === "--reproduce") reproduce = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  const report = verifyRelease(out);
  if (reproduce) {
    const second = mkdtempSync(join(tmpdir(), "catpuccin-release-repeat-"));
    try {
      // A signed release reproduces only with the same signed input: the signed XPI is AMO's
      // artifact (not reproducible from the repository) and is copied verbatim into the archives.
      const signed = report.signed ? { signedXpi: join(out, report.signed.name), signedEvidence: JSON.parse(readFileSync(join(out, METADATA), "utf8")).artifacts.find((artifact) => artifact.signed === true).evidence } : {};
      packageRelease({ out: second, rebuild: true, ...signed });
      verifyRelease(second);
      const names = [...report.artifacts.map((artifact) => artifact.name), METADATA, "SHA256SUMS"];
      for (const name of names) assert.ok(readFileSync(join(out, name)).equals(readFileSync(join(second, name))), `independent rebuild bytes: ${name}`);
      report.reproducible = true;
    } finally {
      rmSync(second, { recursive: true, force: true });
    }
  }
  console.log(JSON.stringify(report, null, 2));
}

try { main(); } catch (error) { console.error(error.stack); process.exitCode = 1; }
