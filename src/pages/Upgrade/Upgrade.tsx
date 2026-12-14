// src/pages/Upgrade.tsx
import { useState, useEffect, useCallback } from "react";
import { Link, useNavigate } from "react-router-dom";
import { supabase } from "../../lib/supabaseClient";
import { showError, showErrorMessage, showInfo } from "../../lib/notify";
import { usePlan } from "../../hooks/usePlan";
import { applyReferralRewards } from "../../hooks/useReferrals";
import { REFERRALS_PER_REWARD } from "../../lib/referral";
import { haptic, isNativeApp } from "../../lib/native";
import { useQueryClient } from "@tanstack/react-query";
import { useCoachIdentity } from "../../hooks/useCoachIdentity";
import {
  PurchaseConnectionError,
  appStoreBillingAvailable,
  buyPro,
  loadProOffer,
  openAppleSubscriptions,
  restoreApplePurchases,
  syncAppleSubscription,
  type ProOffer,
} from "../../lib/appStoreBilling";
import {
  FaCrown,
  FaCheck,
  FaArrowLeft,
  FaInfinity,
  FaMobileAlt,
  FaCalendarCheck,
  FaBolt,
  FaPaperPlane,
  FaSms,
  FaCalendarWeek,
  FaCalendarAlt,
  FaClock,
  FaChartLine,
  FaFilePdf,
  FaRobot,
  FaVideo,
  FaCreditCard,
  FaPlus,
  FaHome,
  FaUsers,
  FaFileInvoiceDollar,
  FaEllipsisH,
  FaGift,
  FaChevronRight,
} from "react-icons/fa";
import "./Upgrade.css"
import "../Referrals/Referrals.css"

const STRIPE_PRICE_ID = "price_1TfMTxAuitLEKeV99TEkxqSp";
const PRO_PRICE = "$9.99";
const TRIAL_DAYS = 30;

const PRO_FEATURES = [
  { icon: <FaInfinity />, text: "Unlimited active students" },
  { icon: <FaVideo />, text: "30 hours of virtual lessons every month" },
  { icon: <FaCreditCard />, text: "Card & Apple Pay payments from parents" },
  { icon: <FaCalendarCheck />, text: "Full lesson scheduling" },
  { icon: <FaBolt />, text: "Automated invoice generation" },
  { icon: <FaPaperPlane />, text: "Automated invoice sending and review" },
  { icon: <FaMobileAlt />, text: "Email & SMS invoice sending" },
  { icon: <FaSms />, text: "Text message reminders" },
  { icon: <FaCalendarWeek />, text: "Weekly billing workflow" },
  { icon: <FaCalendarAlt />, text: "Unlimited calendar navigation" },
  { icon: <FaClock />, text: "Live Timer" },
  { icon: <FaChartLine />, text: "Earnings dashboard" },
  { icon: <FaFilePdf />, text: "Custom PDF invoice generator" },
  { icon: <FaRobot />, text: "AI Assistant for lessons & invoices" },
];

const FREE_FEATURES = [
  "Up to 5 active students",
  "Manual lesson tracking",
  "Manual invoice generation",
  "Email invoice sending",
  "Card & Apple Pay payments from parents",
  "Virtual lessons with hour packs",
  "Current month day-to-day calendar",
];

