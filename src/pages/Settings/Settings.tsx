import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  FaArrowLeft,
  FaClock,
  FaFileInvoiceDollar,
  FaHashtag,
  FaRegClock,
  FaKey,
  FaTrash,
  FaCheck,
  FaChevronRight,
  FaWallet,
  FaBell,
} from "react-icons/fa";
import { supabase } from "../../lib/supabaseClient";
import { useCoachIdentity } from "../../hooks/useCoachIdentity";
import { TIMEZONE_GROUPS } from "../../lib/timezones";
import { showError, showWarning } from "../../lib/notify";
import { hasPaymentOptions, normalizePaypalHandle, normalizeVenmoHandle, normalizeZelleContact, offeredPayment } from "../../lib/paymentOptions";
import { connectStatusKey, fetchConnectStatus, paymentsEnabledFor, setCardPaymentsOn } from "../../lib/connect";
import PaymentOptions from "../../components/PaymentOptions/PaymentOptions";
import { isNativeApp } from "../../lib/native";
import { canUseAppNotifications, enablePush, pushPermission, type PushPermission } from "../../lib/push";
import { usePlan } from "../../hooks/usePlan";
import { resetTours } from "../../lib/tours";
import "./Settings.css";

const DURATION_OPTIONS = [30, 45, 60, 90, 120];
const DUE_DATE_OPTIONS = [
  { label: "Due on receipt", value: 0 },
  { label: "7 days", value: 7 },
  { label: "14 days", value: 14 },
  { label: "30 days", value: 30 },
];
const TERM_PRESETS = [
  { singular: "Lesson", plural: "Lessons" },
  { singular: "Session", plural: "Sessions" },
  { singular: "Booking", plural: "Bookings" },
  { singular: "Event", plural: "Events" },
  { singular: "Appointment", plural: "Appointments" },
  { singular: "Meeting", plural: "Meetings" },
];

const CARD_SETUP = {
  not_started: { text: "Not set up yet. Let parents pay by card or Apple Pay.", action: "Set up" },
  onboarding: { text: "You started setting this up.", action: "Finish" },
  action_needed: { text: "Stripe needs more information.", action: "Finish" },
  in_review: { text: "Stripe is reviewing your details.", action: "View" },
};

