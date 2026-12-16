#!/usr/bin/env node
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const RELEASE = JSON.parse(readFileSync(join(ROOT, "native/release/config.json"), "utf8"));
export const STEM = `catpuccin-stylus-native-${RELEASE.version}`;
export const XPI = `${STEM}-unsigned.xpi`;
export const METADATA = `${STEM}-release.json`;
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function command(program, args, options = {}) {
  const result = spawnSync(program, args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${program} ${args.join(" ")} failed (${result.status}):\n${result.stderr?.toString() ?? ""}${result.stdout?.toString() ?? ""}`);
  return result.stdout;
}

function files(directory, prefix = "") {
  return readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0).flatMap((entry) => {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return files(join(directory, entry.name), name);
    if (!entry.isFile()) throw new Error(`Release input is not a regular file: ${join(directory, entry.name)}`);
    return [name];
  });
}

function copy(stage, source, target, mode = 0o644) {
  const destination = join(stage, target);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source, destination);
  chmodSync(destination, mode);
}

export function packageRelease({ out = join(ROOT, "release/native"), extension, nativeOnly = false, rebuild = false } = {}) {
  out = resolve(out);
  mkdirSync(out, { recursive: true });
  const goEnv = { ...process.env, GOTOOLCHAIN: RELEASE.goToolchain, GOENV: "off", GOFLAGS: "", GOWORK: "off", CGO_ENABLED: "0", GOOS: "linux", GOAMD64: "v1", GOARM64: "v8.0" };
  // Never inherit a developer's target, instrumentation, or alternate toolchain flags.
  for (const key of ["GOARCH", "GOROOT", "GOEXPERIMENT", "GODEBUG", "GOTOOLDIR", "GOCOVERDIR"]) delete goEnv[key];
  const goVersion = command("go", ["version"], { env: goEnv }).trim();
  if (!goVersion.startsWith(`go version ${RELEASE.goToolchain} `)) throw new Error(`Expected ${RELEASE.goToolchain}, got ${goVersion}`);
  const nativeVersion = readFileSync(join(ROOT, "native/go/internal/version/version.go"), "utf8");
  if (!nativeVersion.includes(`const Version = "${RELEASE.version}"`)) throw new Error("Native application and release versions differ");
  const manifest = JSON.parse(readFileSync(join(ROOT, "native/extension/manifest.json"), "utf8"));
  if (manifest.version !== RELEASE.version || manifest.browser_specific_settings.gecko.id !== RELEASE.extensionId) throw new Error("Extension version or stable ID differs from the release contract");
  const stage = mkdtempSync(join(tmpdir(), "catpuccin-release-"));
  const artifacts = [];
  try {
    const data = join(stage, "data");
    const extensionData = join(stage, "extension");
    command(process.execPath, [join(ROOT, "native/build/build-css.mjs"), "--all", "--fresh-generic", "--data-dir", data], { stdio: "inherit" });
    command(process.execPath, [join(ROOT, "native/build/build-flavors.mjs"), "--data-dir", data, "--extension-dir", extensionData], { stdio: "inherit" });
    if (!nativeOnly) {
      if (extension) {
        extension = resolve(extension);
        if (extension !== join(out, XPI)) copyFileSync(extension, join(out, XPI));
      } else {
        command(process.execPath, [join(ROOT, "tools/native/package-extension.mjs"), "--out", out], { stdio: "inherit" });
      }
      if (!existsSync(join(out, XPI))) throw new Error(`Extension packager did not produce ${XPI}`);
      const bundledFlavors = command("unzip", ["-p", join(out, XPI), "flavors.js"], { encoding: null });
      if (!bundledFlavors.equals(readFileSync(join(extensionData, "flavors.js")))) throw new Error("Extension palette differs from the freshly compiled source palette");
    }
    const goroot = command("go", ["env", "GOROOT"], { env: goEnv }).trim();
    for (const arch of RELEASE.architectures) {
      const tree = join(stage, arch);
      mkdirSync(join(tree, "bin"), { recursive: true });
      const binary = join(tree, "bin/catpuccin-stylus");
      const buildArgs = ["-C", join(ROOT, "native/go"), "build", ...(rebuild ? ["-a"] : []), "-trimpath", "-buildvcs=false", "-tags", RELEASE.buildTags.join(","), "-ldflags=-s -w -buildid=", "-o", binary, "./cmd/catpuccin-stylus"];
      command("go", buildArgs, { env: { ...goEnv, GOARCH: arch } });
      chmodSync(binary, 0o755);
      const share = "share/catpuccin-stylus";
      for (const unit of ["catpuccin-stylus.service", "catpuccin-stylus.socket"]) copy(tree, join(ROOT, "native/systemd", unit), `${share}/systemd/${unit}`);
      for (const name of ["flavors.json", "routing.json", "generic.json"]) copy(tree, join(data, name), `${share}/${name}`);
      for (const name of files(join(data, "generated"))) {
        if (!name.endsWith(".css")) throw new Error(`Unexpected generated release input: ${name}`);
        copy(tree, join(data, "generated", name), `${share}/generated/${name}`);
      }
      const doc = "share/doc/catpuccin-stylus";
      for (const name of ["README.md", "LICENSE"]) copy(tree, join(ROOT, name), `${doc}/${name}`);
      copy(tree, join(ROOT, "docs/native/release.md"), `${doc}/release.md`);
      copy(tree, join(ROOT, "native/release/THIRD_PARTY_NOTICES.txt"), `${doc}/THIRD_PARTY_NOTICES.txt`);
      copy(tree, join(goroot, "LICENSE"), `${doc}/GO-LICENSE`);
      if (!nativeOnly) copy(tree, join(out, XPI), `${share}/extension/${XPI}`);
      const names = files(tree);
      const entries = names.map((path) => {
        const body = readFileSync(join(tree, path));
        return { path, size: body.length, mode: path === "bin/catpuccin-stylus" ? "0755" : "0644", sha256: sha256(body) };
      });
      const tar = command("tar", ["--format=ustar", "--sort=name", "--mtime=@0", "--owner=0", "--group=0", "--numeric-owner", "--no-recursion", "-C", tree, "-cf", "-", "--", ...names], { encoding: null });
      const bytes = gzipSync(tar, { level: 9 });
      const name = `${STEM}-linux-${arch}.tar.gz`;
      writeFileSync(join(out, name), bytes);
      artifacts.push({ name, size: bytes.length, sha256: sha256(bytes), os: "linux", arch, binaryVersion: RELEASE.version, runtimeVerification: "not run by packager", entries });
      rmSync(tree, { recursive: true, force: true });
    }
    if (!nativeOnly) {
      const body = readFileSync(join(out, XPI));
      artifacts.push({ name: XPI, size: body.length, sha256: sha256(body), signed: false, extensionId: RELEASE.extensionId });
    }
    const metadata = { schema: 1, application: "Catpuccin-Stylus Native", version: RELEASE.version, protocol: RELEASE.protocol, extensionId: RELEASE.extensionId, complete: !nativeOnly, goToolchain: RELEASE.goToolchain, cgoEnabled: false, trimpath: true, buildVcs: false, buildTags: RELEASE.buildTags, archiveTimestamp: 0, artifacts };
    const metadataBytes = Buffer.from(`${JSON.stringify(metadata, null, 2)}\n`);
    writeFileSync(join(out, METADATA), metadataBytes);
    const sums = [...artifacts.map(({ name, sha256: hash }) => ({ name, hash })), { name: METADATA, hash: sha256(metadataBytes) }].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    writeFileSync(join(out, "SHA256SUMS"), sums.map(({ name, hash }) => `${hash}  ${name}\n`).join(""));
    return metadata;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function main() {
  const options = {};
  const args = process.argv.slice(2);
  while (args.length) {
    const arg = args.shift();
    if (arg === "--out" || arg === "--extension") {
      if (!args[0]) throw new Error(`${arg} requires a path`);
      options[arg === "--out" ? "out" : "extension"] = args.shift();
    } else if (arg === "--native-only") options.nativeOnly = true;
    else if (arg === "--rebuild") options.rebuild = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  const result = packageRelease(options);
  console.log(`Packaged Native ${result.version} with ${result.goToolchain}: ${result.artifacts.map((artifact) => artifact.name).join(", ")}${result.complete ? "" : " (native-only; no extension)"}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