function Upgrade() {
  const navigate = useNavigate();
  const { isPro, planLoading } = usePlan();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [coachName, setCoachName] = useState("");
  const [trialEligible, setTrialEligible] = useState(false);
  const [trialLoading, setTrialLoading] = useState(true);
  const [subscriptionStatus, setSubscriptionStatus] = useState<string | null>(null);
  const [subscriptionPeriodEnd, setSubscriptionPeriodEnd] = useState<string | null>(null);
  const [trialEnd, setTrialEnd] = useState<string | null>(null);
  const [stripeSubscriptionId, setStripeSubscriptionId] = useState<string | null>(null);
  // "apple" when Pro comes from the App Store (revenuecat-webhook), else Stripe.
  const [billingSource, setBillingSource] = useState<string | null>(null);
  const [trialUsed, setTrialUsed] = useState(false);

  // App Store app: Apple's price and the purchase state.
  const [appleOfferTry, setAppleOfferTry] = useState(0); // "Try again"
  const { coachId } = useCoachIdentity();
  const queryClient = useQueryClient();
  const [appleOffer, setAppleOffer] = useState<ProOffer | null>(null);
  const [appleOfferFailed, setAppleOfferFailed] = useState(false);
  const [applePurchasing, setApplePurchasing] = useState(false);
  const [appleActivating, setAppleActivating] = useState(false);

  const [cancelLoading, setCancelLoading] = useState(false);
  const [cancelConfirm, setCancelConfirm] = useState(false);
  const [cancelSuccess, setCancelSuccess] = useState(false);

  const loadCoach = useCallback(async () => {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const user = sessionData.session?.user;
        if (!user) return;

        const { data: profileData } = await supabase
          .from("profiles")
          .select("id, full_name")
          .eq("user_id", user.id)
          .single();

        if (profileData?.full_name) {
          setCoachName(profileData.full_name.split(" ")[0]);
        }

        if (profileData?.id) {
          const { data: coachData } = await supabase
            .from("coaches")
            .select("trial_used, trial_end, subscription_status, subscription_period_end, stripe_subscription_id")
            .eq("profile_id", profileData.id)
            .single();

          setTrialEligible(coachData ? !coachData.trial_used : false);
          setTrialUsed(!!coachData?.trial_used);
          setTrialEnd(coachData?.trial_end ?? null);
          setSubscriptionStatus(coachData?.subscription_status ?? null);
          setSubscriptionPeriodEnd(coachData?.subscription_period_end ?? null);
          setStripeSubscriptionId(coachData?.stripe_subscription_id ?? null);

          // Separate, and allowed to fail: before supabase/sql/apple_subscriptions.sql
          // has run the column doesn't exist, and everything is Stripe.
          const { data: billing } = await supabase
            .from("coaches")
            .select("billing_source")
            .eq("profile_id", profileData.id)
            .maybeSingle();
          setBillingSource(billing?.billing_source ?? null);
        }
      } finally {
        setTrialLoading(false);
      }
  }, []);

  useEffect(() => {
    loadCoach();
  }, [loadCoach]);

  // App Store app, free coach: Apple's price for the right product (with the
  // free trial only if this coach hasn't had one, on Stripe or Apple).
  useEffect(() => {
    if (!appStoreBillingAvailable || !coachId || isPro || trialLoading) return;
    let cancelled = false;
    setAppleOfferFailed(false);
    void (async () => {
      // A dropped connection shouldn't leave the page without a button.
      for (const delay of [0, 1500, 4000]) {
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        if (cancelled) return;
        try {
          const offer = await loadProOffer(coachId, trialUsed);
          if (cancelled) return;
          if (offer) {
            setAppleOffer(offer);
            return;
          }
        } catch (err) {
          console.warn("Couldn't load the App Store price:", err);
        }
      }
      if (!cancelled) setAppleOfferFailed(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [coachId, isPro, trialLoading, trialUsed, appleOfferTry]);

  // After an Apple purchase or restore: the server asks RevenueCat and
  // switches Pro on (sync-apple-subscription); RevenueCat's webhook does it
  // too, a little later. Check back for a little while.
  async function waitForPro() {
    setAppleActivating(true);
    try {
      await syncAppleSubscription();
      for (let attempt = 0; attempt < 15; attempt++) {
        if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 1500));
        const { data } = await supabase.from("coaches").select("plan").eq("id", coachId).maybeSingle();
        if (data?.plan === "pro") {
          haptic("success");
          await queryClient.invalidateQueries({ queryKey: ["coach-identity"] });
          await loadCoach();
          return true;
        }
      }
      return false;
    } finally {
      setAppleActivating(false);
    }
  }

  async function handleAppleSubscribe() {
    if (!appleOffer || applePurchasing) return;
    setApplePurchasing(true);
    try {
      const outcome = await buyPro(coachId, appleOffer);
      if (outcome === "cancelled") {
        // Apple also reports "cancelled" when its sign-in fails (iOS 27 test
        // purchases), so say so instead of looking like nothing happened.
        showInfo(
          "If you didn't cancel it, try again in a moment, or tap Restore purchases if you've subscribed before.",
          "The purchase didn't go through",
        );
        return;
      }
      if (!(await waitForPro())) {
        showErrorMessage(
          "Your purchase went through",
          "Pro is still switching on. Pull down to refresh in a minute, or contact support if it doesn't change.",
          null,
        );
      }
    } catch (err) {
      if (err instanceof PurchaseConnectionError) {
        console.error("App Store purchase, connection lost:", err.cause);
        showErrorMessage(
          "The App Store didn't answer",
          "The connection dropped for a moment. Tap the button to try again: you can't be charged twice for the same subscription.",
        );
        return;
      }
      showError("complete the purchase", err);
    } finally {
      setApplePurchasing(false);
    }
  }

  async function handleAppleRestore() {
    try {
      const active = await restoreApplePurchases(coachId);
      if (!active) {
        showErrorMessage("No subscription found", "There's no active Billio Pro subscription on this Apple Account.", null);
        return;
      }
      if (!(await waitForPro())) {
        showErrorMessage(
          "Subscription found",
          "Your Apple subscription is active. Pro will switch on shortly; contact support if it doesn't.",
          null,
        );
      }
    } catch (err) {
      showError("restore your purchases", err);
    }
  }

  // A free month earned from referrals is only credited once something calls
  // Stripe. This page is where a coach checks on billing, so cash in anything
  // outstanding while they're here — the function is a no-op when there's
  // nothing pending.
  useEffect(() => {
    applyReferralRewards();
  }, []);

  async function handleUpgrade() {
    setLoading(true);
    setError("");
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData.session) { navigate("/login"); return; }
      const { data, error: fnError } = await supabase.functions.invoke(
        "create-checkout-session",
        {
          body: {
            priceId: STRIPE_PRICE_ID,
            successUrl: `${window.location.origin}/dashboard?upgraded=1`,
            cancelUrl: `${window.location.origin}/upgrade`,
          },
        }
      );
      if (fnError || data?.error) {
        setError(data?.error ?? fnError?.message ?? "Something went wrong. Please try again.");
        return;
      }
      if (data?.url) window.location.href = data.url;
    } catch (err: any) {
      setError(err.message ?? "Something went wrong.");
    } finally {
      setLoading(false);
    }
  }

  async function handleCancelSubscription() {
    setCancelLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke("cancel-subscription");
      console.log("Cancel response:", data, error);
      if (error) {
        showError("cancel your subscription", error);
        return;
      }
      if (data?.error) {
        showErrorMessage("Couldn't cancel your subscription", "Stripe declined the request. Please try again or contact support.", data.error);
        return;
      }
      setCancelConfirm(false);
      setCancelSuccess(true);
    } catch (err: any) {
      showError("cancel your subscription", err);
    } finally {
      setCancelLoading(false);
    }
  }

  // Trial takes priority over a billing-period countdown whenever it's still
  // running — a trialing coach may not have subscription_status/period_end
  // populated yet (no first invoice has happened).
  const trialEndDate = trialEnd ? new Date(trialEnd) : null;
  const isTrialing = !!trialEndDate && trialEndDate.getTime() > Date.now();
  const periodEndDate = subscriptionPeriodEnd ? new Date(subscriptionPeriodEnd) : null;

  // A comped account (Pro, but no real Stripe subscription behind it) has no
  // subscription_status of its own — it's granted manually — so it needs its
  // own branch here rather than relying on the "active" check below, which
  // only ever gets set by the Stripe webhook.
  const isAppleBilled = billingSource === "apple";
  const isComped =
    subscriptionStatus === "comped" || (!stripeSubscriptionId && !isAppleBilled && !!periodEndDate);
  // In the app Apple decides about the free trial too (once per Apple ID), so
  // it's only promised there when the App Store offer includes it.
  const showTrial = trialEligible && (!isNativeApp || !!appleOffer?.trial);
  // Apple's localized price inside the app; the website keeps its own.
  const proPrice = isNativeApp && appleOffer ? appleOffer.price : PRO_PRICE;

  const countdownDate = isTrialing
    ? trialEndDate
    : subscriptionStatus === "active" || isComped
    ? periodEndDate
    : null;

  const daysUntil = (date: Date) =>
    Math.max(0, Math.ceil((date.getTime() - Date.now()) / (1000 * 60 * 60 * 24)));

  if (planLoading || trialLoading) {
    return (
      <div className="loading-screen">
        <div className="billio-loader">
          <div className="billio-loader-glow" />
          <img className="billio-loader-logo" src="/logo.png" alt="Billio" />
        </div>
      </div>
    );
  }

  return (
    <div className="up-page">
      {/* Header */}
      <div className="up-header">
        <button type="button" className="up-back-btn" onClick={() => navigate(-1)}>
          <FaArrowLeft />
        </button>
        <img src="/logo.png" alt="Billio" className="up-logo" />
      </div>

      <div className="up-body">
        {/* Hero */}
        <div className="up-hero">
          <h1 className="up-title">
            {isPro
              ? "You're on Pro!"
              : showTrial
              ? coachName
                ? `Try Pro free for ${TRIAL_DAYS} days, ${coachName}`
                : `Try Pro free for ${TRIAL_DAYS} days`
              : coachName
              ? `Upgrade your coaching, ${coachName}`
              : "Upgrade to Pro"}
          </h1>
          <p className="up-subtitle">
            {isPro
              ? "You have full access to every Billio feature."
              : "Everything you need to run a professional coaching practice."}
          </p>
        </div>

        {/* Already Pro (+ countdown, folded into the same pill). The phrasing
            of the count itself depends on whether Pro access is actually
            ending (trial, comped, or a cancelled subscription) vs. just
            renewing normally — "X days left" reads as an expiration warning,
            which is wrong for a subscriber who's going to auto-renew. */}
        {isPro && (
          <div className="up-already-pro">
            <FaCheck />
            {isTrialing ? "Free trial active" : "Active Pro subscription"}
            {countdownDate && (
              <>
                <span className="up-already-pro-divider">·</span>
                {(() => {
                  const days = daysUntil(countdownDate);
                  const isEnding = isTrialing || cancelSuccess || isComped;

                  if (isEnding) {
                    if (days === 0) return "Ends today";
                    if (days === 1) return "1 day left";
                    return `${days} days left`;
                  }

                  if (days === 0) return "Renews today";
                  if (days === 1) return "Renews tomorrow";
                  return `Renews in ${days} days`;
                })()}
              </>
            )}
          </div>
        )}

        {/* Plan Cards */}
        {!isPro && (
          <div className="up-cards">
            {/* Free */}
            <div className="up-card up-free-card">
              <div className="up-card-label">Free</div>
              <div className="up-card-price">
                <strong>$0</strong>
                <span>/ mo</span>
              </div>
              <ul className="up-feature-list">
                {FREE_FEATURES.map((f) => (
                  <li key={f}>
                    <span className="up-feat-icon up-feat-no"><FaPlus /></span>
                    {f}
                  </li>
                ))}
              </ul>
            </div>

            {/* Pro */}
            <div className="up-card up-pro-card">
              <div className="up-pro-badge">
                <FaCrown style={{ fontSize: 10, marginRight: 4 }} /> Pro
              </div>
              <div className="up-card-label up-pro-label">Pro</div>
              <div className="up-card-price">
                <strong className="up-pro-price-num">{proPrice}</strong>
                <span className="up-pro-price-period">/ mo</span>
              </div>
              {showTrial && (
                <div className="up-trial-note">
                  First {TRIAL_DAYS} days free
                </div>
              )}
              <ul className="up-feature-list up-pro-list">
                {PRO_FEATURES.map((f) => (
                  <li key={f.text}>
                    <span className="up-feat-icon up-feat-yes">{f.icon}</span>
                    {f.text}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {/* Referral program */}
        <Link to="/referrals" className="ref-promo">
          <span className="ref-promo-icon"><FaGift /></span>
          <div>
            <h3>Invite {REFERRALS_PER_REWARD}, get a month free</h3>
            <p>
              {isPro
                ? isAppleBilled || isNativeApp
                  ? `Every ${REFERRALS_PER_REWARD} coaches who start Pro on your link earns you a free month of Pro.`
                  : `Every ${REFERRALS_PER_REWARD} coaches who start Pro on your link waives a month of your bill.`
                : isNativeApp
                ? `Refer ${REFERRALS_PER_REWARD} coaches who start Pro and earn a free month of Pro.`
                : `Refer ${REFERRALS_PER_REWARD} coaches and we'll waive your first month after the trial.`}
            </p>
          </div>
          <FaChevronRight className="ref-promo-arrow" />
        </Link>

        {/* App Store app: Apple in-app purchase (lib/appStoreBilling.ts).
            Apple requires the price, renewal terms, Terms and Privacy links
            and a way to restore purchases right here. */}
        {!isPro && isNativeApp && (
          <div className="up-cta">
            {appleOffer ? (
              <>
                <button
                  type="button"
                  className="up-main-btn"
                  onClick={handleAppleSubscribe}
                  disabled={applePurchasing || appleActivating}
                >
                  {appleActivating ? (
                    <span className="up-btn-loading">
                      <span className="up-spinner" /> Switching on Pro...
                    </span>
                  ) : applePurchasing ? (
                    <span className="up-btn-loading">
                      <span className="up-spinner" /> Opening the App Store...
                    </span>
                  ) : appleOffer.trial ? (
                    <>
                      <FaCrown style={{ fontSize: 13, marginRight: 8 }} />
                      Start {TRIAL_DAYS}-day free trial
                    </>
                  ) : (
                    <>
                      <FaCrown style={{ fontSize: 13, marginRight: 8 }} />
                      Subscribe for {appleOffer.price}/month
                    </>
                  )}
                </button>

                <p className="up-disclaimer">
                  {appleOffer.trial
                    ? <>Free for {TRIAL_DAYS} days, then {appleOffer.price}/month. </>
                    : <>{appleOffer.price}/month. </>}
                  Billio Pro renews automatically each month until you cancel. Cancel at least
                  24 hours before the period ends in your Apple Account settings. By subscribing
                  you agree to our <Link to="/terms">Terms of Use</Link> and{" "}
                  <Link to="/privacy">Privacy Policy</Link>.
                </p>

                <button type="button" className="up-restore-btn" onClick={handleAppleRestore}>
                  Restore purchases
                </button>
              </>
            ) : appleOfferFailed || !appStoreBillingAvailable ? (
              <>
                <p className="up-disclaimer">
                  Subscriptions aren't available right now. Please check your connection and try again.
                </p>
                {appStoreBillingAvailable && (
                  <button type="button" className="up-restore-btn" onClick={() => setAppleOfferTry((n) => n + 1)}>
                    Try again
                  </button>
                )}
              </>
            ) : (
              <p className="up-disclaimer">Loading the App Store price...</p>
            )}
          </div>
        )}

        {/* CTA */}
        {!isPro && !isNativeApp && (
          <div className="up-cta">
            {error && <div className="up-error">{error}</div>}

            <button
              type="button"
              className="up-main-btn"
              onClick={handleUpgrade}
              disabled={loading}
            >
              {loading ? (
                <span className="up-btn-loading">
                  <span className="up-spinner" /> Connecting to Stripe...
                </span>
              ) : trialEligible ? (
                <>
                  <FaCrown style={{ fontSize: 13, marginRight: 8 }} />
                  Start {TRIAL_DAYS}-day free trial
                </>
              ) : (
                <>
                  <FaCrown style={{ fontSize: 13, marginRight: 8 }} />
                  Upgrade to Pro — {PRO_PRICE}/mo
                </>
              )}
            </button>

            <div className="up-trust">
              <span>🔒 Secured by Stripe</span>
              <span>·</span>
              {trialEligible ? (
                <>
                  <span>{TRIAL_DAYS} days free</span>
                  <span>·</span>
                </>
              ) : null}
              <span>Cancel anytime</span>
              <span>·</span>
              <span>No hidden fees</span>
            </div>

            <p className="up-disclaimer">
              {trialEligible ? (
                <>
                  Free for {TRIAL_DAYS} days, then {PRO_PRICE}/mo. Cancel anytime
                  before the trial ends and you won't be charged.{" "}
                </>
              ) : (
                <>Subscription renews monthly. </>
              )}
              By upgrading you agree to our{" "}
              <a href="/terms" target="_blank" rel="noreferrer">Terms</a>.
            </p>
          </div>
        )}

        {/* Manage */}
        {isPro && (
          <div className="up-manage">
            <FaCrown className="up-manage-icon" />
            <h3>You're on Pro</h3>
            <p>
              {isAppleBilled && !isComped ? (
                isNativeApp ? (
                  <>Your subscription is through the App Store. Change or cancel it any time in your Apple Account settings.</>
                ) : (
                  <>Your subscription is through the App Store. To change or cancel it, open Settings on your iPhone, tap your name, then Subscriptions.</>
                )
              ) : isNativeApp && !isComped ? (
                <>Your Pro subscription is managed on the Billio website.</>
              ) : isTrialing ? (
                <>You'll be billed {PRO_PRICE}/mo when your trial ends, unless you cancel first.</>
              ) : cancelSuccess ? (
                <>No further charges will be made.</>
              ) : isComped ? (
                <>You'll move to the Free plan once your access ends.</>
              ) : (
                <>Your subscription renews monthly. Cancel anytime — you keep Pro access until the end of your billing period.</>
              )}
            </p>

            {cancelSuccess ? (
              <div className="cancel-success-banner">
                Cancelled. You keep Pro access until your billing period ends.
              </div>
            ) : cancelConfirm ? (
              <div className="cancel-confirm-card">
                <p>Are you sure? You'll lose Pro features at the end of your billing period.</p>
                <div className="billio-confirm-actions">
                  <button type="button" className="billio-cancel-btn pro"
                    onClick={() => setCancelConfirm(false)}>
                    Keep Pro
                  </button>
                  <button type="button" className="billio-danger-btn pro"
                    disabled={cancelLoading} onClick={handleCancelSubscription}>
                    {cancelLoading ? "Cancelling..." : "Yes, cancel"}
                  </button>
                </div>
              </div>
            ) : (
              <>
                <button type="button" className="up-portal-btn"
                  onClick={() => navigate("/dashboard")}>
                  Back to Dashboard
                </button>
                {/* Apple subscribers change or cancel with Apple. */}
                {isAppleBilled && !isComped && isNativeApp && (
                  <button type="button" className="up-cancel-btn" onClick={openAppleSubscriptions}>
                    Manage subscription
                  </button>
                )}
                {/* Stripe's cancel button: only on the website, only for a real
                    Stripe subscription (not comped, not Apple). */}
                {!isComped && !isAppleBilled && !isNativeApp && (
                  <button type="button" className="up-cancel-btn"
                    onClick={() => setCancelConfirm(true)}>
                    Cancel subscription
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Bottom Nav */}
      <nav className="bottom-nav">
        <div className="nav-item" onClick={() => navigate("/dashboard")}><FaHome /><span>Dashboard</span></div>
        <div className="nav-item" onClick={() => navigate("/lessons")}><FaCalendarAlt /><span>Lessons</span></div>
        <div className="nav-item" onClick={() => navigate("/students")}><FaUsers /><span>Students</span></div>
        <div className="nav-item" onClick={() => navigate("/invoices")}><FaFileInvoiceDollar /><span>Invoices</span></div>
        <div className="nav-item" onClick={() => navigate("/more")}><FaEllipsisH /><span>More</span></div>
      </nav>
    </div>
  );
}

export default Upgrade;