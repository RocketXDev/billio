// What happened during an App Store purchase or restore, step by step,
// RevenueCat's own messages included. Shown on the Upgrade page (tap the small
// "Version" line under "Restore purchases") so a problem on a phone can be
// copied and read without a cable or Xcode. Kept in memory only.
import { useSyncExternalStore } from "react";

const MAX_LINES = 300;
let lines: string[] = [];
const listeners = new Set<() => void>();

function describe(value: unknown) {
  if (value instanceof Error || (value && typeof value === "object")) {
    const e = value as { code?: unknown; message?: unknown; data?: unknown };
    try {
      return JSON.stringify({ code: e.code, message: e.message, data: e.data, ...(value as object) });
    } catch {
      return String(e.message ?? value);
    }
  }
  return String(value);
}

export function billingLog(step: string, detail?: unknown) {
  const time = new Date().toLocaleTimeString("en-US", { hour12: false });
  lines = [...lines, `${time} ${step}${detail === undefined ? "" : ` ${describe(detail)}`}`].slice(-MAX_LINES);
  listeners.forEach((listener) => listener());
}

export function billingLogText() {
  return lines.join("\n");
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useBillingLog() {
  return useSyncExternalStore(subscribe, billingLogText, billingLogText);
}

declare const __APP_CODE_TIME__: string;

/** When the code this phone is running was committed, e.g. "Dec 11, 4:36 PM". */
export function runningCodeTime() {
  const time = new Date(__APP_CODE_TIME__);
  if (Number.isNaN(time.getTime())) return "development";
  return time.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
