import { Capacitor } from "@capacitor/core";

// True only inside the App Store app (Capacitor). Always false on the website,
// so anything gated on it leaves the web app exactly as it was.
export const isNativeApp = Capacitor.isNativePlatform();

export const SITE_URL = "https://www.mybillioapp.com";

// Billio on the App Store (also in public/app-config.json for the update screen).
export const APP_STORE_URL = "https://apps.apple.com/app/id6839759457";

// Runs once before React renders. The `native-app` class on <html> scopes all
// app-only CSS (src/styles/native.css). viewport-fit=cover makes iOS report
// the notch and home-bar sizes through env(safe-area-inset-*), which that CSS
// uses for spacing; maximum-scale=1 stops zooming, which native apps don't do.
export function setUpNativeShell() {
  if (!isNativeApp) return;
  document.documentElement.classList.add("native-app");
  document
    .querySelector('meta[name="viewport"]')
    ?.setAttribute(
      "content",
      "width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover",
    );
  setUpKeyboard().catch(() => undefined);
  closeKeyboardOnTapOutside();
  nextFieldOnReturn();
  hapticOnSwitches();
}

// Keyboard, as in native apps. The screen keeps its size and the keyboard
// slides up over it; the moment it starts moving we get its height:
// - `--kb` on <html> is set to that height and `keyboard-open` is added
//   (styles/native.css hides the tab bar and adds room to scroll the page).
// - The popup being typed in gets `kb-lift`: its bottom edge slides up with the
//   keyboard, on the keyboard's own timing, and a tall sheet stops below the
//   clock and scrolls inside (styles/native.css).
// - On a page, the field being typed in is scrolled just above the keyboard.
// The bar above the keyboard (< > Done) stays: its arrows move between fields
// and its Done closes date and dropdown pickers. The keyboard plugin hides it
// when it loads, so it's switched back on here.
const TYPING = "input, textarea, [contenteditable='true']";
const KEYBOARD_MOTION_MS = 350;
let keyboardHeight = 0;

async function setUpKeyboard() {
  const { Keyboard } = await import("@capacitor/keyboard");
  await Keyboard.setAccessoryBarVisible({ isVisible: true });
  const html = document.documentElement;
  await Keyboard.addListener("keyboardWillShow", ({ keyboardHeight: height }) => {
    keyboardHeight = height;
    html.style.setProperty("--kb", `${height}px`);
    html.classList.add("keyboard-open");
    const field = document.activeElement as HTMLElement | null;
    if (field?.matches(TYPING)) keepFieldVisible(field, true);
  });
  await Keyboard.addListener("keyboardWillHide", () => {
    keyboardHeight = 0;
    html.style.setProperty("--kb", "0px");
    html.classList.remove("keyboard-open");
  });
  // Moving to another field (Next, or a tap) while the keyboard is up.
  document.addEventListener("focusin", (event) => {
    const field = event.target as HTMLElement | null;
    if (keyboardHeight > 0 && field?.matches?.(TYPING)) keepFieldVisible(field, false);
  });
}

// The outermost fixed-position element around a field: the popup it's in.
function popupAround(field: HTMLElement): HTMLElement | null {
  let popup: HTMLElement | null = null;
  for (let el = field.parentElement; el && el !== document.body; el = el.parentElement) {
    if (getComputedStyle(el).position === "fixed") popup = el;
  }
  return popup;
}

function keepFieldVisible(field: HTMLElement, keyboardJustOpened: boolean) {
  const popup = popupAround(field);
  if (popup) {
    // The popup slides up with the keyboard; once it's there, scroll the field
    // into the part of the sheet that's still showing.
    popup.classList.add("kb-lift");
    if (getComputedStyle(popup).display.includes("flex")) popup.classList.add("kb-lift-sheet");
    setTimeout(
      () => field.scrollIntoView({ block: "nearest", behavior: "smooth" }),
      keyboardJustOpened ? KEYBOARD_MOTION_MS : 0,
    );
    return;
  }
  // A page: scroll only as far as needed for the field to sit just above the
  // keyboard (never to the middle of the screen), alongside the keyboard.
  requestAnimationFrame(() => {
    const visibleBottom = window.innerHeight - keyboardHeight - 16;
    const overlap = field.getBoundingClientRect().bottom - visibleBottom;
    if (overlap > 0) window.scrollBy({ top: overlap, behavior: "smooth" });
  });
}

