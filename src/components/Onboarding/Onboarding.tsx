// First-run setup for a new coach (shown on the Dashboard until it's done or
// skipped; the "Finish setting up Billio" notification reopens it).
//
// One short question per screen, like most App Store apps: a progress bar,
// Back, "Skip for now", and one button at the bottom. Full screen on a phone
// (app or browser), a centered card on a computer. Screens slide sideways.
//
// Contact: email (from sign-up) and/or phone, at least one way Billio can
// actually use. The "send my updates by" choice only appears when there's a
// choice, and only offers ways that work: texts need a phone (and Pro, and
// SMS consent); App notifications are offered in the iPhone app.

import { useState, type FormEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  FaArrowLeft, FaBell, FaCheckCircle, FaChevronRight, FaCommentDots, FaEnvelope, FaLock, FaPaperPlane, FaPlus, FaTimes,
} from "react-icons/fa";
import { supabase } from "../../lib/supabaseClient";
import { showError, showWarning } from "../../lib/notify";
import { formatUSPhoneInput } from "../../lib/phone";
import { normalizeVenmoHandle, normalizeZelleContact } from "../../lib/paymentOptions";
import { askForPushOnce, canUseAppNotifications } from "../../lib/push";
import { isNativeApp } from "../../lib/native";
// Styles: Onboarding.css, loaded with every page's CSS in styles/pageStyles.ts.

type Term = { lower: string; lowerPlural: string };
type Channel = "email" | "text" | "both" | "app";
type PayMethod = "venmo" | "zelle" | "both" | "other";

type Props = {
  coachId: string;
  profileId: string;
  isPro: boolean;
  term: Term;
  /** The coach's name from sign-up, to start the visible name from. */
  initialName: string;
  /** The profile email (from sign-up): where Billio emails the coach. */
  initialEmail: string;
  /** Saved. */
  onDone: () => void;
  onSkip: () => void;
};