export default function Settings() {
  const navigate = useNavigate();

  // App Store app only: iPhone notifications. Re-checked when the coach comes
  // back to the app, in case they changed it in iOS Settings.
  const [pushState, setPushState] = useState<PushPermission | null>(null);
  useEffect(() => {
    if (!isNativeApp) return;
    const check = () => pushPermission().then(setPushState).catch(() => setPushState("unsupported"));
    check();
    const onVisible = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  // Takes effect right away (not part of Save Settings): every page's
  // walkthrough shows once more, on every device, starting on the Dashboard.
  async function replayWalkthroughs() {
    try {
      await resetTours(coachId);
      navigate("/dashboard");
    } catch (error) {
      showError("reset the walkthroughs", error);
    }
  }

  async function turnOnPush() {
    try {
      setPushState(await enablePush());
    } catch (error) {
      showError("turn on notifications", error);
    }
  }
  const { coachId, identityLoading } = useCoachIdentity();
  const queryClient = useQueryClient();

  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  // Settings state
  const [defaultDuration, setDefaultDuration] = useState(60);
  const [useCustomDuration, setUseCustomDuration] = useState(false);
  const [customDuration, setCustomDuration] = useState("");
  const [defaultDueDate, setDefaultDueDate] = useState(7);
  const [invoicePrefix, setInvoicePrefix] = useState("INV");
  const [timeFormat, setTimeFormat] = useState<"12h" | "24h">("12h");
  const [timezone, setTimezone] = useState("America/Denver");
  const [lessonTermSingular, setLessonTermSingular] = useState("Lesson");
  const [lessonTermPlural, setLessonTermPlural] = useState("Lessons");
  const [useCustomTerm, setUseCustomTerm] = useState(false);

  // Optional Venmo / Zelle shown to parents on the pay page and PDFs.
  const [venmoInput, setVenmoInput] = useState("");
  const [paypalInput, setPaypalInput] = useState("");
  const [zelleInput, setZelleInput] = useState("");
  const [zelleNameInput, setZelleNameInput] = useState("");
  const [offerVenmo, setOfferVenmo] = useState(true);
  const [offerPaypal, setOfferPaypal] = useState(true);
  const [offerZelle, setOfferZelle] = useState(true);
  const [offerCard, setOfferCard] = useState(true);

  // Password change
  const [showPasswordForm, setShowPasswordForm] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordMsg, setPasswordMsg] = useState("");
  const [passwordSaving, setPasswordSaving] = useState(false);

  // Delete account
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  const { data: settingsData, isLoading: settingsLoading } = useQuery({
    queryKey: ["coach-settings", coachId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("coaches")
        .select(
          "id, default_lesson_duration, default_due_date_days, invoice_prefix, time_format, lesson_term_singular, lesson_term_plural, invoice_timezone"
        )
        .eq("id", coachId)
        .single();
      if (error) throw error;
      return data;
    },
    enabled: !!coachId,
  });

  // Separate query (and save) so the rest of Settings keeps working even
  // before supabase/sql/payment_details.sql has added these columns.
  const { data: paymentData, error: paymentError } = useQuery({
    queryKey: ["coach-payment-details", coachId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("coaches")
        .select("venmo_handle, paypal_handle, zelle_contact, zelle_name, payment_in_messages, offer_venmo, offer_paypal, offer_zelle")
        .eq("id", coachId)
        .single();
      if (error) throw error;
      return data;
    },
    enabled: !!coachId,
    retry: false,
  });

  // How Billio's own notices reach the coach (App Store app only). The reminder
  // channel is the same preferred_communication as Profile → Communication
  // Preferences. push_payment_alerts comes from push_payment_alerts.sql; until
  // that has run, only the reminder choice is shown.
  const { isPro } = usePlan();
  const { data: notifyData } = useQuery({
    queryKey: ["coach-notification-settings", coachId],
    queryFn: async () => {
      const full = await supabase
        .from("coaches")
        .select("preferred_communication, push_payment_alerts")
        .eq("id", coachId)
        .single();
      if (!full.error) return { ...full.data, alertsAvailable: true };
      const basic = await supabase.from("coaches").select("preferred_communication").eq("id", coachId).single();
      if (basic.error) throw basic.error;
      return { preferred_communication: basic.data.preferred_communication, push_payment_alerts: true, alertsAvailable: false };
    },
    enabled: !!coachId && isNativeApp,
    retry: false,
  });
  const [reminderChannel, setReminderChannel] = useState("email");
  const [paymentAlerts, setPaymentAlerts] = useState(true);
  useEffect(() => {
    if (!notifyData) return;
    setReminderChannel(notifyData.preferred_communication || "email");
    setPaymentAlerts(notifyData.push_payment_alerts !== false);
  }, [notifyData]);

  async function chooseReminderChannel(choice: string) {
    if (choice === "app") {
      if (!(await canUseAppNotifications())) return;
      setPushState("granted");
    }
    setReminderChannel(choice);
  }
  const paymentUnavailable = !!paymentError;

  useEffect(() => {
    if (!paymentData) return;
    setVenmoInput(paymentData.venmo_handle || "");
    setPaypalInput(paymentData.paypal_handle || "");
    setZelleInput(paymentData.zelle_contact || "");
    setZelleNameInput(paymentData.zelle_name || "");
    setOfferVenmo(paymentData.payment_in_messages !== false && paymentData.offer_venmo !== false);
    setOfferPaypal(paymentData.offer_paypal !== false);
    setOfferZelle(paymentData.payment_in_messages !== false && paymentData.offer_zelle !== false);
  }, [paymentData]);

  // Coaches without card payments make no request here.
  const { data: cardStatus } = useQuery({
    queryKey: [...connectStatusKey(coachId), "settings"],
    queryFn: () => fetchConnectStatus(),
    enabled: !!coachId && paymentsEnabledFor(coachId),
    retry: false,
  });
  const cardActive = cardStatus?.available === true && cardStatus.state === "active";
  const cardSetup = cardStatus?.available && cardStatus.state !== "active" ? CARD_SETUP[cardStatus.state] : null;

  useEffect(() => {
    if (cardStatus?.available) setOfferCard(cardStatus.card_payments_on);
  }, [cardStatus]);

  const venmoCheck = normalizeVenmoHandle(venmoInput);
  const paypalCheck = normalizePaypalHandle(paypalInput);
  const zelleCheck = normalizeZelleContact(zelleInput);
  const previewPayment = offeredPayment({
    venmo_handle: venmoCheck.value,
    paypal_handle: paypalCheck.value,
    zelle_contact: zelleCheck.value,
    zelle_name: zelleNameInput.trim() || null,
    offer_venmo: offerVenmo,
    offer_paypal: offerPaypal,
    offer_zelle: offerZelle,
  });

  function methodSwitch(title: string, detail: string, checked: boolean, onChange: (on: boolean) => void) {
    return (
      <label className="settings-pay-switch">
        <input
          type="checkbox"
          role="switch"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span className="settings-pay-switch-track" aria-hidden="true" />
        <span className="settings-pay-switch-text">
          <strong>{title}</strong>
          <small>{detail}</small>
        </span>
      </label>
    );
  }

  // Gate on the data actually being present, not just `isLoading` — react-query
  // reports `isLoading: false` while the query is still `enabled: false` (i.e.
  // before coachId resolves), which would otherwise let the form flash with
  // default values before the real settings arrive.
  const loading = identityLoading || !coachId || settingsLoading || settingsData === undefined;

  useEffect(() => {
    if (!coachId && !identityLoading) navigate("/login");
  }, [coachId, identityLoading]);

  useEffect(() => {
    if (settingsData) {
      const dur = settingsData.default_lesson_duration ?? 60;
      setDefaultDuration(dur);
      if (!DURATION_OPTIONS.includes(dur)) {
        setUseCustomDuration(true);
        setCustomDuration(String(dur));
      }
      setDefaultDueDate(settingsData.default_due_date_days ?? 7);
      setInvoicePrefix(settingsData.invoice_prefix ?? "INV");
      setTimeFormat(settingsData.time_format ?? "12h");
      setTimezone(settingsData.invoice_timezone || "America/Denver");

      const singular = settingsData.lesson_term_singular || "Lesson";
      const plural = settingsData.lesson_term_plural || "Lessons";
      setLessonTermSingular(singular);
      setLessonTermPlural(plural);
      if (!TERM_PRESETS.some((p) => p.singular === singular && p.plural === plural)) {
        setUseCustomTerm(true);
      }
    }
  }, [settingsData]);

  async function handleSave() {
    if (!coachId || saving) return;
    const paymentProblem = !paymentUnavailable && (venmoCheck.error || paypalCheck.error || zelleCheck.error);
    if (paymentProblem) {
      showWarning(paymentProblem);
      return;
    }
    setSaving(true);

    const { error } = await supabase
      .from("coaches")
      .update({
        default_lesson_duration: defaultDuration,
        default_due_date_days: defaultDueDate,
        invoice_prefix: invoicePrefix.trim() || "INV",
        time_format: timeFormat,
        lesson_term_singular: lessonTermSingular.trim() || "Lesson",
        lesson_term_plural: lessonTermPlural.trim() || "Lessons",
        invoice_timezone: timezone,
      })
      .eq("id", coachId);

    if (error) {
      setSaving(false);
      showError("save your settings", error);
      return;
    }

    if (!paymentUnavailable && paymentData) {
      const zelleContact = zelleCheck.value;
      const next = {
        venmo_handle: venmoCheck.value,
        paypal_handle: paypalCheck.value,
        zelle_contact: zelleContact,
        zelle_name: zelleContact ? zelleNameInput.trim() || null : null,
        offer_venmo: offerVenmo,
        offer_paypal: offerPaypal,
        offer_zelle: offerZelle,
        payment_in_messages: offerVenmo || offerPaypal || offerZelle,
      };
      const changed = (Object.keys(next) as (keyof typeof next)[]).some(
        (key) => (paymentData[key] ?? null) !== next[key]
      );
      if (changed) {
        const { error: paymentSaveError } = await supabase.from("coaches").update(next).eq("id", coachId);
        if (paymentSaveError) {
          setSaving(false);
          showError("save your payment details", paymentSaveError);
          return;
        }
        queryClient.invalidateQueries({ queryKey: ["coach-payment-details", coachId] });
      }
    }

    if (isNativeApp && notifyData) {
      const next: Record<string, unknown> = {};
      if (reminderChannel !== (notifyData.preferred_communication || "email")) next.preferred_communication = reminderChannel;
      if (notifyData.alertsAvailable && paymentAlerts !== (notifyData.push_payment_alerts !== false)) {
        next.push_payment_alerts = paymentAlerts;
      }
      if (Object.keys(next).length) {
        const { error: notifyError } = await supabase.from("coaches").update(next).eq("id", coachId);
        if (notifyError) {
          setSaving(false);
          showError("save your notification settings", notifyError);
          return;
        }
        queryClient.invalidateQueries({ queryKey: ["coach-notification-settings", coachId] });
        queryClient.invalidateQueries({ queryKey: ["coach-profile", coachId] });
      }
    }

    if (cardStatus?.available && cardActive && offerCard !== cardStatus.card_payments_on) {
      try {
        await setCardPaymentsOn(offerCard);
        queryClient.invalidateQueries({ queryKey: connectStatusKey(coachId) });
      } catch (cardError) {
        setSaving(false);
        showError("update card payments", cardError);
        return;
      }
    }

    setSaving(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
    queryClient.invalidateQueries({ queryKey: ["coach-settings", coachId] });
    queryClient.invalidateQueries({ queryKey: ["settings", coachId] });
    queryClient.invalidateQueries({ queryKey: ["invoice-settings", coachId] });
    queryClient.invalidateQueries({ queryKey: ["lesson-reminder-settings", coachId] });
  }

  async function handleChangePassword() {
    if (!newPassword || newPassword !== confirmPassword) {
      setPasswordMsg("Passwords do not match.");
      return;
    }
    if (newPassword.length < 8) {
      setPasswordMsg("Password must be at least 8 characters.");
      return;
    }
    setPasswordSaving(true);
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    setPasswordSaving(false);
    if (error) {
      setPasswordMsg(error.message);
    } else {
      setPasswordMsg("Password updated successfully.");
      setNewPassword("");
      setConfirmPassword("");
      setTimeout(() => { setShowPasswordForm(false); setPasswordMsg(""); }, 2000);
    }
  }

    async function handleDeleteAccount() {
        if (deleteConfirmText !== "DELETE" || deleting) return;
        setDeleting(true); // stays on until the page changes, or an error
        setDeleteError("");

        const { data, error } = await supabase.functions.invoke("delete-account");

        if (error || data?.error) {
            setDeleting(false);
            setDeleteError("Something went wrong. Please try again or contact support@mybillioapp.com.");
            return;
        }

        await supabase.auth.signOut();
        navigate("/");
    }

  if (loading) {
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
    <div className="settings-page">

      {/* Header */}
      <div className="settings-header">
        <button type="button" className="up-back-btn" onClick={() => navigate(-1)}>
        <FaArrowLeft />
        </button>
        <img src="/logo.png" alt="Billio" className="about-logo" />
      </div>

      <div className="settings-body">
        <h1 className="settings-title">Settings</h1>

        {/* ── Lessons ── */}
        <section className="settings-section">
          <div className="settings-section-label">
            <FaClock className="settings-section-icon" />
            {lessonTermPlural}
          </div>

          <div className="settings-card">
            <div className="settings-row-label">What do you call a {lessonTermSingular.toLowerCase()}?</div>
            <div className="settings-chip-group">
              {TERM_PRESETS.map((preset) => (
                <button
                  key={preset.singular}
                  type="button"
                  className={`settings-chip${
                    !useCustomTerm && lessonTermSingular === preset.singular && lessonTermPlural === preset.plural
                      ? " active"
                      : ""
                  }`}
                  onClick={() => {
                    setUseCustomTerm(false);
                    setLessonTermSingular(preset.singular);
                    setLessonTermPlural(preset.plural);
                  }}
                >
                  {preset.plural}
                </button>
              ))}
              <button
                type="button"
                className={`settings-chip${useCustomTerm ? " active" : ""}`}
                onClick={() => setUseCustomTerm(true)}
              >
                Custom
              </button>
            </div>
            {useCustomTerm && (
              <div className="settings-custom-duration-row">
                <input
                  type="text"
                  className="settings-prefix-input"
                  style={{ width: 110 }}
                  value={lessonTermSingular}
                  maxLength={24}
                  placeholder="Session"
                  onChange={(e) => setLessonTermSingular(e.target.value)}
                />
                <input
                  type="text"
                  className="settings-prefix-input"
                  style={{ width: 110 }}
                  value={lessonTermPlural}
                  maxLength={24}
                  placeholder="Sessions"
                  onChange={(e) => setLessonTermPlural(e.target.value)}
                />
                <span className="settings-prefix-preview">singular / plural</span>
              </div>
            )}
          </div>

          <div className="settings-card" style={{ marginTop: 10 }}>
            <div className="settings-row-label">Default {lessonTermSingular.toLowerCase()} duration</div>
            <div className="settings-chip-group">
              {DURATION_OPTIONS.map((d) => (
                <button
                  key={d}
                  type="button"
                  className={`settings-chip${!useCustomDuration && defaultDuration === d ? " active" : ""}`}
                  onClick={() => { setDefaultDuration(d); setUseCustomDuration(false); setCustomDuration(""); }}
                >
                  {d} min
                </button>
              ))}
              <button
                type="button"
                className={`settings-chip${useCustomDuration ? " active" : ""}`}
                onClick={() => {
                  if (!useCustomDuration) {
                    setUseCustomDuration(true);
                    const val = parseInt(customDuration, 10);
                    if (val > 0) setDefaultDuration(val);
                  }
                }}
              >
                Custom
              </button>
            </div>
            {useCustomDuration && (
              <div className="settings-custom-duration-row">
                <input
                  type="number"
                  min={1}
                  max={480}
                  className="settings-prefix-input"
                  style={{ width: 80 }}
                  value={customDuration}
                  onChange={(e) => {
                    const raw = e.target.value.replace(/\D/g, "");
                    setCustomDuration(raw);
                    const val = parseInt(raw, 10);
                    if (val > 0) setDefaultDuration(val);
                  }}
                />
                <span className="settings-prefix-preview">minutes</span>
              </div>
            )}
          </div>
        </section>

        {/* ── Invoices ── */}
        <section className="settings-section">
          <div className="settings-section-label">
            <FaFileInvoiceDollar className="settings-section-icon" />
            Invoices
          </div>

          <div className="settings-card">
            <div className="settings-row-label">Default due date</div>
            <div className="settings-chip-group">
              {DUE_DATE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`settings-chip${defaultDueDate === opt.value ? " active" : ""}`}
                  onClick={() => setDefaultDueDate(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="settings-card" style={{ marginTop: 10 }}>
            <div className="settings-row-label">
              <FaHashtag style={{ marginRight: 6, fontSize: 11 }} />
              Invoice number prefix
            </div>
            <div className="settings-prefix-row">
              <input
                type="text"
                className="settings-prefix-input"
                value={invoicePrefix}
                maxLength={6}
                onChange={(e) => setInvoicePrefix(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ""))}
                placeholder="INV"
              />
              <span className="settings-prefix-preview">
                {invoicePrefix || "INV"}-{new Date().getFullYear()}-A1B2
              </span>
            </div>
          </div>
        </section>

        {/* ── Notifications (App Store app only) ── */}
        {isNativeApp && pushState && pushState !== "unsupported" && (
          <section className="settings-section">
            <div className="settings-section-label">
              <FaBell className="settings-section-icon" />
              Notifications
            </div>

            <div className="settings-card">
              {pushState !== "granted" && (
                <div className="settings-action-row">
                  <span className="settings-pay-switch-text">
                    <strong>iPhone notifications {pushState === "denied" ? "off" : ""}</strong>
                    <small>
                      {pushState === "denied"
                        ? "To turn them on, open the iPhone Settings app, then Billio, then Notifications."
                        : "Allow Billio to send notifications to this iPhone."}
                    </small>
                  </span>
                  {pushState === "prompt" && (
                    <button type="button" className="settings-pay-setup-btn" onClick={turnOnPush}>
                      Turn on
                    </button>
                  )}
                </div>
              )}
              {(notifyData?.alertsAvailable ?? false) &&
                methodSwitch(
                  "Payments",
                  "When a parent pays by card or taps I've paid.",
                  paymentAlerts,
                  setPaymentAlerts,
                )}
            </div>

            {notifyData && (
              <div className="settings-card" style={{ marginTop: 10 }}>
                <div className="settings-row-label">Invoice reminders</div>
                <p className="settings-row-note">
                  When invoices are ready to review, and after automatic invoices go out.
                </p>
                <div className="settings-chip-group">
                  {["app", "email", "text", "both"].map((choice) => {
                    const locked = !isPro && (choice === "text" || choice === "both");
                    const label = choice === "app" ? "App" : choice === "email" ? "Email" : choice === "text" ? "Text" : "Both";
                    return (
                      <button
                        key={choice}
                        type="button"
                        className={`settings-chip${reminderChannel === choice ? " active" : ""}`}
                        disabled={locked}
                        onClick={() => chooseReminderChannel(choice)}
                      >
                        {locked ? `${label} · Pro` : label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        )}

        {/* ── Getting paid (optional) ── */}
        <section className="settings-section">
          <div className="settings-section-label">
            <FaWallet className="settings-section-icon" />
            Getting paid
          </div>

          <div className="settings-card">
            <div className="settings-row-label">Venmo, PayPal &amp; Zelle (optional)</div>
            <p className="settings-row-note settings-pay-intro">
              Add any of these and parents see it on the invoice link, ready to pay. Leave them
              empty if you're paid another way, like at the front desk — nothing changes.
            </p>

            {paymentUnavailable ? (
              <p className="settings-row-note">Payment details aren't available yet.</p>
            ) : (
              <>
                <label className="settings-pay-field">
                  <span>Venmo username</span>
                  <div className={`settings-pay-input settings-pay-at${venmoCheck.error ? " invalid" : ""}`}>
                    <span aria-hidden="true">@</span>
                    <input
                      type="text"
                      value={venmoInput}
                      onChange={(e) => setVenmoInput(e.target.value)}
                      placeholder="your-username"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                    />
                  </div>
                  {venmoCheck.error && <small className="settings-pay-error">{venmoCheck.error}</small>}
                </label>

                <label className="settings-pay-field">
                  <span>PayPal.Me name</span>
                  <div className={`settings-pay-input${paypalCheck.error ? " invalid" : ""}`}>
                    <input
                      type="text"
                      value={paypalInput}
                      onChange={(e) => setPaypalInput(e.target.value)}
                      placeholder="The part after paypal.me/"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                    />
                  </div>
                  {paypalCheck.error && <small className="settings-pay-error">{paypalCheck.error}</small>}
                </label>

                <label className="settings-pay-field">
                  <span>Zelle email or phone</span>
                  <div className={`settings-pay-input${zelleCheck.error ? " invalid" : ""}`}>
                    <input
                      type="text"
                      inputMode="email"
                      value={zelleInput}
                      onChange={(e) => setZelleInput(e.target.value)}
                      placeholder="you@email.com or (555) 123-4567"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                    />
                  </div>
                  {zelleCheck.error && <small className="settings-pay-error">{zelleCheck.error}</small>}
                </label>

                {zelleInput.trim() && (
                  <label className="settings-pay-field">
                    <span>Name on your Zelle account</span>
                    <div className="settings-pay-input">
                      <input
                        type="text"
                        value={zelleNameInput}
                        maxLength={60}
                        onChange={(e) => setZelleNameInput(e.target.value)}
                        placeholder="So parents know they're paying the right person"
                      />
                    </div>
                  </label>
                )}

                {(venmoCheck.value || paypalCheck.value || zelleCheck.value || cardStatus?.available) && (
                  <div className="settings-pay-methods">
                    <div className="settings-row-label">Send to parents and students</div>
                    <p className="settings-row-note">
                      Only what's on appears in invoice emails, texts, invoice links and PDFs.
                    </p>
                    {cardActive && methodSwitch("Pay online", "Card or Apple Pay through Billio", offerCard, setOfferCard)}
                    {cardSetup && (
                      <div className="settings-pay-setup">
                        <span className="settings-pay-switch-text">
                          <strong>Pay online</strong>
                          <small>{cardSetup.text}</small>
                        </span>
                        <button type="button" className="settings-pay-setup-btn" onClick={() => navigate("/payments")}>
                          {cardSetup.action}
                        </button>
                      </div>
                    )}
                    {venmoCheck.value && methodSwitch("Venmo", `@${venmoCheck.value}`, offerVenmo, setOfferVenmo)}
                    {paypalCheck.value && methodSwitch("PayPal", `paypal.me/${paypalCheck.value}`, offerPaypal, setOfferPaypal)}
                    {zelleCheck.value && methodSwitch("Zelle", zelleCheck.value, offerZelle, setOfferZelle)}
                  </div>
                )}

                {hasPaymentOptions(previewPayment) && (
                  <div className="settings-pay-preview">
                    <span>What parents see</span>
                    <PaymentOptions preview details={previewPayment} amount={120} />
                  </div>
                )}
              </>
            )}
          </div>
        </section>

        {/* ── App Preferences ── */}
        <section className="settings-section">
          <div className="settings-section-label">
            <FaRegClock className="settings-section-icon" />
            App Preferences
          </div>

          <div className="settings-card">
            <div className="settings-row-label">Time format</div>
            <div className="settings-chip-group">
              <button
                type="button"
                className={`settings-chip${timeFormat === "12h" ? " active" : ""}`}
                onClick={() => setTimeFormat("12h")}
              >
                12h (2:30 PM)
              </button>
              <button
                type="button"
                className={`settings-chip${timeFormat === "24h" ? " active" : ""}`}
                onClick={() => setTimeFormat("24h")}
              >
                24h (14:30)
              </button>
            </div>
          </div>

          <div className="settings-card" style={{ marginTop: 10 }}>
            <div className="settings-row-label">Timezone</div>
            <p className="settings-row-note">
              Used for invoice automation and lesson reminder timing.
            </p>
            <select
              className="settings-select"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
            >
              {TIMEZONE_GROUPS.map((group) => (
                <optgroup key={group.label} label={group.label}>
                  {group.options.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>

          <div className="settings-card" style={{ marginTop: 10 }}>
            <div className="settings-action-row">
              <span className="settings-pay-switch-text">
                <strong>Page walkthroughs</strong>
                <small>Show the quick tips on each page again.</small>
              </span>
              <button type="button" className="settings-pay-setup-btn" onClick={replayWalkthroughs}>
                Show again
              </button>
            </div>
          </div>
        </section>

        {/* Save button */}
        <button
          type="button"
          className="settings-save-btn"
          onClick={handleSave}
          disabled={saving}
        >
          {saved ? (
            <><FaCheck style={{ marginRight: 8 }} />Saved</>
          ) : saving ? "Saving..." : "Save Settings"}
        </button>

        {/* ── Account ── */}
        <section className="settings-section">
          <div className="settings-section-label">
            <FaKey className="settings-section-icon" />
            Account
          </div>

          <div className="settings-list">
            <button
              type="button"
              className="settings-list-item"
              onClick={() => setShowPasswordForm((v) => !v)}
            >
              <span>Change Password</span>
              <FaChevronRight className="settings-list-arrow" />
            </button>

            {showPasswordForm && (
              <div className="settings-password-form">
                <div className="input-block">
                  <label>New Password</label>
                  <input
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Min. 8 characters"
                    className="settings-input"
                  />
                </div>
                <div className="input-block">
                  <label>Confirm Password</label>
                  <input
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Repeat new password"
                    className="settings-input"
                  />
                </div>
                {passwordMsg && (
                  <p className={`settings-msg${passwordMsg.includes("success") ? " success" : " error"}`}>
                    {passwordMsg}
                  </p>
                )}
                <button
                  type="button"
                  className="settings-save-btn"
                  style={{ marginTop: 4 }}
                  onClick={handleChangePassword}
                  disabled={passwordSaving}
                >
                  {passwordSaving ? "Updating..." : "Update Password"}
                </button>
              </div>
            )}
          </div>
        </section>

        {/* ── Danger Zone ── */}
        <section className="settings-section">
          <div className="settings-section-label danger">
            <FaTrash className="settings-section-icon" />
            Danger Zone
          </div>

          <div className="settings-list">
            <button
              type="button"
              className="settings-list-item danger"
              onClick={() => setShowDeleteConfirm(true)}
            >
              <span>Delete Account</span>
              <FaChevronRight className="settings-list-arrow" />
            </button>
          </div>
        </section>

      </div>

      {/* Delete confirm modal */}
      {showDeleteConfirm && (
        <div className="billio-confirm-overlay" onClick={() => { if (!deleting) setShowDeleteConfirm(false); }}>
          <div className="billio-confirm-card" onClick={(e) => e.stopPropagation()}>
            {deleting ? (
              <div className="settings-deleting" role="status">
                <div className="billio-mini-spinner" />
                <h2>Deleting your account…</h2>
                <p>This can take a few seconds. Please keep Billio open.</p>
              </div>
            ) : (
            <>
            <div className="billio-confirm-icon">
              <FaTrash />
            </div>
            <h2>Delete Account?</h2>
            <p>
              This permanently deletes your account, all students, {lessonTermPlural.toLowerCase()},
              and invoices. <strong>This cannot be undone.</strong>
            </p>
            {isPro && (
              <p style={{ marginTop: 12 }}>
                A Pro subscription bought on the website is cancelled right away. Pay through the App
                Store? Deleting your account doesn't cancel that one: cancel it in your iPhone's
                Settings → your name → Subscriptions.
              </p>
            )}
            <p style={{ marginTop: 12 }}>
              Type <strong>DELETE</strong> to confirm:
            </p>
            <input
              type="text"
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              placeholder="DELETE"
              className="settings-input settings-delete-input"
              aria-label="Type DELETE to confirm"
              autoCapitalize="characters"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              style={{ marginBottom: 16, marginTop: 8 }}
            />
            <div className="billio-confirm-actions">
              <button
                type="button"
                className="billio-cancel-btn"
                onClick={() => { setShowDeleteConfirm(false); setDeleteConfirmText(""); }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="billio-danger-btn"
                disabled={deleteConfirmText !== "DELETE"}
                onClick={handleDeleteAccount}
              >
                Delete
              </button>
            </div>
            {deleteError && (
                <p className="settings-msg error" style={{ marginBottom: 5, marginTop: 12 }}>
                    {deleteError}
                </p>
            )}
            </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}