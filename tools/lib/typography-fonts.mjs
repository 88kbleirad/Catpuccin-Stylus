import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export const mapleFamilies = ["Maple Mono NF CN", "Maple Mono NF", "Maple Mono CN", "Maple Mono", "Maple Mono NL"];

export function fontList(env, pattern = "") {
  return execFileSync("fc-list", [pattern, "-f", "%{family[0]}|%{postscriptname}|%{fontversion}\n"], { env, encoding: "utf8" })
    .trimEnd()
    .split("\n")
    .filter(Boolean)
    .sort();
}

// Apply the same system substitutions in both runs, excluding even system-wide
// Maple installs from the second. A fresh HOME alone cannot guarantee that.
export async function fontEnvironments(workRoot) {
  const installed = fontList(process.env);
  for (const style of ["Regular", "Bold", "Italic"]) {
    if (!installed.some((line) => line.startsWith(`Maple Mono NF CN|MapleMono-NF-CN-${style}|`))) {
      throw new Error(`Maple Mono NF CN ${style} unavailable in fc-list. Run bash tools/install-typography-fonts.sh`);
    }
  }
  const config = join(workRoot, "without-maple.conf");
  const base = (process.env.FONTCONFIG_FILE ?? "/etc/fonts/fonts.conf").replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  const reject = mapleFamilies.map((family) => `<pattern><patelt name="family"><string>${family}</string></patelt></pattern>`).join("\n");
  await writeFile(config, `<fontconfig><include>${base}</include><selectfont><rejectfont>${reject}</rejectfont></selectfont></fontconfig>`);
  const missing = { ...process.env, FONTCONFIG_FILE: config };
  const fallback = fontList(missing);
  if (!fallback.length || fallback.some((line) => /^Maple Mono/.test(line))) throw new Error("Fontconfig did not isolate the non-Maple fonts");
  return { installed, missing };
}
