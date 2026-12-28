import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { FaCrown, FaTimes } from "react-icons/fa";
import { appStoreBillingAvailable, buyHourPack, loadHourPacks, type HourPackOffer } from "../../lib/appStoreBilling";
import { haptic, isNativeApp } from "../../lib/native";
import { showError } from "../../lib/notify";
import { buyHoursOnWeb, HOUR_PACKS } from "../../lib/virtualLessons";

// Buy virtual lesson hours. Website: Stripe Checkout (buy-virtual-hours).
// iPhone app: Apple's purchase sheet (App Store rules), with Apple's prices.
// Either way the hours arrive a moment later, once the payment is confirmed
// (virtual-hours-webhook / revenuecat-webhook), and never expire.

type Props = {
  coachId: string;
  isPro: boolean;
  lessonPlural: string;
  onClose: () => void;
  /** An Apple purchase went through: watch for the hours to arrive. */
  onBought: () => void;
};

type AppleState = { status: "loading" } | { status: "ready"; offers: HourPackOffer[] } | { status: "unavailable" };

export default function BuyHoursSheet({ coachId, isPro, lessonPlural, onClose, onBought }: Props) {
  const navigate = useNavigate();
  const plan = isPro ? "pro" : "free";
  const [busy, setBusy] = useState<string | null>(null);
  const [apple, setApple] = useState<AppleState>({ status: "loading" });

  // In the app, Apple's own products and prices.
  useEffect(() => {
    if (!isNativeApp) return;
    let cancelled = false;
    const ids = HOUR_PACKS.map((p) => p.appleProduct[plan]);
    (appStoreBillingAvailable ? loadHourPacks(coachId, ids) : Promise.resolve([]))
      .then((offers) => !cancelled && setApple(offers.length ? { status: "ready", offers } : { status: "unavailable" }))
      .catch(() => !cancelled && setApple({ status: "unavailable" }));
    return () => {
      cancelled = true;
    };
  }, [coachId, plan]);

  async function buy(pack: (typeof HOUR_PACKS)[number]) {
    setBusy(pack.pack);
    try {
      if (!isNativeApp) {
        await buyHoursOnWeb(pack.pack); // leaves for Stripe
        return;
      }
      const offer = apple.status === "ready" ? apple.offers.find((o) => o.productId === pack.appleProduct[plan]) : undefined;
      if (!offer) return;
      const outcome = await buyHourPack(coachId, offer);
      if (outcome === "purchased") {
        haptic("success");
        onBought();
        onClose();
      }
    } catch (error) {
      showError("buy the hours", error);
    } finally {
      setBusy(null);
    }
  }

  const priceOf = (pack: (typeof HOUR_PACKS)[number]) => {
    if (!isNativeApp) return pack.webPrice[plan];
    if (apple.status !== "ready") return "";
    return apple.offers.find((o) => o.productId === pack.appleProduct[plan])?.price ?? "";
  };

  const appleMissing = isNativeApp && apple.status === "unavailable";

  return (
    <div className="vl-sheet-overlay" onClick={() => !busy && onClose()}>
      <div className="vl-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="vl-buy-title">
        <div className="vl-sheet-head">
          <h2 id="vl-buy-title">Buy hours</h2>
          <button type="button" className="vl-icon-btn" onClick={onClose} aria-label="Close">
            <FaTimes />
          </button>
        </div>
        <p className="vl-note vl-note-top">
          Extra time for video {lessonPlural}. Bought hours never expire
          {isPro ? " and are used after your 30 included hours each month." : "."}
        </p>

        {appleMissing ? (
          // No mention of buying elsewhere: App Store rules (and our review notes) say the app doesn't.
          <p className="vl-note">Hours can't be bought in the app right now. Please try again later.</p>
        ) : (
          <div className="vl-packs">
            {HOUR_PACKS.map((pack) => {
              const price = priceOf(pack);
              return (
                <button
                  key={pack.pack}
                  type="button"
                  className="vl-pack"
                  disabled={!!busy || (isNativeApp && apple.status !== "ready")}
                  onClick={() => buy(pack)}
                >
                  <span className="vl-pack-hours">{pack.hours} hours</span>
                  <span className="vl-pack-price">{busy === pack.pack ? "…" : price || "…"}</span>
                </button>
              );
            })}
          </div>
        )}

        {!isPro && (
          <div className="vl-pro-nudge">
            <p className="vl-note">
              Billio Pro includes <strong>30 hours every month</strong>, plus everything else in Pro.
            </p>
            <button type="button" className="vl-secondary-btn" onClick={() => navigate("/upgrade")}>
              <FaCrown /> See Pro
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