const STEPS = ["welcome", "profile", "rate", "contact", "invoices", "payments"] as const;
type Step = (typeof STEPS)[number];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export default function Onboarding({ coachId, profileId, isPro, term, initialName, initialEmail, onDone, onSkip }: Props) {
  const queryClient = useQueryClient();
  const [stepIndex, setStepIndex] = useState(0);
  const [direction, setDirection] = useState<"forward" | "back">("forward");
  const [saving, setSaving] = useState(false);

  const [visibleName, setVisibleName] = useState(initialName);
  const [bio, setBio] = useState("");
  const [rate, setRate] = useState("");
  // Optional other rates (groups, competitions…): coaches.custom_rates, the
  // same list as Profile → Rates and the rate chips when adding a lesson.
  const [extraRates, setExtraRates] = useState<{ id: number; name: string; amount: string }[]>([]);
  const [email, setEmail] = useState(initialEmail);
  const [phone, setPhone] = useState("");
  const [smsConsent, setSmsConsent] = useState(false);
  const [channel, setChannel] = useState<Channel>("email");
  const [invoiceDelivery, setInvoiceDelivery] = useState<"email" | "text" | "both">("email");
  const [payMethod, setPayMethod] = useState<PayMethod>("other");
  const [venmo, setVenmo] = useState("");
  const [zelle, setZelle] = useState("");
  const [zelleName, setZelleName] = useState("");
  const [payInMessages, setPayInMessages] = useState(true);

  const step: Step = STEPS[stepIndex];

  // ── Ways Billio can reach the coach ──
  const hasEmail = EMAIL_RE.test(email.trim());
  const hasPhone = phone.replace(/\D/g, "").length === 10;
  const channelOptions: Channel[] = [
    ...(hasEmail ? (["email"] as const) : []),
    ...(hasPhone ? (["text"] as const) : []),
    ...(hasEmail && hasPhone ? (["both"] as const) : []),
    ...(isNativeApp ? (["app"] as const) : []),
  ];
  const lockedChannel = (c: Channel) => !isPro && (c === "text" || c === "both");
  const usableChannels = channelOptions.filter((c) => !lockedChannel(c));

  // The choice stays valid as the email/phone change (e.g. phone removed):
  // a way that no longer works falls back to the first one that does.
  const chosen: Channel = usableChannels.includes(channel) ? channel : usableChannels[0] ?? channel;

  function go(delta: 1 | -1) {
    setDirection(delta === 1 ? "forward" : "back");
    setStepIndex((i) => Math.min(Math.max(i + delta, 0), STEPS.length - 1));
  }

  // Checks for the current screen; returns a message when something's missing.
  function problem(): string | null {
    if (step === "profile" && !visibleName.trim()) return "Add the name families will see.";
    if (step === "rate" && !(Number(rate) > 0)) return "Add your usual hourly rate.";
    if (step === "rate" && extraRates.some((r) => (r.name.trim() || r.amount) && !(r.name.trim() && Number(r.amount) > 0))) {
      return "Give each extra rate a name and an amount, or remove it.";
    }
    if (step === "contact") {
      if (email.trim() && !hasEmail) return "Check your email address.";
      if (phone.trim() && !hasPhone) return "Check your phone number: 10 digits.";
      if (usableChannels.length === 0) {
        return hasPhone && !hasEmail
          ? "Texts from Billio are a Pro feature. Add your email so Billio can reach you."
          : "Add your email or phone number so Billio can reach you.";
      }
      if ((chosen === "text" || chosen === "both") && !smsConsent) {
        return "Tick the box to agree to texts from Billio, or choose email.";
      }
    }
    if (step === "payments") {
      const wantsVenmo = payMethod === "venmo" || payMethod === "both";
      const wantsZelle = payMethod === "zelle" || payMethod === "both";
      const venmoCheck = wantsVenmo ? normalizeVenmoHandle(venmo) : { error: null };
      const zelleCheck = wantsZelle ? normalizeZelleContact(zelle) : { error: null };
      return venmoCheck.error || zelleCheck.error || null;
    }
    return null;
  }

  async function next(e?: FormEvent) {
    e?.preventDefault();
    if (saving) return;
    const message = problem();
    if (message) {
      showWarning(message);
      return;
    }
    if (step === "payments") await save();
    else go(1);
  }

  function addExtraRate() {
    setExtraRates((rows) => [...rows, { id: Date.now() + rows.length, name: "", amount: "" }]);
  }

  function updateExtraRate(id: number, patch: Partial<{ name: string; amount: string }>) {
    setExtraRates((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }

  async function chooseChannel(c: Channel) {
    if (lockedChannel(c)) return;
    if (c === "app" && !(await canUseAppNotifications())) return;
    setChannel(c);
  }

  async function save() {
    setSaving(true);
    try {
      const wantsVenmo = payMethod === "venmo" || payMethod === "both";
      const wantsZelle = payMethod === "zelle" || payMethod === "both";
      const venmoValue = wantsVenmo ? normalizeVenmoHandle(venmo).value : null;
      const zelleValue = wantsZelle ? normalizeZelleContact(zelle).value : null;
      const consent = hasPhone && smsConsent;
      const customRates = extraRates
        .filter((r) => r.name.trim() && Number(r.amount) > 0)
        .map((r) => ({ name: r.name.trim(), amount: Number(r.amount) }));

      const { error } = await supabase
        .from("coaches")
        .update({
          visible_name: visibleName.trim(),
          default_hourly_rate: Number(rate),
          bio: bio.trim() || null,
          phone_number: hasPhone ? phone : "",
          preferred_invoice_delivery: invoiceDelivery,
          preferred_communication: chosen,
          setup_completed: true,
          sms_consent: consent,
          sms_consent_at: consent ? new Date().toISOString() : null,
          sms_consent_source: consent ? "coach_onboarding" : null,
          // Only when some were added, so nothing set elsewhere is wiped.
          ...(customRates.length ? { custom_rates: customRates } : {}),
        })
        .eq("id", coachId)
        .select();
      if (error) {
        showError("save your setup", error);
        return;
      }

      // The email Billio writes to (same as editing it on the Profile page).
      // Left alone when cleared: the coach chose phone or app instead.
      if (hasEmail && email.trim() !== initialEmail) {
        const { error: emailError } = await supabase.from("profiles").update({ email: email.trim() }).eq("id", profileId);
        if (emailError) showError("save your email — you can change it later on the Profile page", emailError);
      }

      // Saved separately so a problem here never blocks finishing setup.
      if (venmoValue || zelleValue) {
        const { error: paymentError } = await supabase
          .from("coaches")
          .update({
            venmo_handle: venmoValue,
            zelle_contact: zelleValue,
            zelle_name: zelleValue ? zelleName.trim() || null : null,
            payment_in_messages: payInMessages,
          })
          .eq("id", coachId);
        if (paymentError) showError("save your Venmo/Zelle details — you can add them later in Settings", paymentError);
      }

      await supabase.from("notifications").delete().eq("profile_id", profileId).eq("type", "onboarding");

      queryClient.invalidateQueries({ queryKey: ["coach-rates", coachId] });
      // The notification choice also shows in Profile and Settings → Notifications.
      queryClient.invalidateQueries({ queryKey: ["coach-profile", coachId] });
      queryClient.invalidateQueries({ queryKey: ["coach-notification-settings", coachId] });
      // App only: offer payment alerts before the walkthrough starts.
      await askForPushOnce();
      onDone();
    } finally {
      setSaving(false);
    }
  }

  const progress = stepIndex / (STEPS.length - 1);
  const buttonLabel = saving ? "Saving…" : step === "welcome" ? "Get started" : step === "payments" ? "Finish setup" : "Continue";
  const channelLabel: Record<Channel, string> = { email: "Email", text: "Text message", both: "Email + text", app: "App notifications" };

  return (
    <div className="ob-overlay" role="dialog" aria-modal="true" aria-label="Set up Billio">
      <form className="ob-screen" onSubmit={next} noValidate>
        <div className="ob-top">
          <button
            type="button"
            className="ob-back"
            onClick={() => go(-1)}
            aria-label="Back"
            style={{ visibility: stepIndex === 0 ? "hidden" : "visible" }}
          >
            <FaArrowLeft />
          </button>
          <div className="ob-progress" aria-hidden="true" style={{ visibility: stepIndex === 0 ? "hidden" : "visible" }}>
            <div className="ob-progress-fill" style={{ width: `${progress * 100}%` }} />
          </div>
          <button type="button" className="ob-skip" onClick={onSkip}>
            Skip for now
          </button>
        </div>

        <div className="ob-body">
          <div key={step} className={`ob-step ob-step-${direction} ob-step--${step}`}>
            {step === "welcome" && (
              <div className="ob-welcome">
                <img className="ob-welcome-logo" src="/logo.png" alt="Billio" />
                <img className="ob-welcome-art" src="/onboarding_logo.png" alt="" />
                <h2>Welcome to Billio{initialName ? `, ${initialName.split(" ")[0]}` : ""}</h2>
                <p>
                  A few quick questions so your rates, invoices and reminders are ready to go. It takes
                  about a minute, and you can change everything later in Settings.
                </p>
              </div>
            )}

            {step === "profile" && (
              <>
                <StepHead title="What should families see?" text="This name shows on your invoices and messages." />
                <Field label="Your name" htmlFor="visibleName">
                  <input
                    id="visibleName"
                    type="text"
                    value={visibleName}
                    onChange={(e) => setVisibleName(e.target.value)}
                    placeholder="Example: Coach Anna"
                    autoComplete="name"
                    autoFocus
                  />
                </Field>
                <Field label="Short bio" optional htmlFor="bio">
                  <textarea
                    id="bio"
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                    placeholder="Tell families a little about yourself…"
                    rows={3}
                  />
                </Field>
              </>
            )}

            {step === "rate" && (
              <>
                <StepHead
                  title="What do you usually charge?"
                  text={`Your hourly rate, used to price new ${term.lowerPlural}.`}
                />
                <div className="ob-rate">
                  <span>$</span>
                  <input
                    id="defaultHourlyRate"
                    type="text"
                    inputMode="decimal"
                    value={rate}
                    onChange={(e) => setRate(e.target.value.replace(/[^0-9.]/g, ""))}
                    placeholder="60"
                    aria-label="Hourly rate"
                    autoFocus
                  />
                  <small>per hour</small>
                </div>

                {extraRates.length === 0 ? (
                  <button type="button" className="ob-extra-prompt" onClick={addExtraRate}>
                    <span className="ob-option-icon"><FaPlus /></span>
                    <span className="ob-option-text">
                      <strong>Charge different rates?</strong>
                      <small>For groups, competitions, travel…</small>
                    </span>
                    <FaChevronRight className="ob-extra-chevron" />
                  </button>
                ) : (
                  <div className="ob-extra">
                    <div className="ob-group-label">Other rates</div>
                    {extraRates.map((r, index) => (
                      <div key={r.id} className="ob-extra-row">
                        <input
                          type="text"
                          value={r.name}
                          onChange={(e) => updateExtraRate(r.id, { name: e.target.value })}
                          placeholder={index === 0 ? "e.g. Group lesson" : "Name"}
                          aria-label={`Rate ${index + 2} name`}
                          autoFocus={index === extraRates.length - 1}
                        />
                        <div className="ob-extra-amount">
                          <span>$</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={r.amount}
                            onChange={(e) => updateExtraRate(r.id, { amount: e.target.value.replace(/[^0-9.]/g, "") })}
                            placeholder="40"
                            aria-label={`Rate ${index + 2} amount`}
                          />
                        </div>
                        <button
                          type="button"
                          className="ob-extra-remove"
                          onClick={() => setExtraRates((rows) => rows.filter((row) => row.id !== r.id))}
                          aria-label="Remove rate"
                        >
                          <FaTimes />
                        </button>
                      </div>
                    ))}
                    <button type="button" className="ob-extra-add" onClick={addExtraRate}>
                      <FaPlus /> Add another rate
                    </button>
                  </div>
                )}
              </>
            )}

            {step === "contact" && (
              <>
                <StepHead title="How can Billio reach you?" text="For invoice reviews, payments and reminders. Add at least one." />
                <Field label="Email" htmlFor="onboardingEmail">
                  <input
                    id="onboardingEmail"
                    type="email"
                    inputMode="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@email.com"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                </Field>
                <Field label="Phone" optional htmlFor="phoneNumber">
                  <input
                    id="phoneNumber"
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(formatUSPhoneInput(e.target.value))}
                    placeholder="(719) 123-4567"
                  />
                </Field>
                {hasPhone && (
                  <label className="ob-consent sms-consent-checkbox">
                    <input type="checkbox" checked={smsConsent} onChange={(e) => setSmsConsent(e.target.checked)} />
                    <span>
                      I agree to receive transactional SMS messages from Billio about my account, invoice review
                      reminders, billing notifications, and coaching-related app updates. Message frequency varies.
                      Message and data rates may apply. Reply STOP to opt out. Reply HELP for help.{" "}
                      <a href="/terms" target="_blank" rel="noreferrer">Terms</a> and{" "}
                      <a href="/privacy" target="_blank" rel="noreferrer">Privacy Policy</a>.
                    </span>
                  </label>
                )}

                {usableChannels.length > 1 || channelOptions.some(lockedChannel) ? (
                  <div className="ob-group">
                    <div className="ob-group-label">Send my Billio updates by</div>
                    {channelOptions.map((c) => (
                      <OptionCard
                        key={c}
                        icon={c === "email" ? <FaEnvelope /> : c === "text" ? <FaCommentDots /> : c === "both" ? <FaPaperPlane /> : <FaBell />}
                        title={channelLabel[c]}
                        text={
                          c === "email" ? email.trim()
                            : c === "text" ? phone
                            : c === "both" ? "Both, so you never miss one"
                            : "Alerts on this iPhone"
                        }
                        active={chosen === c}
                        locked={lockedChannel(c)}
                        onClick={() => chooseChannel(c)}
                      />
                    ))}
                  </div>
                ) : usableChannels.length === 1 ? (
                  <p className="ob-note">
                    <FaCheckCircle />{" "}
                    {chosen === "app"
                      ? "Billio will send you alerts on this iPhone."
                      : `Billio will email you at ${email.trim()}.`}
                  </p>
                ) : null}

              </>
            )}

            {step === "invoices" && (
              <>
                <StepHead title="How should invoices reach families?" text="The usual way. You can change it for each student." />
                <div className="ob-group">
                  {(["email", "text", "both"] as const).map((c) => (
                    <OptionCard
                      key={c}
                      icon={c === "email" ? <FaEnvelope /> : c === "text" ? <FaCommentDots /> : <FaPaperPlane />}
                      title={c === "email" ? "Email" : c === "text" ? "Text message" : "Email + text"}
                      text={
                        c === "email" ? "A branded invoice with a pay link"
                          : c === "text" ? "A short text with the pay link"
                          : "Both, for families who miss emails"
                      }
                      active={invoiceDelivery === c}
                      locked={!isPro && c !== "email"}
                      onClick={() => (isPro || c === "email") && setInvoiceDelivery(c)}
                    />
                  ))}
                </div>
              </>
            )}

            {step === "payments" && (
              <>
                <StepHead
                  title="How do parents pay you?"
                  text="Optional. Add Venmo or Zelle and parents see how to pay right on your invoices."
                />
                <div className="ob-chips onboarding-pay-choices">
                  {([
                    ["venmo", "Venmo"],
                    ["zelle", "Zelle"],
                    ["both", "Both"],
                    ["other", "Other"],
                  ] as const).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      className={`ob-chip onboarding-choice${payMethod === value ? " active" : ""}`}
                      onClick={() => setPayMethod(value)}
                      aria-pressed={payMethod === value}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {(payMethod === "venmo" || payMethod === "both") && (
                  <Field label="Venmo username" htmlFor="onboardingVenmo">
                    <input
                      id="onboardingVenmo"
                      type="text"
                      value={venmo}
                      onChange={(e) => setVenmo(e.target.value)}
                      placeholder="@your-username"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                    />
                  </Field>
                )}
                {(payMethod === "zelle" || payMethod === "both") && (
                  <>
                    <Field label="Zelle email or phone" htmlFor="onboardingZelle">
                      <input
                        id="onboardingZelle"
                        type="text"
                        inputMode="email"
                        value={zelle}
                        onChange={(e) => setZelle(e.target.value)}
                        placeholder="you@email.com or (555) 123-4567"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                      />
                    </Field>
                    <Field label="Name on your Zelle account" htmlFor="onboardingZelleName">
                      <input
                        id="onboardingZelleName"
                        type="text"
                        maxLength={60}
                        value={zelleName}
                        onChange={(e) => setZelleName(e.target.value)}
                        placeholder="So parents know they're paying the right person"
                      />
                    </Field>
                  </>
                )}
                {payMethod === "other" ? (
                  <p className="ob-note">No problem. You can add Venmo or Zelle later in Settings.</p>
                ) : (
                  <label className="ob-toggle onboarding-pay-toggle">
                    <input type="checkbox" checked={payInMessages} onChange={(e) => setPayInMessages(e.target.checked)} />
                    <span>Also include in my invoice emails and texts</span>
                  </label>
                )}
              </>
            )}
          </div>
        </div>

        <div className="ob-footer">
          <button type="submit" className="ob-primary" disabled={saving}>
            {buttonLabel}
          </button>
        </div>
      </form>
    </div>
  );
}

function StepHead({ title, text }: { title: string; text: string }) {
  return (
    <div className="ob-head">
      <h2>{title}</h2>
      <p>{text}</p>
    </div>
  );
}

function Field({ label, optional, htmlFor, children }: { label: string; optional?: boolean; htmlFor: string; children: ReactNode }) {
  return (
    <div className="ob-field">
      <label htmlFor={htmlFor}>
        {label}
        {optional && <span className="ob-optional">Optional</span>}
      </label>
      {children}
    </div>
  );
}

function OptionCard({ icon, title, text, active, locked, onClick }: {
  icon: ReactNode; title: string; text: string; active: boolean; locked: boolean; onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`ob-option${active ? " active" : ""}${locked ? " locked" : ""}`}
      onClick={onClick}
      aria-pressed={active}
      aria-disabled={locked}
    >
      <span className="ob-option-icon">{icon}</span>
      <span className="ob-option-text">
        <strong>{title}</strong>
        {text && <small>{text}</small>}
      </span>
      {locked ? (
        <span className="ob-option-pro"><FaLock /> Pro</span>
      ) : (
        <span className="ob-option-check" aria-hidden="true">{active && <FaCheckCircle />}</span>
      )}
    </button>
  );
}
