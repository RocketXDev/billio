import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "../../lib/supabaseClient";
import { getSessionAllowOffline, isNetworkError, isOffline, readDashboardBoot, saveDashboardBoot, signInWaitingForConnection } from "../../lib/offline";
import { ANY_TIME, compareLessonTimes } from "../../lib/lessonTime";
import { formatUSPhoneInput } from "../../lib/phone";
import { rememberSkippedDate, seriesSlotOf } from "../../lib/recurringSeries";
import { askForPushOnce, canUseAppNotifications, communicationChoices, forgetPushToken } from "../../lib/push";
import { forgetAppStoreUser } from "../../lib/appStoreBilling";
import { showError, showWarning } from "../../lib/notify";
import { signOutIfAccountDeleted } from "../../lib/accountGone";
import { findOrCreateStudentId } from "../../lib/students";
import { normalizeVenmoHandle, normalizeZelleContact } from "../../lib/paymentOptions";
import { cleanupInvoicesAfterLessonDelete } from "../../lib/invoiceSync";
import { createNotificationOnce, deleteNotification, dismissNotificationsOfType, markNotificationRead, notificationLink, visibleNotifications } from "../../lib/notifications";
import { fetchAllRows } from "../../lib/fetchAllRows";
import { currentWeekBounds, lessonRangeQuery, weekBounds } from "../../lib/lessonRange";
import {
  FaBars,
  FaBell,
  FaPlus,
  FaChevronRight,
  FaChevronLeft,
  FaHome,
  FaCalendarAlt,
  FaUsers,
  FaFileInvoiceDollar,
  FaEllipsisH,
  FaTrash,
  FaLock,
  FaRedoAlt,
  FaRegClock,
  FaGripVertical,
} from "react-icons/fa";
import { Link, useNavigate, useLocation } from "react-router-dom";
import { usePlan } from "../../hooks/usePlan";
import { useSettings } from "../../hooks/useSettings";
import { useDashboardWidgets } from "../../hooks/useDashboardWidgets";
import { useCoachIdentity } from "../../hooks/useCoachIdentity";
import { getDashboardTool, PAYMENTS_TOOL } from "../../lib/dashboardTools";
import { connectStatusKey, fetchConnectAvailable, paymentsEnabledFor, rememberedConnectAvailable } from "../../lib/connect";
import { virtualLessonsEnabledFor } from "../../lib/virtualLessons";
import { useLessonTerm } from "../../hooks/useLessonTerm";
import { InstallBanner, InstallGuide } from "../../components/InstallGuide/InstallGuide";
import { useInstallPrompt } from "../../hooks/useInstallPrompt";
import { createInstallNotification } from "../../lib/installNotification";
import { claimStoredReferral } from "../../lib/referral";
import { getDefaultLessonTerm } from "../../lib/professions";
import {
  DndContext,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import PageTour, { type TourStep } from "../../components/PageTour/PageTour";
import { resetTours, useFirstVisitTour } from "../../lib/tours";
import './Dashboard.css';
import "../RecurringLessons/RecurringLessons.css";

const RECURRING_DAYS = ["monday","tuesday","wednesday","thursday","friday","saturday","sunday"];
const RECURRING_DAY_LABELS = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
const RECURRING_MAX_MONTHS = 12;

function generateOccurrences(
  startDate: string,
  endDate: string,
  frequency: "weekly" | "biweekly",
  daysOfWeek: string[]
): string[] {
  const dates: string[] = [];
  const end = new Date(endDate + "T00:00:00");
  const maxEnd = new Date(startDate + "T00:00:00");
  maxEnd.setMonth(maxEnd.getMonth() + RECURRING_MAX_MONTHS);
  const cap = end < maxEnd ? end : maxEnd;
  const dayIndexes = daysOfWeek.map((d) => RECURRING_DAYS.indexOf(d)).filter((i) => i >= 0);
  const jsToMon = (jsDay: number) => (jsDay === 0 ? 6 : jsDay - 1);
  let cur = new Date(startDate + "T00:00:00");
  const startWeekMs = new Date(startDate + "T00:00:00").getTime();
  const msPerWeek = 7 * 24 * 60 * 60 * 1000;
  while (cur <= cap) {
    const monDay = jsToMon(cur.getDay());
    if (dayIndexes.includes(monDay)) {
      if (frequency === "weekly") {
        dates.push(cur.toLocaleDateString("en-CA"));
      } else {
        const weekDiff = Math.floor((cur.getTime() - startWeekMs) / msPerWeek);
        if (weekDiff % 2 === 0) dates.push(cur.toLocaleDateString("en-CA"));
      }
    }
    cur.setDate(cur.getDate() + 1);
  }
  return dates;
}

function QuickToolsSection({ pinned }: { pinned: string[] }) {
  const term = useLessonTerm();
  const { coachId } = useCoachIdentity();
  // Virtual Lessons and Accept Payments only show while this coach has them
  // (same checks as More), so a pinned one never leads to a closed page.
  const paymentsPinned = pinned.includes(PAYMENTS_TOOL.slug) && paymentsEnabledFor(coachId);
  const { data: paymentsAvailable } = useQuery({
    queryKey: connectStatusKey(coachId),
    queryFn: () => fetchConnectAvailable(coachId),
    enabled: paymentsPinned,
    initialData: () => rememberedConnectAvailable(coachId) ?? true,
    initialDataUpdatedAt: 0,
  });
  const available = (slug: string) =>
    slug === "virtual-lessons"
      ? virtualLessonsEnabledFor(coachId)
      : slug === PAYMENTS_TOOL.slug
        ? paymentsPinned && !!paymentsAvailable
        : true;
  const { setNodeRef, transform, listeners, attributes, isDragging } = useDraggable({
    id: "quickTools",
  });

  const style = {
    transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
    opacity: isDragging ? 0.5 : 1,
    zIndex: isDragging ? 50 : undefined,
    position: isDragging ? ("relative" as const) : undefined,
  };

  return (
    <section ref={setNodeRef} style={style} className="dashboard-section quick-tools-section">
      <div className="section-title-row">
        <h3>Quick Tools</h3>
        <button
          type="button"
          className="drag-handle"
          aria-label="Drag to reposition"
          {...attributes}
          {...listeners}
        >
          <FaGripVertical />
        </button>
      </div>

      <div className="quick-tools-row">
        {pinned.map((slug) => {
          const tool = getDashboardTool(slug, term);
          if (!tool || !available(slug)) return null;
          return (
            <Link key={slug} to={`/${slug}`} className="quick-tool-card">
              <div className="quick-tool-icon">{tool.icon}</div>
              <span>{tool.title}</span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}

function QuickToolsDropSlot({ position, active }: { position: number; active: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: `quick-tools-slot-${position}` });

  if (!active) return null;

  return (
    <div
      ref={setNodeRef}
      className={`quick-tools-drop-slot${isOver ? " over" : ""}`}
    />
  );
}

function Dashboard() {
  const [fullName, setFullName] = useState("");
  const [profileId, setProfileId] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [coachId, setCoachId] = useState("");
  const [visibleName, setVisibleName] = useState("");
  const [defaultHourlyRate, setDefaultHourlyRate] = useState("");
  const [bio, setBio] = useState("");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [avatarUrl, setAvatarUrl] = useState("");
  const [coachTimezone, setCoachTimezone] = useState("America/Denver");

  // Onboarding specific
  const [preferredCommunication, setPreferredCommunication] = useState("email");
  const [preferredInvoiceDelivery, setPreferredInvoiceDelivery] = useState("email");

  //Lessons and other functions
  const [showAddLesson, setShowAddLesson] = useState(false);
  const [studentName, setStudentName] = useState("");
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const [lessonDate, setLessonDate] = useState("");
  const [startTime, setStartTime] = useState("");
  // "Any time" lesson: a date and a student, no time yet (lib/lessonTime.ts).
  const [noSetTime, setNoSetTime] = useState(false);
  const [durationMinutes, setDurationMinutes] = useState("30");
  const [lessonType, setLessonType] = useState("");
  const [hourlyRate, setHourlyRate] = useState("");
  const [notes, setNotes] = useState("");
  const [showRateSheet, setShowRateSheet] = useState(false);
  const [showEditLesson, setShowEditLesson] = useState(false);
  const [editingLesson, setEditingLesson] = useState<any>(null);

  // Recurring lesson states
  const [isRecurring, setIsRecurring] = useState(false);
  const [recurringFrequency, setRecurringFrequency] = useState<"weekly" | "biweekly">("weekly");
  const [recurringDays, setRecurringDays] = useState<string[]>([]);
  const [recurringEndDate, setRecurringEndDate] = useState("");

  // Coaches info
  const [coachSmsConsent, setCoachSmsConsent] = useState(false);
  // Optional "How do parents pay you?" step. "other" (the default) saves
  // nothing — e.g. coaches paid at the rink's front desk.
  const [onboardingPayMethod, setOnboardingPayMethod] = useState<"venmo" | "zelle" | "both" | "other">("other");
  const [onboardingVenmo, setOnboardingVenmo] = useState("");
  const [onboardingZelle, setOnboardingZelle] = useState("");
  const [onboardingZelleName, setOnboardingZelleName] = useState("");
  const [onboardingPayInMessages, setOnboardingPayInMessages] = useState(true);

  // Invoices
  const [isSaving, setIsSaving] = useState(false); 
  const [isDeleting, setIsDeleting] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const navigate = useNavigate();
  const location = useLocation();
  const { isPro } = usePlan();
  const { settings } = useSettings();
  const term = useLessonTerm();
  const { pinned, quickToolsPosition, setQuickToolsPosition, widgetsLoading } = useDashboardWidgets();
  const [quickToolsDragging, setQuickToolsDragging] = useState(false);
  const dndSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } })
  );
  const { shouldShow, remindLater } = useInstallPrompt();
  const [, setShowUpgradeToast] = useState(false);
  const [showInstallGuide, setShowInstallGuide] = useState(false);

  const queryClient = useQueryClient();

  // The Today and This Week cards are all that read lessons here, so load
  // just this Monday–Sunday instead of the coach's whole history.
  const lessonWeek = currentWeekBounds();
  const { data: lessonsData } = useQuery({
    ...lessonRangeQuery(coachId, lessonWeek.from, lessonWeek.to),
    enabled: !!coachId,
  });
  const lessons = lessonsData ?? [];

  // The This Week card's ‹ › arrows: 0 = this week, -1 = last week, 1 = next.
  // Another week loads on its own (Today keeps reading this week). Until the
  // shown week's numbers are in, the card shows a spinner, not $0.00.
  const [weekOffset, setWeekOffset] = useState(0);
  const shownWeek = weekBounds(weekOffset);
  const { data: shownWeekData } = useQuery({
    ...lessonRangeQuery(coachId, shownWeek.from, shownWeek.to),
    enabled: !!coachId && weekOffset !== 0,
  });
  const shownWeekLessons = weekOffset === 0 ? lessons : shownWeekData ?? [];

  const { data: coachStudentsData } = useQuery({
    queryKey: ["coach-students", coachId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("coach_students")
        .select("student_id, students(id, student_name)")
        .eq("coach_id", coachId);
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!coachId,
  });
  const coachStudents = coachStudentsData ?? [];

  const { data: invoicesData } = useQuery({
    // Own key, not the Invoices page's ["invoices", coachId]: this loads fewer
    // fields, and sharing the cache entry let the Invoices page reuse this
    // slimmer copy — hiding sibling Combine (needs parent phone/email) and
    // mis-grouping past invoices (needs invoice_lessons dates). Still under
    // the ["invoices", coachId] prefix, so existing invalidations refresh it.
    queryKey: ["invoices", coachId, "dashboard"],
    // Paged past Supabase's 1,000-row cap (see fetchAllRows).
    queryFn: () =>
      fetchAllRows((from, to) =>
        supabase
          .from("invoices")
          .select("*, students(student_name)")
          .eq("coach_id", coachId)
          .order("created_at", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to)
      ),
    enabled: !!coachId,
  });
  const invoices = invoicesData ?? [];
  const weekLoading = (weekOffset === 0 ? lessonsData : shownWeekData) === undefined || invoicesData === undefined;

  // `loading` only covers the initial profile/coach bootstrap — once it flips
  // false, coachId is set and these three queries become enabled, but they
  // still need a beat to actually fetch. Wait for them too so stat cards and
  // the lesson list don't render empty before the real data arrives.
  const dataLoading =
    loading ||
    lessonsData === undefined ||
    coachStudentsData === undefined ||
    invoicesData === undefined ||
    widgetsLoading;

  const { data: coachRatesData } = useQuery({
    queryKey: ["coach-rates", coachId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("coaches")
        .select("default_hourly_rate, custom_rates")
        .eq("id", coachId)
        .single();
      if (error) throw error;
      return data;
    },
    enabled: !!coachId,
  });

  const rateOptions: any[] = [];
  if (coachRatesData?.default_hourly_rate) {
    rateOptions.push({ name: "Default", amount: Number(coachRatesData.default_hourly_rate) });
  }
  if (Array.isArray(coachRatesData?.custom_rates)) {
    rateOptions.push(...coachRatesData.custom_rates);
  }
  const visibleRates = rateOptions.slice(0, 3);
  const hiddenRates = rateOptions.slice(3);

  // First-visit walkthrough (components/PageTour, lib/tours.ts).
  const dashboardTour = useFirstVisitTour("dashboard", !dataLoading && !showOnboarding);

  // App only: coaches who finished onboarding before payment alerts existed are
  // asked once, a few seconds after the Dashboard settles and never on top of
  // the walkthrough (if it opens, this waits until it's done).
  useEffect(() => {
    if (dataLoading || showOnboarding || dashboardTour.open) return;
    const timer = setTimeout(() => askForPushOnce(), 3000);
    return () => clearTimeout(timer);
  }, [dataLoading, showOnboarding, dashboardTour.open]);
  const dashboardTourSteps: TourStep[] = [
    {
      target: '[data-tour="add-lesson"]',
      title: "Start here",
      text: `Add each ${term.lower} after you teach it. Billio keeps track of what's owed.`,
    },
    {
      target: '[data-tour="stats"]',
      title: "Your week at a glance",
      text: `Earnings, ${term.lowerPlural} and unpaid invoices, always up to date.`,
    },
    {
      target: '[data-tour="bell"]',
      title: "Updates land here",
      text: "Payments, invoice reminders and tips.",
    },
  ];

  // The Dashboard's walkthrough reopens on its own (resetTours signals it).
  async function resetAllTutorials() {
    setNotificationsOpen(false);
    await resetTours(coachId);
  }

  // The referral code was stored back when the invite link was opened —
  // possibly in a different session, before this coach existed. The dashboard
  // is the first place a coach row is guaranteed to exist, so attach it here.
  // claimStoredReferral is a no-op once there's nothing left to claim.
  useEffect(() => {
    if (!coachId) return;
    claimStoredReferral();
  }, [coachId]);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get("upgraded") === "1") {
      setShowUpgradeToast(true);
      setTimeout(() => setShowUpgradeToast(false), 4000);
      window.history.replaceState({}, "", "/dashboard");
    }
  }, [location.search]);

  // Account setup below creates the profile/coach rows on a first visit.
  // React StrictMode (dev) runs effects twice on mount, which created two
  // coach rows for a new account (and then nothing could load either) —
  // run it once per mount.
  const dashboardSetupStarted = useRef(false);
  // Opened from the saved copy (offline / weak signal): load properly once
  // the connection is back (see the "online" listener below).
  const openedFromSavedCopy = useRef(false);
  const reloadDashboard = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (dashboardSetupStarted.current) return;
    dashboardSetupStarted.current = true;

    async function loadDashboard() {
      // A reload after reconnecting keeps the saved copy on screen meanwhile.
      if (!openedFromSavedCopy.current) setLoading(true);

      // Offline, an expired sign-in still counts (lib/offline.ts).
      const session = await getSessionAllowOffline();
      const user = session?.user;

      if (!user) {
        window.location.href = "/login";
        return;
      }

      // Offline, or a weak signal that hasn't answered in a few seconds:
      // draw from what the last successful start remembered (and the saved
      // lessons/invoices), instead of a loading screen that never ends.
      const boot = readDashboardBoot(user.id);
      let shownSaved = false;
      const showSaved = () => {
        if (!boot || shownSaved) return shownSaved;
        shownSaved = true;
        openedFromSavedCopy.current = true;
        setFullName((name) => name || boot.fullName);
        setProfileId((id) => id || boot.profileId);
        setCoachId((id) => id || boot.coachId);
        setAvatarUrl((url) => url || boot.avatarUrl);
        setCoachTimezone(boot.timezone || "America/Denver");
        setLoading(false);
        return true;
      };
      if (isOffline() && showSaved()) return;
      // Expired sign-in that couldn't be refreshed: the requests below wait
      // for a connection, so show the saved copy now and let them finish
      // (or fail) in the background.
      if (signInWaitingForConnection(session)) showSaved();
      const slowTimer = window.setTimeout(showSaved, 5000);

      const metadataFullName = user.user_metadata.full_name || "New User";
      const metadataRole = user.user_metadata.role || "coach";
      const metadataProfession = user.user_metadata.profession || "coach";

      // Create the profile from the sign-up details only if it doesn't exist
      // yet. This used to upsert on every Dashboard load, which wrote to the
      // database on each visit and overwrote any name/email the coach had
      // since changed on the Profile page with the original sign-up values.
      const loadProfile = () =>
        supabase.from("profiles").select("*").eq("user_id", user.id).maybeSingle();

      let { data: profileData, error: profileError } = await loadProfile();

      // No profile can also mean the account was deleted on another device
      // while this one stayed signed in: sign out instead of recreating it.
      if (!profileData && !profileError && (await signOutIfAccountDeleted())) return;

      if (!profileData && !profileError) {
        // ignoreDuplicates = ON CONFLICT DO NOTHING, so a second tab racing
        // to create the same profile can't overwrite it; re-read either way.
        const { error: insertError } = await supabase.from("profiles").upsert(
          {
            user_id: user.id,
            full_name: metadataFullName,
            email: user.email,
            role: metadataRole,
          },
          { onConflict: "user_id", ignoreDuplicates: true }
        );
        ({ data: profileData, error: profileError } = insertError
          ? { data: null, error: insertError }
          : await loadProfile());
      }

      if (profileError && isNetworkError(profileError) && showSaved()) {
        window.clearTimeout(slowTimer);
        return;
      }

      if (profileError || !profileData) {
        window.clearTimeout(slowTimer);
        if (await signOutIfAccountDeleted()) return;
        console.log("Profile load error:", profileError);
        showError("load your account", profileError);
        setLoading(false);
        return;
      }

      setFullName(profileData.full_name);
      setProfileId(profileData.id);

      // Create install prompt notification once
      await createInstallNotification(profileData.id);

      // Load notifications
      const { data: notificationData, error: notificationError } = await supabase
        .from("notifications")
        .select("*")
        .eq("profile_id", profileData.id)
        .order("created_at", { ascending: false });

      if (notificationError) {
        console.log("Notification load error:", notificationError);
      }

      let loadedNotifications = visibleNotifications(notificationData || []);

      const tutorialResetNotificationDeleted =
        localStorage.getItem("billio_tutorial_reset_notification_deleted") === "1";

      // Checked on every row, dismissed ones included: a dismissed row means the
      // coach deleted it, so it must not be created again.
      const hasTutorialResetNotification = (notificationData || []).some(
        (notification) => notification.type === "tutorial_reset"
      );

      if (!tutorialResetNotificationDeleted && !hasTutorialResetNotification) {
        const { data: tutorialResetNotification, error: tutorialResetNotificationError } =
          await supabase
            .from("notifications")
            .insert({
              profile_id: profileData.id,
              title: "Complete tutorials again",
              message:
                `Tap here to reset the walkthroughs for Dashboard, ${term.plural}, Students, Invoices, and More.`,
              type: "tutorial_reset",
              is_read: false,
            })
            .select()
            .single();

        if (tutorialResetNotificationError) {
          console.log(
            "Tutorial reset notification error:",
            tutorialResetNotificationError
          );
        }

        if (tutorialResetNotification) {
          loadedNotifications = [tutorialResetNotification, ...loadedNotifications];
        }
      }

      setNotifications(loadedNotifications);

      // Create coach profile if role is coach
      if (profileData.role === "coach") {
        const { data: coachData, error: coachLookupError } = await supabase
          .from("coaches")
          .select("*")
          .eq("profile_id", profileData.id)
          .maybeSingle();

        // Connection lost mid-start: never take that as "no coach yet".
        if (coachLookupError && isNetworkError(coachLookupError) && showSaved()) {
          window.clearTimeout(slowTimer);
          return;
        }

        if (coachLookupError) {
          console.log("Coach lookup error:", coachLookupError);
          showError("load your account", coachLookupError);
        }

        if (!coachData) {
        const defaultTerm = getDefaultLessonTerm(metadataProfession);
        const { data: newCoach, error: coachInsertError } = await supabase
          .from("coaches")
          .insert({
            profile_id: profileData.id,
            active: true,
            setup_completed: false,
            profession: metadataProfession,
            lesson_term_singular: defaultTerm.singular,
            lesson_term_plural: defaultTerm.plural,
          })
          .select()
          .single();

        if (coachInsertError) {
          console.log("Coach insert error:", coachInsertError);
          showError("set up your account", coachInsertError);
        }

        if (newCoach) {
          setCoachId(newCoach.id);
          // useCoachIdentity ran in parallel with this setup and cached "no
          // coach yet" (for 10 min) — refetch it, or every widget waiting on
          // it keeps the page on the loading screen and onboarding never shows.
          queryClient.invalidateQueries({ queryKey: ["coach-identity"] });
          setShowOnboarding(true);
          setAvatarUrl("");
        }
        } else {
          setCoachId(coachData.id);
          setAvatarUrl(coachData.avatar_url || "");
          setCoachTimezone(coachData.invoice_timezone || "America/Denver");
          saveDashboardBoot({
            userId: user.id,
            profileId: profileData.id,
            coachId: coachData.id,
            fullName: profileData.full_name || "",
            avatarUrl: coachData.avatar_url || "",
            timezone: coachData.invoice_timezone || "America/Denver",
          });

          if (!coachData.setup_completed) {
            setShowOnboarding(true);

            // Setup reminder in the bell, once (never re-created after the
            // coach deletes it).
            const { created: onboardingNotification, error: onboardingNotificationError } =
              await createNotificationOnce({
                profile_id: profileData.id,
                title: "Finish setting up Billio",
                message:
                  "Complete your coach setup so Billio can calculate lesson rates and billing correctly.",
                type: "onboarding",
              });
            if (onboardingNotificationError) {
              console.log("Onboarding notification error:", onboardingNotificationError);
            }
            if (onboardingNotification) {
              setNotifications((prev) => [onboardingNotification, ...prev]);
            }
          } else {
            // Setup is done: hide the setup reminder. Dismissing keeps the row,
            // so the "create it once" upsert above doesn't add it back.
            await dismissNotificationsOfType(profileData.id, "onboarding");

            // remove locally too
            setNotifications((prev) =>
              prev.filter(
                (notification) => notification.type !== "onboarding"
              )
            );
          }

          // Heads-up when a manually-comped account (Pro, but no real Stripe
          // subscription behind it) is about to reach its
          // subscription_period_end. Scoped to stripe_subscription_id being
          // null on purpose — real Stripe subscribers (including active
          // trials) are excluded, since without a cancel_at_period_end field
          // there's no way to tell "renewing normally" apart from "about to
          // lose access", and false-alarming a paying/trialing customer is
          // worse than staying quiet.
          const FIVE_DAYS_MS = 5 * 24 * 60 * 60 * 1000;
          const now = Date.now();

          const periodEndMs = coachData.subscription_period_end
            ? new Date(coachData.subscription_period_end).getTime()
            : null;
          const compedExpiringSoon =
            coachData.plan === "pro" &&
            !coachData.stripe_subscription_id &&
            !!periodEndMs &&
            periodEndMs > now &&
            periodEndMs - now <= FIVE_DAYS_MS;

          if (compedExpiringSoon) {
            const expiryLabel = new Date(periodEndMs!).toLocaleDateString("en-US", {
              month: "long",
              day: "numeric",
            });

            const { created: expiringNotification, error: expiringNotificationError } =
              await createNotificationOnce({
                profile_id: profileData.id,
                title: "Your Pro access ends soon",
                message: `Your Pro access ends on ${expiryLabel}. Visit the Upgrade page to keep your Pro features.`,
                type: "subscription_expiring",
              });

            if (expiringNotificationError) {
              console.log(
                "Subscription expiring notification error:",
                expiringNotificationError
              );
            }

            if (expiringNotification) {
              setNotifications((prev) => [expiringNotification, ...prev]);
            }
          } else if (
            (notificationData || []).some((n) => n.type === "subscription_expiring")
          ) {
            // No longer applicable (renewed, converted, downgraded, or past
            // the window) — clear the stale heads-up.
            await supabase
              .from("notifications")
              .delete()
              .eq("profile_id", profileData.id)
              .eq("type", "subscription_expiring");

            setNotifications((prev) =>
              prev.filter((n) => n.type !== "subscription_expiring")
            );
          }
        }
      }

      window.clearTimeout(slowTimer);
      openedFromSavedCopy.current = false;
      setLoading(false);
    }

    reloadDashboard.current = () => void loadDashboard();
    loadDashboard();
  },[]);

  // Opened from the saved copy: once there's a connection, load properly
  // (notifications, fresh account details).
  useEffect(() => {
    const onOnline = () => {
      if (openedFromSavedCopy.current) reloadDashboard.current?.();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []);

  async function handleLogout() {
    await forgetPushToken();
    await forgetAppStoreUser();
    await supabase.auth.signOut();
    window.location.href = "/login";
  }

  async function markNotificationAsRead(notification: any) {
    if (notification.type === "onboarding") {
      setShowOnboarding(true);
    }

    if (notification.type === "install_prompt") {
      setShowInstallGuide(true);
      setNotificationsOpen(false);
    }

    if (notification.type === "tutorial_reset") {
      resetAllTutorials();
    }

    if (notification.type === "subscription_expiring") {
      setNotificationsOpen(false);
      navigate("/upgrade");
    }

    const link = notificationLink(notification);
    if (link) {
      setNotificationsOpen(false);
      navigate(link);
    }

    const error = await markNotificationRead(notification);
    if (error) {
      console.log("Mark notification read error:", error);
      return;
    }

    setNotifications((prev) =>
      prev.map((item) =>
        item.id === notification.id
          ? { ...item, is_read: true }
          : item
      )
    );
  }

  async function handleDeleteNotification(notificationId: string, notificationType?: string) {
    const error = await deleteNotification({ id: notificationId, type: notificationType });

    if (error) {
      console.log("Delete notification error:", error);
      showError("delete the notification", error);
      return;
    }

    setNotifications((prev) =>
      prev.filter((notification) => notification.id !== notificationId)
    );
  }

  async function handleSaveOnboarding(e: any) {
    e.preventDefault();

    if (!defaultHourlyRate || Number(defaultHourlyRate) <= 0) {
    showWarning("Please enter your hourly rate before finishing setup.");
    return;
    }

    if (!coachId) return;

    // Optional payment details: blank fields are simply skipped; only
    // something typed in the wrong format stops the save.
    const wantsVenmo = onboardingPayMethod === "venmo" || onboardingPayMethod === "both";
    const wantsZelle = onboardingPayMethod === "zelle" || onboardingPayMethod === "both";
    const venmo = wantsVenmo ? normalizeVenmoHandle(onboardingVenmo) : { value: null, error: null };
    const zelle = wantsZelle ? normalizeZelleContact(onboardingZelle) : { value: null, error: null };
    if (venmo.error || zelle.error) {
      showWarning((venmo.error || zelle.error)!);
      return;
    }

    const { error } = await supabase
      .from("coaches")
      .update({
        visible_name: visibleName,
        default_hourly_rate: Number(defaultHourlyRate),
        bio: bio || null,
        phone_number: phoneNumber,
        preferred_invoice_delivery: preferredInvoiceDelivery,
        preferred_communication: preferredCommunication,
        setup_completed: true,
        sms_consent: coachSmsConsent,
        sms_consent_at: coachSmsConsent ? new Date().toISOString() : null,
        sms_consent_source: coachSmsConsent ? "coach_onboarding" : null,
      })
      .eq("id", coachId)
      .select();

    if (error) {
      console.log("Onboarding save error:", error);
      showError("save your setup", error);
      return;
    }

    // Saved separately so a problem here never blocks finishing setup.
    if (venmo.value || zelle.value) {
      const { error: paymentError } = await supabase
        .from("coaches")
        .update({
          venmo_handle: venmo.value,
          zelle_contact: zelle.value,
          zelle_name: zelle.value ? onboardingZelleName.trim() || null : null,
          payment_in_messages: onboardingPayInMessages,
        })
        .eq("id", coachId);
      if (paymentError) {
        showError("save your Venmo/Zelle details — you can add them later in Settings", paymentError);
      }
    }

    await supabase
      .from("notifications")
      .delete()
      .eq("profile_id", profileId)
      .eq("type", "onboarding");

    // remove onboarding notification locally
    setNotifications((prev) =>
      prev.filter(
        (notification) => notification.type !== "onboarding"
      )
    );

    queryClient.invalidateQueries({ queryKey: ["coach-rates", coachId] });
    // The notification choice also shows in Profile and Settings → Notifications.
    queryClient.invalidateQueries({ queryKey: ["coach-profile", coachId] });
    queryClient.invalidateQueries({ queryKey: ["coach-notification-settings", coachId] });
    // App only: offer payment alerts before the walkthrough starts.
    await askForPushOnce();
    setShowOnboarding(false);
  }

  async function handleSkipOnboarding() {
    setShowOnboarding(false);
  }

  // Today's date and current time in the coach's chosen timezone (falls back
  // to America/Denver, same default used for invoice automation).
  function getNowInTimezone(timezone: string) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date());

    const get = (type: string) => parts.find((p) => p.type === type)?.value || "";

    return {
      date: `${get("year")}-${get("month")}-${get("day")}`,
      // Midnight can come back as "24" instead of "00" under hour12:false.
      time: `${get("hour") === "24" ? "00" : get("hour")}:${get("minute")}`,
    };
  }

  function openAddLesson() {
    if (coachRatesData?.default_hourly_rate) {
      setHourlyRate(String(coachRatesData.default_hourly_rate));
    }
    setDurationMinutes(String(settings.defaultLessonDuration));

    const { date, time } = getNowInTimezone(coachTimezone);
    setLessonDate(date);
    setStartTime(time);

    setShowAddLesson(true);
  }

  function formatTime(time: string) {
    if (!time) return ANY_TIME;

    const [hourString, minuteString] = time.split(":");
    const date = new Date();
    date.setHours(Number(hourString), Number(minuteString), 0);

    return date.toLocaleTimeString("en-US", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    });
  }

  function formatMoney(amount: any) {
    return Number(amount || 0).toLocaleString("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }
  const recurringPreviewCount =
    isRecurring && lessonDate && recurringEndDate && recurringDays.length > 0
      ? generateOccurrences(lessonDate, recurringEndDate, recurringFrequency, recurringDays).length
      : 0;

  function toggleRecurringDay(day: string) {
    setRecurringDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]
    );
  }

  function handleToggleRecurring() {
    if (!isRecurring && lessonDate) {
      const jsDay = new Date(lessonDate + "T00:00:00").getDay();
      const monIdx = jsDay === 0 ? 6 : jsDay - 1;
      setRecurringDays([RECURRING_DAYS[monIdx]]);
    }
    setIsRecurring((prev) => !prev);
  }

  async function handleCreateLesson(e: any) {
    e.preventDefault();

    if (isSubmitting) return;
    setIsSubmitting(true);

    try {

      if (!coachId) return;

      const cleanStudentName = studentName.trim();

      if (!cleanStudentName) {
        showWarning("Please enter a student name.");
        return;
      }

      const { id: finalStudentId, error: studentError } =
        await findOrCreateStudentId(coachId, cleanStudentName, selectedStudentId);
      if (studentError || !finalStudentId) {
        showError("save the lesson", studentError);
        return;
      }

      if (isRecurring) {
        if (recurringDays.length === 0) { showWarning("Please select at least one day."); return; }
        if (!recurringEndDate) { showWarning("Please select an end date."); return; }
        if (recurringEndDate <= lessonDate) { showWarning("End date must be after start date."); return; }

        const seriesPayload = {
          coach_id: coachId,
          student_id: finalStudentId,
          title: lessonType || null,
          start_time: startTime,
          duration_minutes: Number(durationMinutes),
          hourly_rate: hourlyRate ? Number(hourlyRate) : null,
          frequency: recurringFrequency,
          days_of_week: recurringDays,
          start_date: lessonDate,
          end_date: recurringEndDate,
          notes: notes || null,
          active: true,
          updated_at: new Date().toISOString(),
        };

        const { data: newSeries, error: seriesError } = await supabase
          .from("recurring_lessons")
          .insert(seriesPayload)
          .select()
          .single();

        if (seriesError || !newSeries) {
          console.log("Series create error:", seriesError);
          showError("save the lesson", seriesError);
          return;
        }

        const occurrences = generateOccurrences(lessonDate, recurringEndDate, recurringFrequency, recurringDays);
        if (occurrences.length > 0) {
          const calculatedRate = Number(hourlyRate) * (Number(durationMinutes) / 60);
          const lessonRows = occurrences.map((date) => ({
            coach_id: coachId,
            student_id: finalStudentId,
            lesson_date: date,
            start_time: startTime,
            duration_minutes: Number(durationMinutes),
            lesson_type: lessonType || null,
            hourly_rate: Number(hourlyRate),
            rate: calculatedRate,
            billing_status: "unbilled",
            notes: notes || null,
            is_recurring: true,
            recurring_series_id: newSeries.id,
            recurring_occurrence_date: date,
          }));
          const { error: lessonError } = await supabase.from("lessons").insert(lessonRows);
          if (lessonError) { console.log("Recurring lesson insert error:", lessonError); showError("save the lesson", lessonError); }
        }

        queryClient.invalidateQueries({ queryKey: ["recurring-lessons", coachId] });
      } else {
        const calculatedRate = Number(hourlyRate) * (Number(durationMinutes) / 60);

        const { error: lessonError } = await supabase.from("lessons").insert({
          coach_id: coachId,
          student_id: finalStudentId,
          lesson_date: lessonDate,
          start_time: noSetTime ? null : startTime,
          duration_minutes: Number(durationMinutes),
          lesson_type: lessonType || null,
          hourly_rate: Number(hourlyRate),
          rate: calculatedRate,
          notes: notes || null,
        });

        if (lessonError) {
          console.log("Lesson create error:", lessonError);
          showError("save the lesson", lessonError);
          return;
        }
      }

      queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
      queryClient.invalidateQueries({ queryKey: ["coach-students", coachId] });

      setStudentName("");
      setSelectedStudentId(null);
      setLessonDate("");
      setStartTime("");
    setNoSetTime(false);
      setDurationMinutes(String(settings.defaultLessonDuration));
      setLessonType("");
      setHourlyRate("");
      setNotes("");
      setIsRecurring(false);
      setRecurringFrequency("weekly");
      setRecurringDays([]);
      setRecurringEndDate("");
      setShowAddLesson(false);

    } finally {
      setIsSubmitting(false)
    }
  }

  function openEditLesson(lesson: any) {
    setEditingLesson(lesson);

    setStudentName(lesson.students?.student_name || lesson.student_name || "");
    setLessonDate(lesson.lesson_date || "");
    setStartTime(lesson.start_time?.slice(0, 5) || "");
    setNoSetTime(!lesson.start_time && !lesson.is_recurring && !lesson.group_lesson_id);
    setDurationMinutes(String(lesson.duration_minutes || "30"));
    setLessonType(lesson.lesson_type || "");
    setHourlyRate(String(lesson.hourly_rate || ""));
    setNotes(lesson.notes || "");

    setShowEditLesson(true);
  }

  function closeEditLesson() {
    setShowEditLesson(false);
    setEditingLesson(null);

    setStudentName("");
    setSelectedStudentId(null);
    setLessonDate("");
    setStartTime("");
    setNoSetTime(false);
    setDurationMinutes(String(settings.defaultLessonDuration));
    setLessonType("");
    setHourlyRate("");
    setNotes("");
  }

  async function handleUpdateLesson(e: any) {
    e.preventDefault();

    if (isSaving) return;
    setIsSaving(true);

    try {

      if (!editingLesson || !coachId) return;

      const calculatedRate =
        Number(hourlyRate) * (Number(durationMinutes) / 60);

      const { error } = await supabase
        .from("lessons")
        .update({
          lesson_date: lessonDate,
          start_time: noSetTime ? null : startTime,
          duration_minutes: Number(durationMinutes),
          lesson_type: lessonType || null,
          hourly_rate: Number(hourlyRate),
          rate: calculatedRate,
          notes: notes || null,
        })
        .eq("id", editingLesson.id)
        .eq("coach_id", coachId);

      if (error) {
        console.log("Update dashboard lesson error:", error);
        showError("update the lesson", error);
        return;
      }

      queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
      closeEditLesson();

    } finally {
      setIsSaving(false);
    }

  }

  async function handleDeleteLesson(lessonId: string) {

    if (isDeleting) return;
    setIsDeleting(true);

    try {

      // Read before deleting, so a recurring lesson's series remembers it.
      const seriesSlot = await seriesSlotOf(lessonId);
      const invoiceCleanupError = await cleanupInvoicesAfterLessonDelete(lessonId, coachId);

      if (invoiceCleanupError) showError("update the related invoice", invoiceCleanupError);

      const { error } = await supabase
        .from("lessons")
        .delete()
        .eq("id", lessonId)
        .eq("coach_id", coachId);

      if (error) {
        console.log("Delete dashboard lesson error:", error);
        showError("delete the lesson", error);
        return;
      }

      await rememberSkippedDate(coachId, seriesSlot);
      if (seriesSlot) queryClient.invalidateQueries({ queryKey: ["recurring-lessons", coachId] });

      queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
      queryClient.invalidateQueries({ queryKey: ["invoices", coachId] });
      closeEditLesson();

    } finally {
      setIsDeleting(false)
    }

    
  }

  function getLocalToday() {
    const now = new Date();

    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");

    return `${year}-${month}-${day}`;
  }

  const today = getLocalToday();

  const todayLessons = lessons.filter(
    (lesson) => lesson.lesson_date === today
  );

  const upcomingTodayLessons = todayLessons
  .filter((lesson) => getLessonStatus(lesson) === "upcoming")
  .sort(compareLessonTimes);

  const todayEarnings = todayLessons.reduce(
    (total, lesson) => total + Number(lesson.rate || 0),
    0
  );

  const weekLessons = shownWeekLessons.filter(
    (lesson) => lesson.lesson_date >= shownWeek.from && lesson.lesson_date <= shownWeek.to
  );
  const weekTitle =
    weekOffset === 0 ? "This Week" : weekOffset === -1 ? "Last Week" : weekOffset === 1 ? "Next Week" : null;
  const weekRangeLabel = (() => {
    const start = new Date(`${shownWeek.from}T00:00:00`);
    const end = new Date(`${shownWeek.to}T00:00:00`);
    const startLabel = start.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    const endLabel = end.toLocaleDateString("en-US", start.getMonth() === end.getMonth() ? { day: "numeric" } : { month: "short", day: "numeric" });
    return `${startLabel} – ${endLabel}`;
  })();

  const weekEarnings = weekLessons.reduce(
    (total, lesson) => total + Number(lesson.rate || 0),
    0
  );
  const weekUnbilledLessons = weekLessons.filter(
    (lesson) => lesson.billing_status === "unbilled" || !lesson.billing_status
  );

  const weekPendingInvoices = invoices.filter(
    (invoice) => invoice.status === "unbilled"
  );
  function getLessonStatus(lesson: any) {
    if (!lesson.lesson_date || !lesson.start_time) {
      return "upcoming";
    }

    const lessonStart = new Date(
      `${lesson.lesson_date}T${lesson.start_time}`
    );

    const lessonEnd = new Date(lessonStart);

    lessonEnd.setMinutes(
      lessonEnd.getMinutes() + Number(lesson.duration_minutes || 0)
    );

    const now = new Date();

    if (now < lessonStart) {
      return "upcoming";
    }

    if (now >= lessonStart && now <= lessonEnd) {
      return "current";
    }

    return "past";
  }

  const studentMatches =
  studentName.trim().length > 0
    ? coachStudents.filter((link: any) =>
        link.students?.student_name
          ?.toLowerCase()
          .includes(studentName.trim().toLowerCase())
      )
    : [];

    // "Recent Invoices" only cares about invoices still needing attention —
    // paid ones are done and clutter the widget. If everything's paid, the
    // widget says so instead of listing invoices.
    const openInvoices = invoices.filter(
      (invoice) => (invoice.status || "unbilled") !== "paid"
    );
    const allInvoicesPaid = invoices.length > 0 && openInvoices.length === 0;

    // A stable key for the current set of open invoices — used so the random
    // pick below only re-rolls when the actual set changes, not on every
    // unrelated re-render (that's what made the widget look like it kept
    // swapping invoices for no reason).
    const openInvoiceIdsKey = openInvoices
      .map((invoice) => invoice.id)
      .sort()
      .join(",");

    const recentInvoices = useMemo(() => {
      if (openInvoices.length <= 3) return openInvoices;

      const pool = [...openInvoices];
      const picked: any[] = [];
      while (picked.length < 3 && pool.length > 0) {
        const index = Math.floor(Math.random() * pool.length);
        picked.push(pool.splice(index, 1)[0]);
      }
      return picked;
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [openInvoiceIdsKey]);


    function formatStatus(status: string | null) {
      if (!status) return "No status";

      return status.charAt(0).toUpperCase() + status.slice(1);
    }

  function resetLessonForm() {
    setStudentName("");
    setSelectedStudentId(null);
    setLessonDate("");
    setStartTime("");
    setNoSetTime(false);
    setDurationMinutes(String(settings.defaultLessonDuration));
    setLessonType("");
    setHourlyRate("");
    setNotes("");
    setEditingLesson(null);
    setIsRecurring(false);
    setRecurringFrequency("weekly");
    setRecurringDays([]);
    setRecurringEndDate("");
  }

  function closeAddLesson() {
    setShowAddLesson(false);
    resetLessonForm();
  }


  if (dataLoading) {
    return (
      <div className="loading-screen">
        <div className="billio-loader">
          <div className="billio-loader-glow"></div>
          <img className="billio-loader-logo" src="/logo.png" alt="Billio" />
        </div>
      </div>
    );
  }

  const renderStats = () => (
    <>
      <section className="stat-card" data-tour="stats">
        <div className="card-header">
          <h3>Today</h3>
          <button onClick={() => navigate("/lessons")}>View {term.lowerPlural}</button>
        </div>

        <div className="today-stats">
          <div>
            <strong>{todayLessons.length}</strong>
            <p>{term.plural}<br />Today</p>
          </div>

          <span className="divider" />

          <div>
            <strong>{formatMoney(todayEarnings)}</strong>
            <p>Earned</p>
          </div>

          <span className="divider" />

          <div>
            <strong>  {
              upcomingTodayLessons.length
            }</strong>
            <p>Upcoming</p>
          </div>
        </div>
      </section>

      <section className="stat-card" data-testid="week-card">
        <div className="week-card-head">
          <h3>
            {weekTitle ?? weekRangeLabel}
            {weekTitle && <span className="week-card-range">{weekRangeLabel}</span>}
          </h3>
          <div className="week-card-nav">
            <button type="button" aria-label="Previous week" onClick={() => setWeekOffset((w) => w - 1)}>
              <FaChevronLeft />
            </button>
            <button type="button" aria-label="Next week" onClick={() => setWeekOffset((w) => w + 1)}>
              <FaChevronRight />
            </button>
          </div>
        </div>

        {weekLoading ? (
          <div className="week-stats-loading" aria-label="Loading">
            <div className="billio-mini-spinner" />
          </div>
        ) : (
        <div className="week-stats">
          <div>
            <strong className="purple">{formatMoney(weekEarnings)}</strong>
            <p>Earnings</p>
          </div>

          <span className="divider" />

          <div>
            <strong>{weekLessons.length}</strong>
            <p>{term.plural}</p>
          </div>

          <span className="divider" />

          <div>
            <strong className="orange">{weekUnbilledLessons.length}</strong>
            <p>Unbilled</p>
          </div>

          <span className="divider" />

          <div>
            <strong className="red">{weekPendingInvoices.length}</strong>
            <p>Invoices<br />Pending</p>
          </div>
        </div>
        )}
      </section>
    </>
  );

  const renderUpcoming = () => (
    <section className="dashboard-section">
      <h3>Upcoming</h3>

      {todayLessons
        .filter((lesson) => getLessonStatus(lesson) === "upcoming")
        .sort(compareLessonTimes).length === 0 ? (
        <p className="empty-lessons">
          No upcoming {term.lowerPlural} for today.
        </p>
      ) : (
        <div className="lesson-list">
          {todayLessons
            .filter(
              (lesson) => getLessonStatus(lesson) === "upcoming"
            )
            .sort(compareLessonTimes)
            .map((lesson, index, array) => {
              const lessonStart = new Date(
                `${lesson.lesson_date}T${lesson.start_time}`
              );

              const now = new Date();

              const diffMs =
                lessonStart.getTime() - now.getTime();

              const totalMinutes = Math.max(
                0,
                Math.floor(diffMs / 60000)
              );

              const hours = Math.floor(totalMinutes / 60);
              const minutes = totalMinutes % 60;

              let timeUntil = "";

              if (hours > 0) {
                timeUntil = `In ${hours}h ${minutes}m`;
              } else {
                timeUntil = `In ${minutes} min`;
              }
              // "Any time" lesson: no countdown.
              if (!lesson.start_time) timeUntil = "Today";

              return (
                <div
                  key={lesson.id}
                  className={`lesson-row ${
                    index === array.length - 1 ? "last" : ""
                  }`}
                >
                  <div className="lesson-time">
                    <strong>
                      {formatTime(lesson.start_time)}
                    </strong>

                    <span>Today</span>
                  </div>

                  <div className="lesson-info">
                    <strong>
                      {lesson.students?.student_name ||
                        lesson.student_name ||
                        "Student"}
                    </strong>

                    <span>
                      {lesson.duration_minutes} min • {formatMoney(lesson.rate)}
                    </span>
                  </div>

                  <div className="lesson-status purple-bg">
                    {timeUntil}
                  </div>
                  <button
                    type="button"
                    className="dashboard-row-edit-btn"
                    onClick={() => openEditLesson(lesson)}
                  >
                    <FaChevronRight />
                  </button>
                </div>
              );
            })}
        </div>
      )}
    </section>
  );

  const renderInvoices = () => (
    <section className="dashboard-section recent-invoices-section">
      <div className="section-title-row">
        <h3>Recent Invoices</h3>

        <button type="button" onClick={() => navigate("/invoices")}>
          View all
        </button>
      </div>

      {allInvoicesPaid ? (
        <p className="empty-lessons">
          All invoices have been paid.
        </p>
      ) : recentInvoices.length === 0 ? (
        <p className="empty-lessons">
          No invoices yet.
        </p>
      ) : (
        <>
          {recentInvoices.map((invoice) => (
            <div key={invoice.id} className="invoice-card">
              <div className="invoice-avatar">
                {(invoice.students?.student_name || invoice.student_name)
                  ? (invoice.students?.student_name || invoice.student_name).charAt(0).toUpperCase()
                  : "I"}
              </div>

              <div className="invoice-info">
                <strong>{invoice.students?.student_name || invoice.student_name || "Student"}</strong>
                <span className="invoice-info-number">{invoice.invoice_number || "Invoice"}</span>
                <span className="invoice-info-price">{formatMoney(invoice.total)}</span>
              </div>

              <div className="invoice-price">
                {formatMoney(invoice.total)}
              </div>
              <div className={`invoice-status ${invoice.status || "unbilled"}`}>
                {formatStatus(invoice.status)}
              </div>
              <FaChevronRight
                className="row-arrow"
                onClick={() => navigate("/invoices")}
              />
            </div>
          ))}
        </>
      )}
    </section>
  );

  function handleQuickToolsDragStart() {
    setQuickToolsDragging(true);
  }

  function handleQuickToolsDragEnd(event: DragEndEvent) {
    setQuickToolsDragging(false);
    const { over } = event;
    if (!over) return;
    const match = /^quick-tools-slot-(\d)$/.exec(String(over.id));
    if (!match) return;
    setQuickToolsPosition(Number(match[1]));
  }

  return (
    <div className="mb-dashboard">
      <div className="mb-dashboard-wrapper">
        <header className="mb-dashboard-header">
          <div className="mb-dashboard-left">
            <button
              type="button"
              className="dashboard-menu-btn"
              onClick={() => setMenuOpen(true)}
            >
              <FaBars className="dashboard-menu" />
            </button>
            <img className="mb-dashboard-logo" src="/logo.png" alt="Billio" />
          </div>

          <button
            type="button"
            className="dashboard-bell"
            data-tour="bell"
            onClick={() => setNotificationsOpen(true)}
          >
            <FaBell />
            {notifications.filter((n) => !n.is_read).length > 0 && (
              <span>{notifications.filter((n) => !n.is_read).length > 99
                ? "99+"
                : notifications.filter((n) => !n.is_read).length
              }</span>
            )}
          </button>
        </header>
        <div className="mb-dashboard-body">
          <p className="dashboard-welcome">
            Welcome back{fullName ? `, ${fullName.split(" ")[0]}` : ""} 👋
          </p>

          {shouldShow && (
            <InstallBanner
              onOpenGuide={() => setShowInstallGuide(true)}
              onDismiss={remindLater}
            />
          )}

          <button
            className="add-lesson-card"
            data-tour="add-lesson"
            onClick={() => openAddLesson()}
          >
            <div className="add-circle">
              <FaPlus />
            </div>

            <div className="add-text">
              <h2>Add {term.singular}</h2>
              <p>Log a {term.lower} in seconds</p>
            </div>

            <FaChevronRight className="add-arrow" />
          </button>

          {isPro && pinned.length > 0 ? (
            <DndContext
              sensors={dndSensors}
              onDragStart={handleQuickToolsDragStart}
              onDragEnd={handleQuickToolsDragEnd}
            >
              <QuickToolsDropSlot position={0} active={quickToolsDragging} />
              {quickToolsPosition === 0 && <QuickToolsSection pinned={pinned} />}
              {renderStats()}
              <QuickToolsDropSlot position={1} active={quickToolsDragging} />
              {quickToolsPosition === 1 && <QuickToolsSection pinned={pinned} />}
              {renderUpcoming()}
              <QuickToolsDropSlot position={2} active={quickToolsDragging} />
              {quickToolsPosition === 2 && <QuickToolsSection pinned={pinned} />}
              {renderInvoices()}
              <QuickToolsDropSlot position={3} active={quickToolsDragging} />
              {quickToolsPosition === 3 && <QuickToolsSection pinned={pinned} />}
            </DndContext>
          ) : (
            <>
              {renderStats()}
              {renderUpcoming()}
              {renderInvoices()}
            </>
          )}

        </div>
      </div>

      <nav className="bottom-nav">
        <div className="nav-item active" onClick={() => navigate("/dashboard")}>
          <FaHome />
          <span>Dashboard</span>
        </div>

        <div className="nav-item" onClick={() => navigate("/lessons")}>
          <FaCalendarAlt />
          <span>{term.plural}</span>
        </div>

         <div className="nav-item" onClick={() => navigate("/students")}>
          <FaUsers />
          <span>Students</span>
        </div>

        <div className="nav-item" onClick={() => navigate("/invoices")}>
          <FaFileInvoiceDollar />
          <span>Invoices</span>
        </div>

        <div className="nav-item" onClick={() => navigate("/more")}>
          <FaEllipsisH />
          <span>More</span>
        </div>
      </nav>

      {menuOpen && (
        <div className="menu-overlay" onClick={() => setMenuOpen(false)}>
          <div className="side-menu" onClick={(e) => e.stopPropagation()}>
            <div className="side-menu-header">
              <img src="/logo.png" alt="Billio" />
              <button type="button" onClick={() => setMenuOpen(false)}>
                ×
              </button>
            </div>

            <div onClick={()=>{navigate("/profile")}} className="side-menu-user">
              <div className="side-menu-avatar">
                {avatarUrl ? (
                  <img src={avatarUrl} alt="Coach avatar" />
                ) : (
                  fullName ? fullName.charAt(0).toUpperCase() : "B"
                )}
              </div>

              <div>
                <strong>{fullName || "Billio User"}</strong>
                <span>Coach account</span>
              </div>
            </div>

            <nav className="side-menu-links">
              <a
                onClick={() => {
                  navigate("/dashboard");
                  setMenuOpen(false);
                }}
              >
                Dashboard
              </a>

              <a
                onClick={() => {
                  navigate("/lessons");
                  setMenuOpen(false);
                }}
              >
                {term.plural}
              </a>

              <a
                onClick={() => {
                  navigate("/students");
                  setMenuOpen(false);
                }}
              >
                Students
              </a>

              <a
                onClick={() => {
                  navigate("/invoices");
                  setMenuOpen(false);
                }}
              >
                Invoices
              </a>

              <a
                onClick={() => {
                  navigate("/settings");
                  setMenuOpen(false);
                }}
              >
                Settings
              </a>

              <a
                onClick={() => {
                  navigate("/upgrade");
                  setMenuOpen(false);
                }}
              >
                Subscription
              </a>
            </nav>

            <button className="side-menu-logout" onClick={handleLogout}>
              Log out
            </button>
          </div>
        </div>
      )}

      {notificationsOpen && (
        <div className="menu-overlay" onClick={() => setNotificationsOpen(false)}>
          <div className="notification-panel" onClick={(e) => e.stopPropagation()}>
            <div className="notification-header">
              <h3>Notifications</h3>
              <button type="button" onClick={() => setNotificationsOpen(false)}>
                ×
              </button>
            </div>

            {notifications.length === 0 ? (
              <p className="empty-notifications">No notifications yet.</p>
            ) : (
              <div className="notification-list">
                {notifications.map((notification) => (
                  <div
                    key={notification.id}
                    className={`notification-item ${
                      notification.is_read ? "read" : "unread"
                    }`}
                    onClick={() => markNotificationAsRead(notification)}
                  >
                    <strong>{notification.title}</strong>
                    <p>{notification.message}</p>
                    <div className="notification-bottom">
                      <span>
                        {new Date(notification.created_at).toLocaleDateString()}
                      </span>
                      <button
                        type="button"
                        className="notification-delete"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteNotification(notification.id, notification.type);
                        }}
                      >
                        <FaTrash/>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {showOnboarding && (
        <div className="onboarding-overlay">
          <div className="onboarding-card">
            <img
              className="onboarding-logo"
              src="/logo.png"
              alt="Billio logo"
            />

            <img
              className="onboarding-image"
              src="/onboarding_logo.png"
              alt="Coach onboarding"
            />

            <h2>Set up your coach, nanny, or instructor profile</h2>

            <p>
              Add a few details so Billio can help calculate {term.lowerPlural} and billing
              faster.
            </p>

            <form
              onSubmit={handleSaveOnboarding}
              className="onboarding-form"
            >
              <div className="input-block">
                <label htmlFor="visibleName">
                  Visible Name
                </label>

                <input
                  id="visibleName"
                  type="text"
                  value={visibleName}
                  onChange={(e) => setVisibleName(e.target.value)}
                  placeholder="Example: John Cool"
                  required
                />
              </div>

              <div className="input-block">
                <label htmlFor="defaultHourlyRate">
                  Default Hourly Rate
                </label>

                <div className="currency-input">
                  <span>$</span>

                  <input
                    id="defaultHourlyRate"
                    type="number"
                    value={defaultHourlyRate}
                    onChange={(e) => setDefaultHourlyRate(e.target.value)}
                    placeholder="100"
                    required
                  />
                </div>
              </div>

              <div className="input-block">
                <label>Billio Notifications</label>
                <p className="onboarding-field-note">
                  How should Billio contact you?
                </p>

                <div className="onboarding-choice-group">
                  {communicationChoices(preferredCommunication).map((choice) => {
                    const isLocked = !isPro && (choice === "text" || choice === "both");
                    return (
                      <div key={choice} className="lock-wrapper">
                        <button
                          type="button"
                          className={`onboarding-choice ${preferredCommunication === choice ? "active" : ""}${isLocked ? " pro-locked-choice" : ""}`}
                          onClick={async () => {
                            if (isLocked) return;
                            if (choice === "app" && !(await canUseAppNotifications())) return;
                            setPreferredCommunication(choice);
                          }}
                          disabled={isLocked}
                        >
                          {choice === "email" ? "Email" : choice === "text" ? "Text Message" : choice === "both" ? "Email + Text" : "App Notifications"}
                        </button>
                        {isLocked && (
                          <span className="pro-only-bubble">
                            <FaLock style={{ fontSize: 8 }} /> Pro only
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="input-block">
                <label>Invoice Delivery</label>
                <p className="onboarding-field-note">
                  How should invoices be sent to students?
                </p>

                <div className="onboarding-choice-group">
                  {["email", "text", "both"].map((choice) => {
                    const isLocked = !isPro && (choice === "text" || choice === "both");
                    return (
                      <div key={choice} className="lock-wrapper">
                        <button
                          type="button"
                          className={`onboarding-choice ${preferredInvoiceDelivery === choice ? "active" : ""}${isLocked ? " pro-locked-choice" : ""}`}
                          onClick={() => !isLocked && setPreferredInvoiceDelivery(choice)}
                          disabled={isLocked}
                        >
                          {choice === "email" ? "Email" : choice === "text" ? "Text Message" : "Email + Text"}
                        </button>
                        {isLocked && (
                          <span className="pro-only-bubble">
                            <FaLock style={{ fontSize: 8 }} /> Pro only
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="input-block">
                <label>How do parents pay you? (Optional)</label>
                <p className="onboarding-field-note">
                  Add Venmo or Zelle and parents see how to pay right on your invoices. Choose
                  Other if you're paid another way — you can change this later in Settings.
                </p>

                <div className="onboarding-choice-group onboarding-pay-choices">
                  {([
                    ["venmo", "Venmo"],
                    ["zelle", "Zelle"],
                    ["both", "Both"],
                    ["other", "Other"],
                  ] as const).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      className={`onboarding-choice ${onboardingPayMethod === value ? "active" : ""}`}
                      onClick={() => setOnboardingPayMethod(value)}
                      aria-pressed={onboardingPayMethod === value}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {(onboardingPayMethod === "venmo" || onboardingPayMethod === "both") && (
                  <div className="onboarding-pay-field">
                    <label htmlFor="onboardingVenmo">Venmo username</label>
                    <input
                      id="onboardingVenmo"
                      type="text"
                      value={onboardingVenmo}
                      onChange={(e) => setOnboardingVenmo(e.target.value)}
                      placeholder="@your-username"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                    />
                  </div>
                )}

                {(onboardingPayMethod === "zelle" || onboardingPayMethod === "both") && (
                  <>
                    <div className="onboarding-pay-field">
                      <label htmlFor="onboardingZelle">Zelle email or phone</label>
                      <input
                        id="onboardingZelle"
                        type="text"
                        inputMode="email"
                        value={onboardingZelle}
                        onChange={(e) => setOnboardingZelle(e.target.value)}
                        placeholder="you@email.com or (555) 123-4567"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                      />
                    </div>
                    <div className="onboarding-pay-field">
                      <label htmlFor="onboardingZelleName">Name on your Zelle account</label>
                      <input
                        id="onboardingZelleName"
                        type="text"
                        maxLength={60}
                        value={onboardingZelleName}
                        onChange={(e) => setOnboardingZelleName(e.target.value)}
                        placeholder="So parents know they're paying the right person"
                      />
                    </div>
                  </>
                )}

                {onboardingPayMethod !== "other" && (
                  <label className="onboarding-pay-toggle">
                    <input
                      type="checkbox"
                      checked={onboardingPayInMessages}
                      onChange={(e) => setOnboardingPayInMessages(e.target.checked)}
                    />
                    <span>Also include in my invoice emails and texts</span>
                  </label>
                )}
              </div>

              <div className="input-block">
                <label htmlFor="phoneNumber">
                  Phone Number
                </label>

                <input
                  id="phoneNumber"
                  type="tel"
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(formatUSPhoneInput(e.target.value))}
                  placeholder="(719) 123-4567"
                  required
                />
                <label className="sms-consent-checkbox">
                  <input
                    type="checkbox"
                    checked={coachSmsConsent}
                    onChange={(e) => setCoachSmsConsent(e.target.checked)}
                  />

                  <span>
                    I agree to receive transactional SMS messages from Billio about my account,
                    invoice review reminders, billing notifications, and coaching-related app
                    updates. Message frequency varies. Message and data rates may apply. Reply
                    STOP to opt out. Reply HELP for help.{" "}
                    <a href="/terms" target="_blank" rel="noreferrer">
                      Terms
                    </a>{" "}
                    and{" "}
                    <a href="/privacy" target="_blank" rel="noreferrer">
                      Privacy Policy
                    </a>
                    .
                  </span>
                </label>
              </div>

              <div className="input-block">
                <label htmlFor="bio">
                  Bio (Optional)
                </label>

                <textarea
                  id="bio"
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="Tell students a little about yourself..."
                  rows={4}
                />
              </div>

              <button type="submit">
                Finish Setup
              </button>

              <button
                type="button"
                className="onboarding-skip"
                onClick={handleSkipOnboarding}
              >
                Skip for now
              </button>
            </form>
          </div>
        </div>
      )}

      {showAddLesson && (
        <div
          className="add-lesson-overlay"
          onClick={closeAddLesson}
        >
          <div
            className="add-lesson-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="add-lesson-header">
              <h2>Add {term.singular}</h2>
              <button type="button" onClick={closeAddLesson}>
                ×
              </button>
            </div>

            <form onSubmit={handleCreateLesson} autoComplete="off" className="add-lesson-form">
              <div className="input-block student-search-block">
                <label>Student Name</label>
                <input
                  type="text"
                  value={studentName}
                  onChange={(e) => {
                    setStudentName(e.target.value);
                    setSelectedStudentId(null);
                  }}
                  placeholder="Enter student name"
                  required
                  autoComplete="new-password"
                  autoCorrect="off"
                  autoCapitalize="words"
                  spellCheck={false}
                />
                {studentMatches.length > 0 && !selectedStudentId && (
                  <div className="student-suggestions">
                    {studentMatches.map((link: any) => (
                      <button
                        key={link.student_id}
                        type="button"
                        className="student-suggestion"
                        onClick={() => {
                          setStudentName(link.students.student_name);
                          setSelectedStudentId(link.student_id);
                        }}
                      >
                        {link.students.student_name}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="input-block">
                <label>{term.singular} Date</label>
                <input
                  type="date"
                  value={lessonDate}
                  onChange={(e) => setLessonDate(e.target.value)}
                  required
                />
              </div>

              {!isRecurring && (
                <div className="lesson-recurring-toggle-row">
                  <div className="lesson-recurring-toggle-label">
                    <FaRegClock className="lesson-recurring-icon" />
                    <span>No set time</span>
                  </div>
                  <button
                    type="button"
                    className={`lesson-recurring-toggle-btn ${noSetTime ? "active" : ""}`}
                    onClick={() => {
                      // The length is the default until the lesson is timed.
                      if (!noSetTime) setDurationMinutes(String(settings.defaultLessonDuration));
                      setNoSetTime((on) => !on);
                      setIsRecurring(false);
                    }}
                    aria-label="No set time"
                    aria-pressed={noSetTime}
                    data-testid="no-set-time"
                  >
                    <span className="lesson-recurring-toggle-knob" />
                  </button>
                </div>
              )}

              {!noSetTime && (
              <div className="input-block">
                <label>Start Time</label>
                <input
                  type="time"
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
                  required
                />
              </div>
              )}

              {noSetTime ? (
                <p className="lesson-no-time-hint">
                  Shows as "Any time" at the top of the day, at your default length ({settings.defaultLessonDuration} min)
                  until you time the {term.lower} or add the time.
                </p>
              ) : (
              <div className="input-block">
                <label>Duration</label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={durationMinutes}
                  onChange={(e) =>
                    setDurationMinutes(e.target.value.replace(/\D/g, ""))
                  }
                  required
                />
              </div>
              )}

              <div className="input-block">
                <label>{term.singular} Type</label>
                <input
                  type="text"
                  value={lessonType}
                  onChange={(e) => setLessonType(e.target.value)}
                  placeholder="Optional"
                />
              </div>

              <div className="input-block">
                <label>Hourly Rate</label>
                {rateOptions.length > 0 && (
                  <div className="rate-options-row">
                    {visibleRates.map((rate, index) => (
                      <button
                        key={`${rate.name}-${index}`}
                        type="button"
                        className={`rate-option-chip ${
                          Number(hourlyRate) === Number(rate.amount) ? "active" : ""
                        }`}
                        onClick={() => setHourlyRate(String(rate.amount))}
                      >
                        {rate.name} ${Number(rate.amount).toFixed(0)}
                      </button>
                    ))}

                    {hiddenRates.length > 0 && (
                      <button
                        type="button"
                        className="rate-option-chip more-rate-chip"
                        onClick={() => setShowRateSheet(true)}
                      >
                        More +{hiddenRates.length}
                      </button>
                    )}
                  </div>
                )}
                <input
                  type="text"
                  inputMode="decimal"
                  value={hourlyRate ? `$${hourlyRate}` : ""}
                  onChange={(e) =>
                    setHourlyRate(e.target.value.replace(/[^0-9.]/g, ""))
                  }
                  placeholder="$60"
                  required
                />
              </div>

              <div className="input-block">
                <label>Notes</label>
                <textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional"
                />
              </div>

              {!noSetTime && (
              <div className="lesson-recurring-toggle-row">
                <div className="lesson-recurring-toggle-label">
                  <FaRedoAlt className="lesson-recurring-icon" />
                  <span>Make Recurring</span>
                </div>
                <button
                  type="button"
                  className={`lesson-recurring-toggle-btn ${isRecurring ? "active" : ""}`}
                  onClick={handleToggleRecurring}
                >
                  <span className="lesson-recurring-toggle-knob" />
                </button>
              </div>
              )}

              {isRecurring && (
                <>
                  <div className="input-block">
                    <label>Frequency</label>
                    <div className="rl-chip-group">
                      {(["weekly", "biweekly"] as const).map((f) => (
                        <button
                          key={f}
                          type="button"
                          className={`rl-chip${recurringFrequency === f ? " active" : ""}`}
                          onClick={() => setRecurringFrequency(f)}
                        >
                          {f === "weekly" ? "Weekly" : "Every 2 weeks"}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="input-block">
                    <label>Repeat on</label>
                    <div className="rl-days-row">
                      {RECURRING_DAYS.map((day, i) => (
                        <button
                          key={day}
                          type="button"
                          className={`rl-day-btn${recurringDays.includes(day) ? " active" : ""}`}
                          onClick={() => toggleRecurringDay(day)}
                        >
                          {RECURRING_DAY_LABELS[i]}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="input-block">
                    <label>End Date</label>
                    <input
                      type="date"
                      value={recurringEndDate}
                      onChange={(e) => setRecurringEndDate(e.target.value)}
                      min={lessonDate || undefined}
                    />
                  </div>

                  {recurringPreviewCount > 0 && (
                    <div className="rl-preview">
                      <FaRedoAlt style={{ fontSize: 12, marginRight: 8 }} />
                      This will create <strong>&nbsp;{recurringPreviewCount} {term.lowerPlural}</strong>.
                    </div>
                  )}
                </>
              )}

              <button type="submit" className="save-lesson-btn" disabled={isSubmitting}>
                {isSubmitting ? "Saving..." : isRecurring ? `Create Recurring ${term.singular}` : `Save ${term.singular}`}
              </button>
            </form>
          </div>
        </div>
      )}

      {showEditLesson && editingLesson && (
        <div
          className="add-lesson-overlay"
          onClick={closeEditLesson}
        >
          <div
            className="add-lesson-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="add-lesson-header">
              <h2>Edit {term.singular}</h2>
              <button type="button" onClick={closeEditLesson}>
                ×
              </button>
            </div>

            <form onSubmit={handleUpdateLesson} className="add-lesson-form">
              <div className="input-block">
                <label>Student Name</label>
                <input
                  type="text"
                  value={studentName}
                  disabled
                />
              </div>

              <div className="input-block">
                <label>{term.singular} Date</label>
                <input
                  type="date"
                  value={lessonDate}
                  onChange={(e) => setLessonDate(e.target.value)}
                  required
                />
              </div>

              {editingLesson && !editingLesson.is_recurring && !editingLesson.group_lesson_id && (
                <div className="lesson-recurring-toggle-row">
                  <div className="lesson-recurring-toggle-label">
                    <FaRegClock className="lesson-recurring-icon" />
                    <span>No set time</span>
                  </div>
                  <button
                    type="button"
                    className={`lesson-recurring-toggle-btn ${noSetTime ? "active" : ""}`}
                    onClick={() => { setNoSetTime((on) => !on); setIsRecurring(false); }}
                    aria-label="No set time"
                    aria-pressed={noSetTime}
                    data-testid="edit-no-set-time"
                  >
                    <span className="lesson-recurring-toggle-knob" />
                  </button>
                </div>
              )}

              {!noSetTime && (
              <div className="input-block">
                <label>Start Time</label>
                <input
                  type="time"
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
                  required
                />
              </div>
              )}

              <div className="input-block">
                <label>Duration</label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={durationMinutes}
                  onChange={(e) =>
                    setDurationMinutes(e.target.value.replace(/\D/g, ""))
                  }
                  required
                />
              </div>

              <div className="input-block">
                <label>{term.singular} Type</label>
                <input
                  type="text"
                  value={lessonType}
                  onChange={(e) => setLessonType(e.target.value)}
                />
              </div>

              <div className="input-block">
                <label>Hourly Rate</label>
                {rateOptions.length > 0 && (
                  <div className="rate-options-row">
                    {visibleRates.map((rate, index) => (
                      <button
                        key={`${rate.name}-${index}`}
                        type="button"
                        className={`rate-option-chip ${
                          Number(hourlyRate) === Number(rate.amount) ? "active" : ""
                        }`}
                        onClick={() => setHourlyRate(String(rate.amount))}
                      >
                        {rate.name} ${Number(rate.amount).toFixed(0)}
                      </button>
                    ))}

                    {hiddenRates.length > 0 && (
                      <button
                        type="button"
                        className="rate-option-chip more-rate-chip"
                        onClick={() => setShowRateSheet(true)}
                      >
                        More +{hiddenRates.length}
                      </button>
                    )}
                  </div>
                )}
                <input
                  type="text"
                  inputMode="decimal"
                  value={hourlyRate ? `$${hourlyRate}` : ""}
                  onChange={(e) =>
                    setHourlyRate(e.target.value.replace(/[^0-9.]/g, ""))
                  }
                  placeholder="$60"
                  required
                />
              </div>

              <div className="input-block">
                <label>Notes</label>
                <textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>

              <button type="submit" className="save-lesson-btn" disabled={isSaving}>
                {isSaving ? "Saving..." : `Save ${term.singular}`}
              </button>
              <button
                type="button"
                className="delete-lesson-btn"
                disabled={isDeleting}
                onClick={() => handleDeleteLesson(editingLesson.id)}
              >
                {isDeleting ? "Deleting..." : `Delete ${term.singular}`}
              </button>
            </form>
          </div>
        </div>
      )}
      {showInstallGuide && (
        <InstallGuide onClose={() => setShowInstallGuide(false)} />
      )}

      {showRateSheet && (
          <div
            className="rate-sheet-overlay"
            onClick={() => setShowRateSheet(false)}
          >
            <div
              className="rate-sheet"
              onClick={(e) => e.stopPropagation()}
            >
              <h3>Select Rate</h3>

              {rateOptions.map((rate, index) => (
                <button
                  key={`${rate.name}-${index}`}
                  type="button"
                  className="rate-sheet-item"
                  onClick={() => {
                    setHourlyRate(String(rate.amount));
                    setShowRateSheet(false);
                  }}
                >
                  {rate.name} ${Number(rate.amount).toFixed(0)}
                </button>
              ))}
            </div>
          </div>
      )}

      {dashboardTour.open && <PageTour steps={dashboardTourSteps} onDone={dashboardTour.finish} />}

    </div>
  );
}

export default Dashboard;