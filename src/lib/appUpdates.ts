// Live updates and the minimum-version check (App Store app only; every
// function is a no-op on the website). Plugins are imported on first use.
//
// Live updates: every production website deploy also publishes the app's web
// code (scripts/build-app-update.mjs → /app-update/manifest.json). The app
// checks on launch and when it comes back to the screen, and downloads a newer
// bundle in the background. It switches to it only on a fresh launch, while
// the launch screen still covers everything (applyDownloadedUpdate), so
// nothing ever reloads under the coach mid-task. An update is only taken by an
// app with the same native plugins (manifest.native,
// scripts/native-fingerprint.mjs). If a new bundle doesn't call
// confirmAppLoaded() within 10 s of starting, the plugin puts the previous one
// back and it isn't tried again (capacitor.config.ts → CapacitorUpdater).
//
// Minimum version: /app-config.json on the website (public/app-config.json)
// sets the oldest App Store build that may still be used; older builds show
// the "Update Billio" screen (components/UpdateGate).

import { isNativeApp, SITE_URL } from "./native";

// Returns the module, never the plugin itself (see CLAUDE.md: Capacitor
// plugins look like promises to `await`).
const updaterModule = () => import("@capgo/capacitor-updater");

// Where the manifest and app-config.json come from: the website. Testing only:
// VITE_APP_UPDATE_BASE points a simulator build at a local server
// (scripts/check-ios-env.mjs refuses to build the App Store app with it set).
const BASE = String(import.meta.env.VITE_APP_UPDATE_BASE || SITE_URL);

type Manifest = { version: string; url: string; checksum: string; native: string; codeTime?: string };

// When the running code was committed (vite.config.ts).
declare const __APP_CODE_TIME__: string;

const CHECK_EVERY_MS = 10 * 60 * 1000;
const APPLY_CHECK_LIMIT_MS = 1500;
let checking = false;

// Timestamps kept in localStorage, which survives the reload into new code.
const SWITCHED_KEY = "billio-update-switched-at";
const SWITCH_GUARD_MS = 60 * 1000;
const DOWNLOADING_KEY = "billio-update-downloading-at";
const DOWNLOAD_GUARD_MS = 2 * 60 * 1000;

function readStamp(key: string) {
  try {
    return Number(localStorage.getItem(key) ?? 0);
  } catch {
    return 0;
  }
}

function writeStamp(key: string, value = Date.now()) {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // Storage blocked: the in-memory guards still apply.
  }
}
let lastCheck = 0;

/** On a fresh launch, before the launch screen fades: switches to web code
 *  downloaded earlier, if any. Resolves true when the app is about to reload
 *  into it (the launch screen stays up until the new code hides it). Never
 *  takes longer than 1.5 s, so it can't hold up the launch. */
export async function applyDownloadedUpdate(): Promise<boolean> {
  if (!isNativeApp) return false;
  // Never switch twice in a row: if the code we just switched to wants to
  // switch again (e.g. two copies of one update), open normally instead.
  if (Date.now() - readStamp(SWITCHED_KEY) < SWITCH_GUARD_MS) return false;
  const attempt = (async () => {
    const { CapacitorUpdater } = await updaterModule();
    const [{ bundles }, { bundle }] = await Promise.all([CapacitorUpdater.list(), CapacitorUpdater.current()]);
    // Downloaded and never started yet ("pending"), and not the version
    // already running (a second copy of it); the newest one wins.
    const waiting = bundles
      .filter((b) => b.status === "pending" && b.id !== bundle.id && b.version !== bundle.version)
      .sort((a, b) => b.downloaded.localeCompare(a.downloaded))[0];
    if (!waiting) return false;
    writeStamp(SWITCHED_KEY);
    await CapacitorUpdater.set({ id: waiting.id });
    return true;
  })().catch((error) => {
    console.warn("[update] Couldn't switch to the downloaded update:", error);
    return false;
  });
  const limit = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), APPLY_CHECK_LIMIT_MS));
  return Promise.race([attempt, limit]);
}

/** Tells the plugin this bundle started fine, so it's kept. Call once the
 *  first screen has drawn. */
