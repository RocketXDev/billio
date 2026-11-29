// Identifies the native side of the iPhone app: Capacitor itself plus every
// installed Capacitor plugin and its exact version. A live update (web code
// downloaded by the app, see scripts/build-app-update.mjs) is only installed
// by an app whose fingerprint matches the one the update was built with, so
// new web code never calls a plugin the installed app doesn't have.
//
// Used in two places that must agree:
//   capacitor.config.ts           bakes it into the app (CapacitorUpdater.version)
//   scripts/build-app-update.mjs  writes it into the live-update manifest
//
// Bump NATIVE_EPOCH if native code ever exposes something new to the web code
// without a plugin change (none does today), to stop older apps taking updates.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const NATIVE_EPOCH = 1;
const ALWAYS_NATIVE = new Set(["@capacitor/core", "@capacitor/ios"]);

export function nativeFingerprint(root = process.cwd()) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const parts = [`epoch:${NATIVE_EPOCH}`];
  for (const name of Object.keys(pkg.dependencies ?? {}).sort()) {
    const file = join(root, "node_modules", name, "package.json");
    if (!existsSync(file)) continue;
    const dep = JSON.parse(readFileSync(file, "utf8"));
    // Capacitor plugins declare a `capacitor` section in their package.json.
    if (ALWAYS_NATIVE.has(name) || dep.capacitor) parts.push(`${name}@${dep.version}`);
  }
  const hash = createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 12);
  // Semver-shaped so the plugin's version parsing accepts it.
  return `1.0.0-native.${hash}`;
}

// `node scripts/native-fingerprint.mjs` prints it and what it's made of.
if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(nativeFingerprint());
}
