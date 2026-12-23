// Keeps the screen on during a video call, so the phone doesn't lock mid-lesson.
// - iPhone app: ScreenAwakePlugin (ios/App/App/BillioViewController.swift)
//   turns off iOS's idle timer. Builds from before the plugin skip it.
// - Website: the browser's Screen Wake Lock, where there is one. The browser
//   drops the lock whenever the tab is hidden, so it's asked for again when
//   the tab comes back.
import { Capacitor, registerPlugin } from "@capacitor/core";
import { isNativeApp } from "./native";

// Never returned from an async function: Capacitor plugins answer `.then`
// (see the iPhone app notes in CLAUDE.md).
const ScreenAwake = registerPlugin<{ set: (options: { on: boolean }) => Promise<void> }>("ScreenAwake");

type WakeLockSentinel = { release: () => Promise<void> };
type WakeLockApi = { request: (type: "screen") => Promise<WakeLockSentinel> };

/** Turns "keep the screen on" on; call the returned function to turn it off. */
export function keepScreenOn(): () => void {
  if (isNativeApp) {
    if (!Capacitor.isPluginAvailable("ScreenAwake")) return () => {};
    ScreenAwake.set({ on: true }).catch(() => undefined);
    return () => {
      ScreenAwake.set({ on: false }).catch(() => undefined);
    };
  }

  const wakeLock = (navigator as Navigator & { wakeLock?: WakeLockApi }).wakeLock;
  if (!wakeLock) return () => {};
  let sentinel: WakeLockSentinel | null = null;
  let stopped = false;
  const acquire = () => {
    if (stopped || document.visibilityState !== "visible") return;
    wakeLock
      .request("screen")
      .then((lock) => {
        if (stopped) lock.release().catch(() => undefined);
        else sentinel = lock;
      })
      .catch(() => undefined);
  };
  acquire();
  document.addEventListener("visibilitychange", acquire);
  return () => {
    stopped = true;
    document.removeEventListener("visibilitychange", acquire);
    sentinel?.release().catch(() => undefined);
    sentinel = null;
  };
}