export async function confirmAppLoaded() {
  if (!isNativeApp) return;
  try {
    const { CapacitorUpdater } = await updaterModule();
    await CapacitorUpdater.notifyAppReady();
    // Leftover copies of the version now running (from a doubled download)
    // are never needed: remove them.
    const [{ bundles }, { bundle }] = await Promise.all([CapacitorUpdater.list(), CapacitorUpdater.current()]);
    for (const extra of bundles) {
      if (extra.id !== bundle.id && extra.version === bundle.version && extra.status !== "deleted") {
        await CapacitorUpdater.delete({ id: extra.id }).catch(() => undefined);
      }
    }
  } catch (error) {
    console.warn("[update] notifyAppReady failed:", error);
  }
}

function isManifest(value: unknown): value is Manifest {
  const m = value as Partial<Manifest> | null;
  return !!m && [m.version, m.url, m.checksum, m.native].every((field) => typeof field === "string" && field.length > 0);
}

/** Looks for newer web code and downloads it for the next launch. Quiet:
 *  offline or anything unexpected just means no update this time. */
export async function checkForAppUpdate() {
  if (!isNativeApp || checking || Date.now() - lastCheck < CHECK_EVERY_MS) return;
  checking = true;
  lastCheck = Date.now();
  try {
    const response = await fetch(`${BASE}/app-update/manifest.json`, { cache: "no-store" });
    if (!response.ok) return;
    const manifest: unknown = await response.json();
    if (!isManifest(manifest)) return;

    const { CapacitorUpdater } = await updaterModule();
    const [{ version: native }, { bundle }] = await Promise.all([
      CapacitorUpdater.getBuiltinVersion(),
      CapacitorUpdater.current(),
    ]);
    // Built for different native plugins: wait for the App Store update.
    if (manifest.native !== native) return;
    // Already running it.
    if (bundle.version === manifest.version) return;
    // Never go back to older code: e.g. a TestFlight or development build made
    // from code that isn't on the website yet.
    const published = Date.parse(manifest.codeTime ?? "");
    const running = Date.parse(__APP_CODE_TIME__);
    if (!(published > running)) return;

    // One download at a time, even across reloads.
    if (Date.now() - readStamp(DOWNLOADING_KEY) < DOWNLOAD_GUARD_MS) return;
    const { bundles } = await CapacitorUpdater.list();
    const earlier = bundles.find((b) => b.version === manifest.version);
    // Already downloaded and waiting, or it failed to start before and was
    // rolled back (not tried again).
    if (earlier && earlier.status !== "deleted") return;
    writeStamp(DOWNLOADING_KEY);
    const downloaded = await CapacitorUpdater.download({
      url: new URL(manifest.url, BASE).href,
      version: manifest.version,
      checksum: manifest.checksum,
    });
    // Older downloads that never got started are superseded.
    for (const old of bundles) {
      if (old.status === "pending" && old.id !== downloaded.id && old.id !== bundle.id) {
        await CapacitorUpdater.delete({ id: old.id }).catch(() => undefined);
      }
    }
    writeStamp(DOWNLOADING_KEY, 0);
    console.info(`[update] ${manifest.version} downloaded; it starts on the next fresh launch`);
  } catch (error) {
    console.warn("[update] Update check failed:", error);
  } finally {
    checking = false;
  }
}

// ── Minimum version ─────────────────────────────────────────────────────────

export type UpdateRequirement = { message: string; appStoreUrl: string };

/** Returns what to show when this App Store build is older than the minimum
 *  in /app-config.json, otherwise null (also when offline: never blocks). */
export async function requiredAppUpdate(): Promise<UpdateRequirement | null> {
  if (!isNativeApp) return null;
  try {
    const response = await fetch(`${BASE}/app-config.json`, { cache: "no-store" });
    if (!response.ok) return null;
    const ios = (await response.json())?.ios;
    const minimumBuild = Number(ios?.minimumBuild);
    if (!Number.isFinite(minimumBuild) || minimumBuild <= 0) return null;
    // Without a link there'd be no way out of the screen: never block then.
    const appStoreUrl = typeof ios.appStoreUrl === "string" ? ios.appStoreUrl.trim() : "";
    if (!appStoreUrl.startsWith("https://")) return null;
    const { App } = await import("@capacitor/app");
    const { build } = await App.getInfo();
    if (Number(build) >= minimumBuild) return null;
    return {
      message:
        typeof ios.message === "string" && ios.message.trim()
          ? ios.message
          : "This version of Billio is out of date. Update it from the App Store to keep using Billio.",
      appStoreUrl,
    };
  } catch {
    return null;
  }
}
