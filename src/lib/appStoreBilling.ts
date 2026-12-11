// Billio Pro through Apple in-app purchase (App Store app only), via
// RevenueCat. The purchase itself happens on the phone; RevenueCat then calls
// the revenuecat-webhook edge function, which sets coaches.plan etc. — the
// database stays the one source of truth for Pro, on the web and in the app.
//
// RevenueCat setup this relies on:
//   entitlement `pro`; offerings `default` (billio_pro_monthly_trial, 30-day
//   free trial) and `no_trial` (billio_pro_monthly). The RevenueCat app user ID
//   is the coach id, so webhook events say which coach they're about.
//
// The plugin is imported on first use, so the website never downloads it.
// Never return the plugin object itself from an async function: Capacitor
// plugins answer `.then`, which makes JavaScript treat them as promises.

import { isNativeApp } from "./native";
import { supabase } from "./supabaseClient";
import { billingLog } from "./billingLog";

const apiKey: string = import.meta.env.VITE_REVENUECAT_IOS_KEY ?? "";
const purchasesModule = () => import("@revenuecat/purchases-capacitor");

export const appStoreBillingAvailable = isNativeApp && apiKey.startsWith("appl_");

let configuredFor: string | null = null;

/**
 * Connects RevenueCat to this coach (once per sign-in). Returns the module
 * (a plain object), never the plugin: an async function can't return a
 * Capacitor plugin, because JavaScript would call its `.then`.
 */
async function ready(coachId: string) {
  const rc = await purchasesModule();
  if (configuredFor === coachId) return rc;
  const { Purchases } = rc;
  const { isConfigured } = await Purchases.isConfigured();
  billingLog(isConfigured ? "RevenueCat: switching to this coach" : "RevenueCat: starting", { coachId });
  if (!isConfigured) {
    await Purchases.configure({ apiKey, appUserID: coachId });
    // RevenueCat's own messages go into the Upgrade page's log (billingLog.ts).
    await Purchases.setLogLevel({ level: rc.LOG_LEVEL.DEBUG }).catch(() => undefined);
    await Purchases.setLogHandler((level, message) => billingLog(`[RC ${level}]`, message)).catch(() => undefined);
  } else await Purchases.logIn({ appUserID: coachId });
  configuredFor = coachId;
  return rc;
}

export type ProOffer = {
  /** Apple's localized price, e.g. "$9.99". */
  price: string;
  /** e.g. "1 month free", when this coach gets the free trial. */
  trial: string | null;
  // The RevenueCat package to buy (kept opaque here).
  pkg: unknown;
};

function describeTrial(intro: { price: number; periodNumberOfUnits?: number; periodUnit: string } | null) {
  if (!intro || intro.price !== 0) return null;
  const count = intro.periodNumberOfUnits ?? 1;
  const unit = intro.periodUnit.toLowerCase().replace(/s$/, "");
  return `${count} ${unit}${count === 1 ? "" : "s"} free`;
}

/**
 * The monthly Pro package for this coach: with the free trial unless they've
 * already had one (Stripe or Apple), so the trial is once per coach.
 */
export async function loadProOffer(coachId: string, trialUsed: boolean): Promise<ProOffer | null> {
  const { Purchases } = await ready(coachId);
  const offerings = await Purchases.getOfferings();
  billingLog("Offer: offerings loaded", { current: offerings.current?.identifier, all: Object.keys(offerings.all), trialUsed });
  const offering = (trialUsed ? offerings.all["no_trial"] : offerings.all["default"]) ?? offerings.current;
  const pkg = offering?.monthly ?? offering?.availablePackages[0];
  if (!pkg) return null;
  const product = pkg.product;
  return {
    price: product.priceString,
    trial: trialUsed ? null : describeTrial(product.introPrice as never),
    pkg,
  };
}

export type PurchaseOutcome = "purchased" | "cancelled";

/**
 * Shows Apple's purchase sheet. Throws on real errors; cancelling isn't one.
 * A "cancel" still counts as bought when Pro is in fact active: Apple can
 * report one when the Apple ID already has the subscription, or when its
 * sign-in prompt interrupted the purchase.
 */
export async function buyPro(coachId: string, offer: ProOffer): Promise<PurchaseOutcome> {
  const { Purchases } = await ready(coachId);
  try {
    billingLog("Purchase: opening Apple's sheet", (offer.pkg as { identifier?: string })?.identifier);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await Purchases.purchasePackage({ aPackage: offer.pkg as any });
    billingLog("Purchase: Apple finished", { pro: Boolean(result.customerInfo.entitlements.active["pro"]), product: result.productIdentifier });
    return "purchased";
  } catch (error) {
    billingLog("Purchase: error", error);
    if (!isCancellation(error)) throw error;
    const active = await hasProOnApple(coachId);
    billingLog(active ? "Purchase: cancelled, but Pro is active" : "Purchase: cancelled, no Pro");
    return active ? "purchased" : "cancelled";
  }
}

