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
import { isCancellation, purchaseWithRecovery, type ProCheck, type PurchaseOutcome } from "./purchaseRecovery";

export { PurchaseConnectionError, type PurchaseOutcome } from "./purchaseRecovery";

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
  if (!isConfigured) await Purchases.configure({ apiKey, appUserID: coachId });
  else await Purchases.logIn({ appUserID: coachId });
  configuredFor = coachId;
  return rc;
}

export type ProOffer = {
  /** Apple's localized price, e.g. "$9.99". */
  price: string;
  /** e.g. "1 month free", when this coach and Apple ID get the free trial. */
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
  const offering = (trialUsed ? offerings.all["no_trial"] : offerings.all["default"]) ?? offerings.current;
  const pkg = offering?.monthly ?? offering?.availablePackages[0];
  if (!pkg) return null;
  const product = pkg.product;
  const trial = trialUsed ? null : describeTrial(product.introPrice as never);
  return {
    price: product.priceString,
    trial: trial && (await appleGivesTrial(coachId, product.identifier)) ? trial : null,
    pkg,
  };
}

/**
 * Apple gives the free trial once per Apple ID, whatever the Billio account:
 * someone who had it on another account pays from day one. Only promise it
 * when Apple says yes; when it can't say, show the normal price (RevenueCat's
 * advice), and Apple's own sheet still shows a trial if there is one.
 */
async function appleGivesTrial(coachId: string, productId: string) {
  const ELIGIBLE = 2; // INTRO_ELIGIBILITY_STATUS_ELIGIBLE
  try {
    const { Purchases } = await ready(coachId);
    const result = await Purchases.checkTrialOrIntroductoryPriceEligibility({ productIdentifiers: [productId] });
    return Number(result[productId]?.status) === ELIGIBLE;
  } catch (error) {
    console.warn("Couldn't check the free trial with Apple:", error);
    return false;
  }
}

/**
 * Shows Apple's purchase sheet. Throws on real errors; cancelling isn't one.
 * A "cancel" still counts as bought when Pro is in fact active: Apple can
 * report one when the Apple ID already has the subscription, or when its
 * sign-in prompt interrupted the purchase. A dropped connection is recovered
 * from (purchaseRecovery.ts); PurchaseConnectionError when it can't be.
 */
export async function buyPro(coachId: string, offer: ProOffer): Promise<PurchaseOutcome> {
  return purchaseWithRecovery({
    purchase: async () => {
      const { Purchases } = await ready(coachId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await Purchases.purchasePackage({ aPackage: offer.pkg as any });
    },
    checkPro: () => checkProOnApple(coachId),
  });
}

/**
 * Whether this Apple ID has Pro for this coach right now. Apple answers
 * "cancelled" when the Apple ID is already subscribed, and RevenueCat may
 * still have that subscription on another Billio account (one deleted since,
 * say). Sending this phone's purchases to RevenueCat first (no Apple prompt)
 * moves it to this coach, as "Restore purchases" would: the coach tapped
 * Subscribe, and the Apple ID already pays for Pro. It also reports a purchase
 * whose own report was lost with the connection.
 */
async function checkProOnApple(coachId: string): Promise<ProCheck> {
  try {
    const { Purchases } = await ready(coachId);
    await Purchases.syncPurchases();
    const { customerInfo } = await Purchases.getCustomerInfo();
    return customerInfo.entitlements.active["pro"] ? "active" : "none";
  } catch (error) {
    console.warn("Couldn't sync App Store purchases:", error);
    // The report may have arrived and only the answer got lost: Billio's
    // server can ask RevenueCat without this phone's connection to it.
    return (await syncAppleSubscription()) ? "active" : "unreachable";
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
    const { data, error } = await supabase.functions.invoke("sync-apple-subscription", { body: {} });
    if (error) {
      console.warn("Couldn't sync the Apple subscription:", error);
      return false;
    }
    return data?.active === true;
  } catch (error) {
    console.warn("Couldn't sync the Apple subscription:", error);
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
  const { customerInfo } = await Purchases.restorePurchases();
  return Boolean(customerInfo.entitlements.active["pro"]);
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
