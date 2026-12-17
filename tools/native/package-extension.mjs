#!/usr/bin/env node
// Local unsigned candidates only. web-ext is pinned independently of the Stylus build; the
// pin moved to 10.10.0 because addons-linter 7.x validated the manifest against the
// declared minimum Firefox and rejected `data_collection_permissions` as reserved, while
// 10.x parses the declaration the AMO rules require.
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inflateRawSync } from "node:zlib";
import { EXTENSION_ID, RESOURCES } from "../../native/extension/resources.mjs";

export const WEB_EXT_VERSION = "10.10.0";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const source = join(root, "native/extension");

// web-ext's JSZip writer uses wall-clock dates and asynchronous insertion order.
// Preserve its compressed bytes, canonicalize entry order/dates, and rebuild offsets.
export function zipEntries(bytes) {
  const end = bytes.length - 22;
  if (bytes.readUInt32LE(end) !== 0x06054b50 || bytes.readUInt16LE(end + 20) !== 0) throw new Error("unsupported ZIP end record");
  const count = bytes.readUInt16LE(end + 10);
  let offset = bytes.readUInt32LE(end + 16);
  const entries = [];
  for (let index = 0; index < count; index++) {
    if (bytes.readUInt32LE(offset) !== 0x02014b50) throw new Error("invalid ZIP central directory");
    const size = bytes.readUInt32LE(offset + 20);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const centralSize = 46 + nameLength + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
    const localOffset = bytes.readUInt32LE(offset + 42);
    if (bytes.readUInt32LE(localOffset) !== 0x04034b50 || bytes.readUInt16LE(localOffset + 6) & 9) throw new Error("unsupported ZIP entry flags");
    const headerSize = 30 + bytes.readUInt16LE(localOffset + 26) + bytes.readUInt16LE(localOffset + 28);
    const compressed = bytes.subarray(localOffset + headerSize, localOffset + headerSize + size);
    const method = bytes.readUInt16LE(localOffset + 8);
    if (method !== 0 && method !== 8) throw new Error("unsupported ZIP compression");
    entries.push({
      name: bytes.toString("utf8", offset + 46, offset + 46 + nameLength),
      local: Buffer.from(bytes.subarray(localOffset, localOffset + headerSize + size)),
      central: Buffer.from(bytes.subarray(offset, offset + centralSize)),
      data: method === 8 ? inflateRawSync(compressed) : compressed,
    });
    offset += centralSize;
  }
  return entries;
}

export function canonicalZip(bytes) {
  const entries = zipEntries(bytes).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  let position = 0;
  for (const entry of entries) {
    entry.local.writeUInt16LE(0, 10);
    entry.local.writeUInt16LE(33, 12); // 1980-01-01 00:00:00, independent of timezone
    entry.central.writeUInt16LE(0, 12);
    entry.central.writeUInt16LE(33, 14);
    entry.central.writeUInt32LE(position, 42);
    position += entry.local.length;
  }
  const central = Buffer.concat(entries.map((entry) => entry.central));
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(position, 16);
  return Buffer.concat([...entries.map((entry) => entry.local), central, end]);
}

export async function packageExtension(out = join(root, "dist/native")) {
  const manifest = JSON.parse(await readFile(join(source, "manifest.json"), "utf8"));
  const contract = JSON.parse(await readFile(join(root, "native/release/config.json"), "utf8"));
  if (manifest.browser_specific_settings?.gecko?.id !== EXTENSION_ID) throw new Error(`extension ID must remain ${EXTENSION_ID}`);
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) throw new Error("native manifest version must be a release version");
  if (manifest.browser_specific_settings?.gecko?.strict_min_version !== contract.strictMinVersion) throw new Error("the Firefox minimum version differs from the release contract");
  if (JSON.stringify(manifest.browser_specific_settings?.gecko?.data_collection_permissions) !== JSON.stringify(contract.dataCollection)) throw new Error("the data collection declaration differs from the release contract");
  const filename = `catpuccin-stylus-native-${manifest.version}-unsigned.xpi`;
  const stage = await mkdtemp(join(tmpdir(), "catpuccin-extension-"));
  try {
    const stagedSource = join(stage, "source");
    const artifacts = join(stage, "artifacts");
    await mkdir(stagedSource);
    for (const resource of RESOURCES) await copyFile(join(source, resource), join(stagedSource, resource));
    execFileSync(process.execPath, [join(root, "native/build/build-flavors.mjs"), "--data-dir", join(stage, "data"), "--extension-dir", stagedSource], { cwd: root, stdio: "inherit" });
    const webExtRoot = join(root, "node_modules/web-ext");
    const installed = JSON.parse(await readFile(join(webExtRoot, "package.json"), "utf8"));
    if (installed.version !== WEB_EXT_VERSION) throw new Error(`run npm ci to install web-ext ${WEB_EXT_VERSION}`);
    const webExt = (args, options = {}) => execFileSync(process.execPath, [join(webExtRoot, "bin/web-ext.js"), ...args, "--no-config-discovery", "--no-input"], { cwd: stage, ...options });
    // The linter scopes manifest keys to the declared minimum Firefox, and
    // `data_collection_permissions` exists from 140 while this candidate keeps the 128.0
    // the product's compatibility contract names. Those two version-mismatch warnings are
    // therefore expected — and are the only ones allowed; any other diagnostic fails.
    const lint = JSON.parse(webExt(["lint", "--source-dir", stagedSource, "--output", "json"], { stdio: ["ignore", "pipe", "pipe"] }).toString());
    if (lint.summary?.errors) throw new Error(`web-ext lint reported ${lint.summary.errors} error(s): ${JSON.stringify(lint.errors)}`);
    for (const warning of lint.warnings ?? []) {
      if (!["KEY_FIREFOX_UNSUPPORTED_BY_MIN_VERSION", "KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION"].includes(warning.code)) {
        throw new Error(`web-ext lint reported ${warning.code}: ${warning.message}`);
      }
    }
    webExt(["build", "--source-dir", stagedSource, "--artifacts-dir", artifacts, "--filename", filename], { stdio: "inherit" });
    const bytes = canonicalZip(await readFile(join(artifacts, filename)));
    const names = zipEntries(bytes).map((entry) => entry.name);
    if (JSON.stringify(names) !== JSON.stringify([...RESOURCES].sort())) throw new Error("XPI resources differ from release allowlist");
    await mkdir(resolve(out), { recursive: true });
    const destination = join(resolve(out), filename);
    const temporary = join(resolve(out), `.${filename}.${process.pid}.tmp`);
    try {
      await writeFile(temporary, bytes, { mode: 0o644 });
      await rename(temporary, destination);
    } finally {
      await rm(temporary, { force: true });
    }
    return destination;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 2 && (process.argv.length !== 4 || process.argv[2] !== "--out")) throw new Error("usage: node tools/native/package-extension.mjs [--out <directory>]");
  console.log(await packageExtension(process.argv[3]));
}
