// Buying Pro through Apple when the connection drops for a moment, or the
// App Store's check fails once (see isRetryableStoreError).
//
// RevenueCat reports the same "network connection was lost" error for two
// different things, and doesn't retry either:
//   1. Apple's store dropped the connection: nothing was bought;
//   2. Apple confirmed the purchase, and reporting it to RevenueCat failed:
//      the subscription exists, Billio just doesn't know yet.
// So after a dropped connection we first look for the subscription, and only
// try the purchase again (once) when we know for sure there isn't one. Apple
// never sells the same subscription twice to one Apple ID, so a second try
// can't charge twice. Don't use this for hour packs: those CAN be bought twice.

/** "active" = Pro is on; "none" = checked, no Pro; "unreachable" = couldn't check. */
export type ProCheck = "active" | "none" | "unreachable";
export type PurchaseOutcome = "purchased" | "cancelled";

/** The purchase didn't finish (connection or the App Store's check), also after trying again. */
export class PurchaseConnectionError extends Error {
  constructor(cause: unknown) {
    super("The App Store connection was lost.");
    this.name = "PurchaseConnectionError";
    this.cause = cause;
  }
}

type ErrorLike = { userCancelled?: boolean | null; code?: string | number; message?: string } | null;

export function isCancellation(error: unknown) {
  const e = error as ErrorLike;
  return Boolean(e?.userCancelled || String(e?.code ?? "") === "1" || /cancel/i.test(e?.message ?? ""));
}

/** RevenueCat codes: 10 = network error, 35 = device offline. */
export function isConnectionError(error: unknown) {
  const e = error as ErrorLike;
  const code = String(e?.code ?? "");
  return code === "10" || code === "35" || /network|connection (was lost|appears)|timed out/i.test(e?.message ?? "");
}

/**
 * Worth looking for the subscription and trying once more: a dropped
 * connection, or RevenueCat's server failing to check with Apple —
 * 8 = "The receipt is not valid. The purchased product was missing in the
 * receipt" (seen in the sandbox on the first tap, Dec 14; the second tap
 * bought it normally), 16 = unknown server error.
 */
export function isRetryableStoreError(error: unknown) {
  const code = String((error as ErrorLike)?.code ?? "");
  return isConnectionError(error) || code === "8" || code === "16";
}

export async function purchaseWithRecovery(steps: {
  /** Shows Apple's purchase sheet; rejects on cancel and on errors. */
  purchase: () => Promise<unknown>;
  /** Looks for the subscription (no Apple prompt). */
  checkPro: () => Promise<ProCheck>;
  wait?: (ms: number) => Promise<void>;
}): Promise<PurchaseOutcome> {
  const wait = steps.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  for (let attempt = 1; ; attempt++) {
    try {
      await steps.purchase();
      return "purchased";
    } catch (error) {
      if (isCancellation(error)) return (await steps.checkPro()) === "active" ? "purchased" : "cancelled";
      if (!isRetryableStoreError(error)) throw error;

      // Give the connection a moment, then look for the subscription.
      let found: ProCheck = "unreachable";
      for (const delay of [1000, 2000, 4000]) {
        await wait(delay);
        found = await steps.checkPro();
        if (found !== "unreachable") break;
      }
      if (found === "active") return "purchased";
      // Still no connection, or it failed twice: the coach decides what next.
      if (found === "unreachable" || attempt === 2) throw new PurchaseConnectionError(error);
    }
  }
}
