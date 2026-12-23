import { supabase } from "./supabaseClient";
import { isNativeApp } from "./native";

export async function createInstallNotification(profileId: string) {
  // The App Store app is already installed.
  if (isNativeApp) return;

  // Check if one already exists so we don't duplicate
  const { data: existing } = await supabase
    .from("notifications")
    .select("id")
    .eq("profile_id", profileId)
    .eq("type", "install_prompt")
    .maybeSingle();

  if (existing) return;

  // iPhone: point to the App Store app. Android: add the website to the
  // Home Screen until the Play Store app is out.
  const iPhone = /iphone|ipad|ipod/i.test(navigator.userAgent);
  await supabase.from("notifications").insert({
    profile_id: profileId,
    title: iPhone ? "Get the Billio iPhone app" : "Add Billio to your Home Screen",
    message: iPhone
      ? "Billio is now on the App Store. Sign in with the same account and get notifications on your phone."
      : "Get the full app experience — faster access, works like a native app. Tap to set up in 3 steps.",
    type: "install_prompt",
    is_read: false,
  });
}