// Tapping anywhere outside a field closes the keyboard (there's no "Done"
// button). Taps inside the field's own wrapper (e.g. the show-password eye)
// keep it open.
function closeKeyboardOnTapOutside() {
  const fields = "input, textarea, select, [contenteditable='true']";
  document.addEventListener(
    "touchstart",
    (event) => {
      const active = document.activeElement as HTMLElement | null;
      if (!active?.matches(fields)) return;
      const target = event.target as Element | null;
      if (!target || target.closest(fields) || target.closest("label") || active.parentElement?.contains(target)) return;
      active.blur();
    },
    { passive: true },
  );
}

// The Return key says "Next" and moves to the next field in the form, as in
// iOS apps, so the keyboard stays up from field to field. The form's last
// field keeps the usual Return (submits the form, or "done").
const TYPING_FIELDS =
  'input:not([type]), input[type="text"], input[type="email"], input[type="password"], ' +
  'input[type="tel"], input[type="number"], input[type="url"], input[type="search"], textarea';

function nextTypingField(field: HTMLElement): HTMLElement | null {
  const form = field.closest("form");
  if (!form) return null;
  const all = Array.from(form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(TYPING_FIELDS)).filter(
    (el) => !el.disabled && !el.readOnly && el.offsetParent !== null,
  );
  return all[all.indexOf(field as HTMLInputElement) + 1] ?? null;
}

function nextFieldOnReturn() {
  document.addEventListener("focusin", (event) => {
    const field = event.target as HTMLElement | null;
    // Text areas keep Return for new lines.
    if (!field?.matches?.(TYPING_FIELDS) || field.tagName === "TEXTAREA") return;
    if (field.hasAttribute("data-auto-enterkeyhint") || !field.hasAttribute("enterkeyhint")) {
      if (nextTypingField(field)) {
        field.setAttribute("enterkeyhint", "next");
        field.setAttribute("data-auto-enterkeyhint", "");
      } else if (field.hasAttribute("data-auto-enterkeyhint")) {
        field.removeAttribute("enterkeyhint");
        field.removeAttribute("data-auto-enterkeyhint");
      }
    }
  });
  document.addEventListener("keydown", (event) => {
    const field = event.target as HTMLElement | null;
    if (event.key !== "Enter" || field?.getAttribute("enterkeyhint") !== "next") return;
    if (!field.hasAttribute("data-auto-enterkeyhint")) return;
    const next = nextTypingField(field);
    if (!next) return;
    event.preventDefault();
    next.focus();
  });
}

// iOS switches give a light tap when flipped.
function hapticOnSwitches() {
  document.addEventListener("change", (event) => {
    const target = event.target as HTMLInputElement | null;
    if (target?.matches?.('input[type="checkbox"]')) haptic("light");
  });
}

/** Native feedback: a light tap, or the success / warning / error pattern. */
export function haptic(kind: "light" | "success" | "warning" | "error") {
  if (!isNativeApp) return;
  import("@capacitor/haptics")
    .then(({ Haptics, ImpactStyle, NotificationType }) =>
      kind === "light"
        ? Haptics.impact({ style: ImpactStyle.Light })
        : Haptics.notification({
            type:
              kind === "success"
                ? NotificationType.Success
                : kind === "warning"
                  ? NotificationType.Warning
                  : NotificationType.Error,
          }),
    )
    .catch(() => undefined);
}

// The launch screen stays up (capacitor.config.ts) until React has drawn the
// first screen, then fades out: no blank flash between the two.
export function hideSplashWhenReady() {
  if (!isNativeApp) return;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      import("@capacitor/splash-screen")
        .then(({ SplashScreen }) => SplashScreen.hide({ fadeOutDuration: 200 }))
        .catch(() => undefined);
    }),
  );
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

// Sign-in fields inside the app: iOS Passwords autofill, and no capitalised
// first letter in email addresses. Empty on the website, so its login and
// sign-up pages keep behaving exactly as before.
export const appFieldProps = {
  email: isNativeApp
    ? ({ autoComplete: "username", autoCapitalize: "none", autoCorrect: "off", spellCheck: false, inputMode: "email" } as const)
    : {},
  currentPassword: isNativeApp ? ({ autoComplete: "current-password" } as const) : {},
  newPassword: isNativeApp ? ({ autoComplete: "new-password" } as const) : {},
  name: isNativeApp ? ({ autoComplete: "name", autoCapitalize: "words" } as const) : {},
};
