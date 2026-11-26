import { Capacitor } from "@capacitor/core";

// True only inside the App Store app (Capacitor). Always false on the website,
// so anything gated on it leaves the web app exactly as it was.
export const isNativeApp = Capacitor.isNativePlatform();

export const SITE_URL = "https://www.mybillioapp.com";

// Runs once before React renders. The `native-app` class on <html> scopes all
// app-only CSS (src/styles/native.css). viewport-fit=cover makes iOS report
// the notch and home-bar sizes through env(safe-area-inset-*), which that CSS
// uses for spacing.
export function setUpNativeShell() {
  if (!isNativeApp) return;
  document.documentElement.classList.add("native-app");
  document
    .querySelector('meta[name="viewport"]')
    ?.setAttribute("content", "width=device-width, initial-scale=1.0, viewport-fit=cover");
}

// Base for links that leave the app, like the ones in sign-up and
// password-reset emails. Inside the app, window.location.origin is
// capacitor://localhost, which an email link can't open, so those links point
// at the website. On the website this is the same origin as before.
export function linkOrigin() {
  return isNativeApp ? SITE_URL : window.location.origin;
}

// ── App-only helpers ─────────────────────────────────────────────────────────
// The plugins are imported on first use, so the website never downloads them.

// Opens a web page (e.g. an invoice PDF) in an in-app Safari sheet.
export async function openInAppBrowser(url: string) {
  const { Browser } = await import("@capacitor/browser");
  await Browser.open({ url });
}

// Hands a file to the iOS share sheet (Save to Files, Mail, Messages,
// AirDrop...). WKWebView ignores <a download>, so this replaces downloads.
// Closing the sheet without picking anything is not an error.
export async function shareFile(filename: string, data: Blob | string) {
  const [{ Filesystem, Directory, Encoding }, { Share }] = await Promise.all([
    import("@capacitor/filesystem"),
    import("@capacitor/share"),
  ]);
  const path = filename.replace(/[/\\:]/g, "-");
  const { uri } =
    typeof data === "string"
      ? await Filesystem.writeFile({ path, data, directory: Directory.Cache, encoding: Encoding.UTF8 })
      : await Filesystem.writeFile({ path, data: await blobToBase64(data), directory: Directory.Cache });
  try {
    await Share.share({ title: path, files: [uri] });
  } catch (error) {
    if (error instanceof Error && /cancel/i.test(error.message)) return;
    throw error;
  }
}

// Shares text (and an optional link) through the native iOS share sheet.
// Plain text there offers Messages, Mail, Copy and so on; the browser's
// navigator.share inside the app only offered saving the text as a file.
// Resolves false when the sheet is closed without sharing.
export async function shareText(options: { title?: string; text: string; url?: string }) {
  const { Share } = await import("@capacitor/share");
  try {
    await Share.share(options);
    return true;
  } catch (error) {
    if (error instanceof Error && /cancel/i.test(error.message)) return false;
    throw error;
  }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
