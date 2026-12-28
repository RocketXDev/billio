// Live updates for the iPhone app. Runs on Vercel right after the website
// build (vercel.json buildCommand), so every production deploy also publishes
// the same web code for the app:
//
//   dist/app-update/bundle-<version>.zip   the app's web files (dist/ without
//                                          the website-only folders)
//   dist/app-update/manifest.json          { version, url, checksum, native }
//
// The app checks the manifest on launch (src/lib/appUpdates.ts), downloads a
// new bundle in the background and switches to it the next time it starts.
//
// Never fails the website deploy: if anything is missing it prints why and
// publishes no app update (phones keep the code they have).
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { zipSync } from "fflate";
import { loadEnv } from "vite";
import { nativeFingerprint } from "./native-fingerprint.mjs";

const DIST = "dist";
const OUT = join(DIST, "app-update");
// Same folders scripts/prune-ios-dist.mjs leaves out of the App Store build.
const WEBSITE_ONLY = new Set(["media", "original", "screenshots", "android", "ios", "download", "email", "app-update"]);

function codeTime() {
  try {
    return execSync("git log -1 --format=%cI", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || new Date().toISOString();
  } catch {
    return new Date().toISOString();
  }
}

function skip(reason) {
  console.log(`App live update not published: ${reason}`);
  process.exit(0);
}

try {
  // Preview deploys don't publish to phones (the app only reads production).
  if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== "production") {
    skip(`this is a ${process.env.VERCEL_ENV} deploy.`);
  }
  if (!existsSync(join(DIST, "index.html"))) skip("dist/index.html is missing (did the build run?).");

  // The app talks to production: same checks as scripts/check-ios-env.mjs,
  // against the settings this build actually used (Vercel's environment).
  const env = loadEnv("production", process.cwd(), "VITE_");
  const problems = [];
  if (!String(env.VITE_STRIPE_PUBLISHABLE_KEY ?? "").startsWith("pk_live_")) problems.push("VITE_STRIPE_PUBLISHABLE_KEY isn't the live key");
  if (!String(env.VITE_REVENUECAT_IOS_KEY ?? "").startsWith("appl_")) problems.push("VITE_REVENUECAT_IOS_KEY (appl_…) isn't set");
  if (!String(env.VITE_PAYMENTS_COACH_IDS ?? "").trim()) problems.push("VITE_PAYMENTS_COACH_IDS is empty");
  if (!String(env.VITE_SUPABASE_URL ?? "").startsWith("https://")) problems.push("VITE_SUPABASE_URL is missing");
  if (String(env.VITE_APP_UPDATE_BASE ?? "").trim()) problems.push("VITE_APP_UPDATE_BASE is set (simulator testing only)");
  if (problems.length) skip(`${problems.join("; ")}. Add them in Vercel → Settings → Environment Variables.`);

  // Collect the app's files.
  const files = {};
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const rel = relative(DIST, path).split(sep).join("/");
      if ((dir === DIST && WEBSITE_ONLY.has(name)) || name === ".DS_Store") continue;
      if (statSync(path).isDirectory()) walk(path);
      else files[rel] = new Uint8Array(readFileSync(path));
    }
  };
  walk(DIST);

  // The version is the content's hash: a redeploy of identical code isn't a
  // new update. Fixed zip dates keep the zip identical for identical content.
  const contentHash = createHash("sha256");
  for (const [rel, data] of Object.entries(files)) contentHash.update(rel).update(data);
  const version = `web-${contentHash.digest("hex").slice(0, 12)}`;

  const zip = zipSync(
    Object.fromEntries(Object.entries(files).map(([rel, data]) => [rel, [data, { mtime: new Date("2026-01-01T00:00:00Z") }]])),
    { level: 9 },
  );
  const checksum = createHash("sha256").update(zip).digest("hex");

  mkdirSync(OUT, { recursive: true });
  const zipName = `bundle-${version}.zip`;
  writeFileSync(join(OUT, zipName), zip);
  const manifest = {
    version,
    url: `/app-update/${zipName}`,
    checksum,
    native: nativeFingerprint(),
    // When this code was committed (same as __APP_CODE_TIME__ in vite.config.ts):
    // apps running newer code, like a TestFlight build ahead of the website,
    // don't take it.
    codeTime: codeTime(),
    builtAt: new Date().toISOString(),
    commit: (process.env.VERCEL_GIT_COMMIT_SHA ?? "").slice(0, 7) || undefined,
  };
  writeFileSync(join(OUT, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(
    `App live update published: ${version} (${Object.keys(files).length} files, ${(zip.length / 1024 / 1024).toFixed(1)} MB) for native ${manifest.native}.`,
  );
} catch (error) {
  skip(`unexpected error: ${error instanceof Error ? error.message : String(error)}`);
}