/**
 * Whether this Apple ID has Pro for this coach right now. Apple answers
 * "cancelled" when the Apple ID is already subscribed, and RevenueCat may
 * still have that subscription on another Billio account (one deleted since,
 * say). Sending this phone's purchases to RevenueCat first (no Apple prompt)
 * moves it to this coach, as "Restore purchases" would: the coach tapped
 * Subscribe, and the Apple ID already pays for Pro.
 */
async function hasProOnApple(coachId: string) {
  try {
    const { Purchases } = await ready(coachId);
    billingLog("Sync: sending this phone's purchases to RevenueCat");
    await Purchases.syncPurchases().catch((error: unknown) => billingLog("Sync: error", error));
    const { customerInfo } = await Purchases.getCustomerInfo();
    billingLog("Sync: RevenueCat says", { active: Object.keys(customerInfo.entitlements.active), subscriptions: customerInfo.activeSubscriptions });
    return Boolean(customerInfo.entitlements.active["pro"]);
  } catch (error) {
    billingLog("Sync: failed", error);
    return false;
  }
}

/**
 * After a purchase or restore: the server asks RevenueCat and switches Pro on
 * now (sync-apple-subscription), rather than waiting for the webhook — which
 * never turns Pro on for a subscription moved here from another account.
 * Returns false (and changes nothing) if that didn't work; the caller still
 * waits for the webhook.
 */
export async function syncAppleSubscription(): Promise<boolean> {
  try {
    billingLog("Server: asking Billio to switch on Pro");
    const { data, error } = await supabase.functions.invoke("sync-apple-subscription", { body: {} });
    if (error) {
      const body = await (error as { context?: Response }).context?.text?.().catch(() => "");
      billingLog("Server: error", { message: error.message, body });
      return false;
    }
    billingLog("Server: answered", data);
    return data?.active === true;
  } catch (error) {
    billingLog("Server: failed", error);
    return false;
  }
}

/** An hour pack as Apple sells it here, with Apple's local price. */
export type HourPackOffer = { productId: string; price: string; product: unknown };

/** Virtual lesson hour packs (Apple consumables), in the order asked for.
 *  Packs Apple doesn't have (not set up yet) are left out. */
export async function loadHourPacks(coachId: string, productIds: string[]): Promise<HourPackOffer[]> {
  const { Purchases } = await ready(coachId);
  const { products } = await Purchases.getProducts({
    productIdentifiers: productIds,
    type: "NON_SUBSCRIPTION" as never,
  });
  return productIds
    .map((id) => products.find((p) => p.identifier === id))
    .filter((p): p is NonNullable<typeof p> => !!p)
    .map((p) => ({ productId: p.identifier, price: p.priceString, product: p }));
}

/** Apple's purchase sheet for an hour pack. revenuecat-webhook adds the hours. */
export async function buyHourPack(coachId: string, offer: HourPackOffer): Promise<PurchaseOutcome> {
  const { Purchases } = await ready(coachId);
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await Purchases.purchaseStoreProduct({ product: offer.product as any });
    return "purchased";
  } catch (error) {
    if (isCancellation(error)) return "cancelled";
    throw error;
  }
}

/** "Restore Purchases": re-links an existing Apple subscription to this coach. */
export async function restoreApplePurchases(coachId: string) {
  const { Purchases } = await ready(coachId);
  billingLog("Restore: asking Apple");
  try {
    const { customerInfo } = await Purchases.restorePurchases();
    billingLog("Restore: RevenueCat says", { active: Object.keys(customerInfo.entitlements.active), subscriptions: customerInfo.activeSubscriptions });
    return Boolean(customerInfo.entitlements.active["pro"]);
  } catch (error) {
    billingLog("Restore: error", error);
    throw error;
  }
}

/** Apple's own subscription screen (change or cancel). */
export function openAppleSubscriptions() {
  window.open("https://apps.apple.com/account/subscriptions", "_blank");
}

/** Before signing out, so the next coach on this phone starts clean. */
export async function forgetAppStoreUser() {
  if (!appStoreBillingAvailable || !configuredFor) return;
  try {
    const { Purchases } = await purchasesModule();
    await Purchases.logOut();
  } catch {
    // Already anonymous, or offline: the next sign-in logs in again anyway.
  }
  configuredFor = null;
}

function isCancellation(error: unknown) {
  const e = error as { userCancelled?: boolean | null; code?: string | number; message?: string } | null;
  return Boolean(
    e?.userCancelled ||
      e?.code === "1" ||
      e?.code === 1 ||
      /cancel/i.test(e?.message ?? ""),
  );
}
