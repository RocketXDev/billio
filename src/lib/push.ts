// iPhone push notifications (App Store app only; every function is a no-op on
// the website). The phone's token is saved with register_device_token, and the
// database pushes new bell notifications to it (supabase/sql/push_notifications.sql).
// The plugin is imported on first use, so the website never downloads it.

import type { PushNotificationsPlugin } from "@capacitor/push-notifications";
import { isNativeApp } from "./native";
import { confirmDialog, showWarning } from "./notify";
import { supabase } from "./supabaseClient";

export type PushPermission = "granted" | "denied" | "prompt" | "unsupported";

const TOKEN_KEY = "billio_push_token";

// Returns the module, never the plugin itself: Capacitor plugins answer every
// property (including `.then`), so returning one from an async function makes
// JavaScript treat it as a promise ("PushNotifications.then() is not implemented").
const pushModule = () => import("@capacitor/push-notifications");

let listening = false;

// Call whenever a coach signs in (and on launch when already signed in). Sets
// up the listeners once and, when notifications are allowed, re-registers so
// the token is saved for whoever is signed in now (tokens can also change).
export async function startPush(openLink: (path: string) => void) {
  if (!isNativeApp) return;
  const { PushNotifications: push } = await pushModule();
  if (!listening) {
    listening = true;
    await addListeners(push, openLink);
  }
  if ((await push.checkPermissions()).receive === "granted") await push.register();
}

async function addListeners(push: PushNotificationsPlugin, openLink: (path: string) => void) {
  await push.addListener("registration", async ({ value }) => {
    try {
      localStorage.setItem(TOKEN_KEY, value);
    } catch {
      // Storage blocked: logging out just won't remove the token from the server.
    }
    const { error } = await supabase.rpc("register_device_token", { p_token: value });
    if (error) console.warn("[push] Couldn't save the push token:", error.message);
    else console.info("[push] Push token saved for the signed-in account");
  });

  await push.addListener("registrationError", ({ error }) => {
    console.warn("[push] Push registration failed:", error);
  });

  // Tapping a notification opens the page it's about.
  await push.addListener("pushNotificationActionPerformed", ({ notification }) => {
    const link = notification.data?.link;
    if (typeof link === "string" && link.startsWith("/") && !link.startsWith("//")) openLink(link);
  });
}

export async function pushPermission(): Promise<PushPermission> {
  if (!isNativeApp) return "unsupported";
  const { PushNotifications: push } = await pushModule();
  const { receive } = await push.checkPermissions();
  return receive === "granted" ? "granted" : receive === "denied" ? "denied" : "prompt";
}

// Shows iOS's "Allow notifications?" prompt (only the first time; after a
// "Don't Allow" iOS only lets the coach change it in Settings).
export async function enablePush(): Promise<PushPermission> {
  if (!isNativeApp) return "unsupported";
  const { PushNotifications: push } = await pushModule();
  const { receive } = await push.requestPermissions();
  if (receive !== "granted") return receive === "denied" ? "denied" : "prompt";
  await push.register();
  return "granted";
}

// Asks once per phone, in the app, whether to turn notifications on, so every
// coach can get payment alerts (a parent paid by card, tapped I've paid, or
// replied PAID), whichever way they chose to get reminders. Only when iOS
// hasn't asked yet; "Not now" isn't asked again (Settings → Notifications has
// a Turn on button). Called when onboarding is saved, and on the Dashboard for
// coaches who finished onboarding before this existed.
const ASKED_KEY = "billio_push_asked";
let asking = false;

export async function askForPushOnce() {
  if (!isNativeApp || asking) return;
  try {
    if (localStorage.getItem(ASKED_KEY)) return;
  } catch {
    return; // Storage blocked: don't risk asking every time.
  }
  asking = true;
  try {
    if ((await pushPermission()) !== "prompt") return;
    try {
      localStorage.setItem(ASKED_KEY, "1");
    } catch {
      return;
    }
    const yes = await confirmDialog({
      title: "Get notified when parents pay?",
      message:
        "Billio can let you know on this iPhone when a parent pays an invoice or marks it paid. You can change this any time in Settings.",
      confirmLabel: "Turn on",
      cancelLabel: "Not now",
    });
    if (yes) await enablePush();
  } catch (error) {
    console.warn("[push] Couldn't ask about notifications:", error);
  } finally {
    asking = false;
  }
}

// Before signing out: stop sending this coach's notifications to this phone.
// Never throws, so logging out always works.
export async function forgetPushToken() {
  if (!isNativeApp) return;
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    if (token) await supabase.rpc("unregister_device_token", { p_token: token });
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Offline or storage blocked: send-push drops the token if it ever fails.
  }
}

// ── "App notifications" for the coach's own Billio messages ─────────────────
// coaches.preferred_communication can be "app": the invoice-review reminder
// and the auto-send summary arrive as push notifications (with email as the
// fallback when no phone is registered). Only the App Store app offers it; the
// website lists it only for a coach who already chose it, so it shows as selected.
export function communicationChoices(current: string): string[] {
  const base = ["email", "text", "both"];
  return isNativeApp || current === "app" ? [...base, "app"] : base;
}

// Picking "app" first asks iOS for permission. Returns whether it can be used.
export async function canUseAppNotifications(): Promise<boolean> {
  if (!isNativeApp) return false;
  const state = await enablePush();
  if (state === "granted") return true;
  showWarning(
    "Notifications are off for Billio. To use them, open the iPhone Settings app, then Billio, then Notifications, and turn them on.",
    "Notifications are off",
  );
  return false;
}
