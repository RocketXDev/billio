import { useEffect, useState, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  FaHome,
  FaCalendarAlt,
  FaUsers,
  FaFileInvoiceDollar,
  FaEllipsisH,
  FaPlus,
  FaPaperPlane,
  FaEdit,
  FaReceipt,
  FaClock,
  FaWallet,
  FaChevronDown,
  FaChevronRight,
  FaCog,
  FaLock,
  FaHistory
} from "react-icons/fa";
import { IoShareOutline } from "react-icons/io5";
import { supabase } from "../../lib/supabaseClient";
import { showError } from "../../lib/notify";
import { isNativeApp, shareText } from "../../lib/native";
import { invoiceStatusFromLessons } from "../../lib/invoiceSync";
import { fetchAllRows } from "../../lib/fetchAllRows";
import { usePlan } from "../../hooks/usePlan";
import { useCoachIdentity } from "../../hooks/useCoachIdentity";
import { useSettings } from "../../hooks/useSettings";
import { generateInvoicePdf } from "../../lib/generateInvoicePdf";
import { offeredPayment } from "../../lib/paymentOptions";
import { useLessonTerm } from "../../hooks/useLessonTerm";
import { timezoneLabel } from "../../lib/timezones";
import { formatRunDate, localNow, MAX_EVERY, nextRunDate, type ScheduleUnit } from "../../lib/invoiceSchedule";
import "./Invoices.css"

function Invoices() {
  const navigate = useNavigate();
  const { isPro } = usePlan();
  const { coachId, userId, fullName, identityLoading } = useCoachIdentity();
  const { settings } = useSettings();
  const term = useLessonTerm();
  const queryClient = useQueryClient();

  const [sendSuccessRecipient, setSendSuccessRecipient] = useState("");
  const [sendSuccessMethod, setSendSuccessMethod] = useState("");
  const [sendError, setSendError] = useState("");
  const [combinePrompt, setCombinePrompt] = useState<{ invoice: any; siblings: any[] } | null>(null);
  const [sendingCombined, setSendingCombined] = useState(false);

  // Invoices Creation States
  const [showAddInvoice, setShowAddInvoice] = useState(false);
  const [students, setStudents] = useState<any[]>([]);
  const [selectedStudentId, setSelectedStudentId] = useState("");
  const [studentQuery, setStudentQuery] = useState("");
  const [studentNameError, setStudentNameError] = useState("");
  const [invoiceLessons, setInvoiceLessons] = useState<any[]>([]);
  const [selectedLessonIds, setSelectedLessonIds] = useState<string[]>([]);
  const [showDateRangePicker, setShowDateRangePicker] = useState(false);
  const [calendarMonth, setCalendarMonth] = useState(new Date());
  const [rangeStart, setRangeStart] = useState("");
  const [rangeEnd, setRangeEnd] = useState("");
  const [isClosingCalendar, setIsClosingCalendar] = useState(false);
  const [billAllMode, setBillAllMode] = useState(false);
  const [invoiceCreateMode, setInvoiceCreateMode] = useState<"single" | "bulk">("single");

  // Bulk invoice generation (all students, one date range)
  const [bulkRangeStart, setBulkRangeStart] = useState("");
  const [bulkRangeEnd, setBulkRangeEnd] = useState("");
  const [isBulkGenerating, setIsBulkGenerating] = useState(false);
  const [bulkGenerateResult, setBulkGenerateResult] = useState<{
    invoiceCount: number;
    studentCount: number;
  } | null>(null);
  const [bulkGenerateError, setBulkGenerateError] = useState("");

  // Invoices Editing
  const [showEditInvoice, setShowEditInvoice] = useState(false);
  const [editingInvoice, setEditingInvoice] = useState<any>(null);
  const [editInvoiceStatus, setEditInvoiceStatus] = useState("");
  const [editIssueDate, setEditIssueDate] = useState("");
  const [editDueDate, setEditDueDate] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editInvoiceLessons, setEditInvoiceLessons] = useState<any[]>([]);
  const [editSelectedLessonIds, setEditSelectedLessonIds] = useState<string[]>([]);
  const [originalInvoiceStatus, setOriginalInvoiceStatus] = useState("unbilled");
  const [sendingInvoiceId, setSendingInvoiceId] = useState<string | null>(null);
  const [sharingInvoiceId, setSharingInvoiceId] = useState<string | null>(null);
  const [shareCopiedId, setShareCopiedId] = useState<string | null>(null);
  const [invoiceDetailView, setInvoiceDetailView] = useState<any>(null);
  const [invoiceDetailViewLessons, setInvoiceDetailViewLessons] = useState<any[]>([]);
  const [invoiceDetailViewLoading, setInvoiceDetailViewLoading] = useState(false);
  const [openMonths, setOpenMonths] = useState<any>({});
  const [openWeeks, setOpenWeeks] = useState<any>({});

  // Invoices settings
  const [showInvoiceSettings, setShowInvoiceSettings] = useState(false);
  const [invoiceGenerationFrequency, setInvoiceGenerationFrequency] = useState("weekly");
  const [invoiceGenerationDay, setInvoiceGenerationDay] = useState("0");
  const [invoiceGenerationDayOfMonth, setInvoiceGenerationDayOfMonth] = useState("1");
  const [invoiceGenerationTime, setInvoiceGenerationTime] = useState("15:00");
  const [invoiceReviewDay, setInvoiceReviewDay] = useState("0");
  const [invoiceReviewTime, setInvoiceReviewTime] = useState("15:05");
  const [invoiceTimezone, setInvoiceTimezone] = useState("America/Denver");
  const [savingInvoiceSettings, setSavingInvoiceSettings] = useState(false);
  // Automatic invoices
  const [autoInvoiceEnabled, setAutoInvoiceEnabled] = useState(false);
  const [autoInvoiceFrequency, setAutoInvoiceFrequency] = useState("weekly");
  const [autoInvoiceDay, setAutoInvoiceDay] = useState("0");
  const [autoInvoiceDayOfMonth, setAutoInvoiceDayOfMonth] = useState("1");
  const [autoInvoiceTime, setAutoInvoiceTime] = useState("09:00");
  // "Custom" = every N weeks or months. Stored as the weekly/monthly frequency
  // plus a count, counted from an anchor date (src/lib/invoiceSchedule.ts).
  const [invoiceGenerationEvery, setInvoiceGenerationEvery] = useState("2");
  const [invoiceGenerationUnit, setInvoiceGenerationUnit] = useState<ScheduleUnit>("week");
  const [autoInvoiceEvery, setAutoInvoiceEvery] = useState("2");
  const [autoInvoiceUnit, setAutoInvoiceUnit] = useState<ScheduleUnit>("week");

  // Invoices Logs
  const [showSentLog, setShowSentLog] = useState(false);
  const [logSearch, setLogSearch] = useState("");
  const [logDeliveryFilter, setLogDeliveryFilter] = useState("all"); // all | email | text
  const [logStatusFilter, setLogStatusFilter] = useState("all");     // all | billed | paid | unbilled
  const [logSort, setLogSort] = useState("newest");                   // newest | oldest
  const [logStartDate, setLogStartDate] = useState("");
  const [logEndDate, setLogEndDate] = useState("");

  // Loading
  const [isSaving, setIsSaving] = useState(false);
  const [statusUpdatingId, setStatusUpdatingId] = useState<string | null>(null);

  // Tutorial
  const [showTutorial, setShowTutorial] = useState(false);
  const [tutorialStep, setTutorialStep] = useState(0);
  const addInvoiceBtnRef = useRef<HTMLButtonElement>(null);
  const settingsBtnRef = useRef<HTMLButtonElement>(null);
  const [spotlightRect, setSpotlightRect] = useState<{ top: number; left: number; width: number; height: number } | null>(null);

  // ── Cached data fetching ──────────────────────────────────────────────────

  const { data: invoicesData, isLoading: invoicesLoading } = useQuery({
    queryKey: ["invoices", coachId],
    // Paged past Supabase's 1,000-row cap (see fetchAllRows).
    queryFn: () =>
      fetchAllRows((from, to) =>
        supabase
          .from("invoices")
          .select(`*, students(student_name, email, phone_number, parent_name, parent_email, parent_phone), invoice_lessons(lessons(lesson_date))`)
          .eq("coach_id", coachId)
          .order("created_at", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to)
      ),
    enabled: !!coachId,
  });

  const { data: invoiceSettingsData } = useQuery({
    queryKey: ["invoice-settings", coachId],
    queryFn: async () => {
      const { data } = await supabase
        .from("coaches")
        .select(`invoice_generation_frequency, invoice_generation_day, invoice_generation_day_of_month,
                 invoice_generation_time, invoice_review_day,
                 invoice_review_time, invoice_timezone, auto_invoice_enabled,
                 auto_invoice_frequency, auto_invoice_day, auto_invoice_day_of_month,
                 auto_invoice_time`)
        .eq("id", coachId)
        .single();
      return data;
    },
    enabled: !!coachId,
  });

  // Separate so the rest of the settings keep working before
  // supabase/sql/invoice_custom_schedule.sql adds these; Custom shows once it has.
  const { data: scheduleCycles } = useQuery({
    queryKey: ["invoice-settings", coachId, "cycles"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("coaches")
        .select("invoice_generation_every, invoice_generation_anchor, auto_invoice_every, auto_invoice_anchor")
        .eq("id", coachId)
        .single();
      if (error) throw error;
      return data;
    },
    enabled: !!coachId,
    retry: false,
  });
  const customScheduleAvailable = !!scheduleCycles;

  const invoices: any[] = invoicesData ?? [];

  useEffect(() => {
    if (!invoiceSettingsData) return;
    setInvoiceGenerationFrequency(invoiceSettingsData.invoice_generation_frequency || "weekly");
    setInvoiceGenerationDay(String(invoiceSettingsData.invoice_generation_day ?? 0));
    setInvoiceGenerationDayOfMonth(String(invoiceSettingsData.invoice_generation_day_of_month ?? 1));
    setInvoiceGenerationTime(invoiceSettingsData.invoice_generation_time || "15:00");
    setInvoiceReviewDay(String(invoiceSettingsData.invoice_review_day ?? 0));
    setInvoiceReviewTime(invoiceSettingsData.invoice_review_time || "15:05");
    setInvoiceTimezone(invoiceSettingsData.invoice_timezone || "America/Denver");
    setAutoInvoiceEnabled(!!invoiceSettingsData.auto_invoice_enabled);
    setAutoInvoiceFrequency(invoiceSettingsData.auto_invoice_frequency || "weekly");
    setAutoInvoiceDay(String(invoiceSettingsData.auto_invoice_day ?? 0));
    setAutoInvoiceDayOfMonth(String(invoiceSettingsData.auto_invoice_day_of_month ?? 1));
    setAutoInvoiceTime((invoiceSettingsData.auto_invoice_time || "09:00").slice(0, 5));
  }, [invoiceSettingsData]);

  useEffect(() => {
    if (!invoiceSettingsData || !scheduleCycles) return;
    const generationEvery = Number(scheduleCycles.invoice_generation_every) || 1;
    if (generationEvery > 1) {
      setInvoiceGenerationFrequency("custom");
      setInvoiceGenerationEvery(String(generationEvery));
      setInvoiceGenerationUnit(invoiceSettingsData.invoice_generation_frequency === "monthly" ? "month" : "week");
    }
    const autoEvery = Number(scheduleCycles.auto_invoice_every) || 1;
    if (autoEvery > 1) {
      setAutoInvoiceFrequency("custom");
      setAutoInvoiceEvery(String(autoEvery));
      setAutoInvoiceUnit(invoiceSettingsData.auto_invoice_frequency === "monthly" ? "month" : "week");
    }
  }, [invoiceSettingsData, scheduleCycles]);

  useEffect(() => {
    if (!coachId && !identityLoading) navigate("/login");
  }, [coachId, identityLoading]);

  // Gate on the data actually being present, not just `isLoading` — react-query
  // reports `isLoading: false` while the query is still `enabled: false` (i.e.
  // before coachId resolves), which would otherwise let the list render empty
  // before invoices actually arrive.
  const loading = identityLoading || !coachId || invoicesLoading || invoicesData === undefined;

  useEffect(() => {
    if (coachId && selectedStudentId && rangeStart && rangeEnd) {
      loadInvoiceLessons();
    }
  }, [coachId, selectedStudentId, rangeStart, rangeEnd]);

  useEffect(() => {
    if (coachId && selectedStudentId && billAllMode) {
      loadAllUnbilledLessons();
    }
  }, [coachId, selectedStudentId, billAllMode]);

  useEffect(() => {
    if (!loading) {
      const seen = localStorage.getItem("billio_invoices_tutorial_seen");
      if (!seen) {
        setTimeout(() => setShowTutorial(true), 500);
      }
    }
  }, [loading]);

  useEffect(() => {
    let target: HTMLButtonElement | null = null;

    if (showTutorial && tutorialStep === 1 && addInvoiceBtnRef.current) {
      target = addInvoiceBtnRef.current;
    }

    if (showTutorial && tutorialStep === 4 && settingsBtnRef.current) {
      target = settingsBtnRef.current;
    }

    if (target) {
      const rect = target.getBoundingClientRect();
      setSpotlightRect({
        top: rect.top - 8,
        left: rect.left - 8,
        width: rect.width + 16,
        height: rect.height + 16,
      });
    } else {
      setSpotlightRect(null);
    }
  }, [showTutorial, tutorialStep]);

  function dismissTutorial() {
    localStorage.setItem("billio_invoices_tutorial_seen", "1");
    setShowTutorial(false);
    setTutorialStep(0);
    setSpotlightRect(null);
  }

  function advanceTutorial() {
    if (tutorialStep < 4) {
      setTutorialStep((prev) => prev + 1);
    } else {
      dismissTutorial();
    }
  }


  function formatMoney(amount: any) {
    return Number(amount || 0).toLocaleString("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  function formatDate(date: string) {
    if (!date) return "Not set";

    return new Date(`${date}T00:00:00`).toLocaleDateString("en-US", {
      month: "long",
      day: "numeric",
      year: "numeric",
    });
  }

  function formatTime(time?: string | null) {
    if (!time) return "";

    const [hoursStr, minutesStr] = time.split(":");
    const hours = Number(hoursStr);
    const minutes = Number(minutesStr);
    if (Number.isNaN(hours) || Number.isNaN(minutes)) return time.slice(0, 5);

    if (settings.timeFormat === "24h") {
      return `${hoursStr.padStart(2, "0")}:${minutesStr.padStart(2, "0")}`;
    }

    const period = hours >= 12 ? "PM" : "AM";
    const displayHours = hours % 12 === 0 ? 12 : hours % 12;
    return `${displayHours}:${minutesStr.padStart(2, "0")} ${period}`;
  }


  // ── This week (Sun–Sat, coach's local time) ──
  // The summary cards show the Sunday–Saturday week containing today; it
  // rolls over to the new week each Sunday.
  // All comparisons are on local "YYYY-MM-DD" strings. Date-only values
  // (lesson_date, issue_date) must never go through `new Date("YYYY-MM-DD")`,
  // which parses as UTC midnight and lands on the previous day in US timezones.
  const toLocalDay = (d: Date) => d.toLocaleDateString("en-CA");
  const today = new Date();
  const lastWeekStart = new Date(today.getFullYear(), today.getMonth(), today.getDate() - today.getDay());
  const lastWeekEnd = new Date(lastWeekStart.getFullYear(), lastWeekStart.getMonth(), lastWeekStart.getDate() + 6);
  const weekStartDay = toLocalDay(lastWeekStart);
  const weekEndDay = toLocalDay(lastWeekEnd);
  const isSummaryWeek = (day: string | null | undefined) => !!day && day >= weekStartDay && day <= weekEndDay;
  const summaryWeekLabel = `${lastWeekStart.toLocaleDateString("en-US", { month: "short", day: "numeric" })} – ${lastWeekEnd.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;

  // Timestamp (paid_at / updated_at) → local calendar day.
  const timestampDay = (value: any) => {
    if (!value) return null;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : toLocalDay(d);
  };

  // The day an invoice's work happened: its earliest lesson, falling back to
  // the billing period / issue date for invoices without linked lessons.
  function invoiceWorkDay(invoice: any): string | null {
    const lessonDates = (invoice.invoice_lessons || [])
      .map((il: any) => il.lessons?.lesson_date)
      .filter(Boolean)
      .sort();
    const raw = lessonDates[0] || invoice.period_start || invoice.issue_date;
    if (raw) return String(raw).slice(0, 10);
    return timestampDay(invoice.created_at);
  }

  // Both cards are keyed on the week the lessons were taught, so
  // Paid + Unpaid = that week's total earnings.
  const paidInvoicesThisWeek = invoices.filter(
    (invoice) => invoice.status === "paid" && isSummaryWeek(invoiceWorkDay(invoice))
  );

  const paidThisWeek = paidInvoicesThisWeek.reduce(
    (total, invoice) => total + Number(invoice.total || 0),
    0
  );

  const draftInvoices = invoices.filter(
    (invoice) => (invoice.status || "unbilled") === "unbilled"
  );

  const pendingInvoices = invoices.filter(
    (invoice) => invoice.status === "billed"
  );

  // Unpaid = unbilled or billed invoices for that week's lessons.
  // (Missing status counts as unbilled, same as the "Unbilled invoices" card.)
  const unpaidInvoicesThisWeek = invoices.filter(
    (invoice) =>
      ((invoice.status || "unbilled") === "unbilled" || invoice.status === "billed") &&
      isSummaryWeek(invoiceWorkDay(invoice))
  );

  const unpaidTotal = unpaidInvoicesThisWeek.reduce(
    (total, invoice) => total + Number(invoice.total || 0),
    0
  );

  async function openAddInvoice() {
    if (!coachId) return;

    const { data, error } = await supabase
      .from("coach_students")
      .select(`
        student_id,
        students (
          id,
          student_name
        )
      `)
      .eq("coach_id", coachId);

    if (error) {
      console.log("Load invoice students error:", error);
      showError("load your students", error);
      return;
    }

    setStudents(data || []);
    setShowAddInvoice(true);
  }

  async function loadInvoiceLessons() {
    if (!coachId || !selectedStudentId || !rangeStart || !rangeEnd) return;

    const { data, error } = await supabase
      .from("lessons")
      .select("*")
      .eq("coach_id", coachId)
      .eq("student_id", selectedStudentId)
      .gte("lesson_date", rangeStart)
      .lte("lesson_date", rangeEnd)
      .order("lesson_date", { ascending: true })
      .order("start_time", { ascending: true });

    if (error) {
      console.log("Load invoice lessons error:", error);
      showError("load lessons for this invoice", error);
      return;
    }

    setInvoiceLessons(data || []);
    setSelectedLessonIds((data || []).map((lesson) => lesson.id));
  }

  // Catch-up path for a student who hasn't been billed in a while and the
  // coach doesn't know/remember the exact date range — grabs every unbilled
  // lesson for them regardless of date instead of requiring a range pick.
  async function loadAllUnbilledLessons() {
    if (!coachId || !selectedStudentId) return;

    const { data, error } = await supabase
      .from("lessons")
      .select("*")
      .eq("coach_id", coachId)
      .eq("student_id", selectedStudentId)
      .eq("billing_status", "unbilled")
      .order("lesson_date", { ascending: true })
      .order("start_time", { ascending: true });

    if (error) {
      console.log("Load all unbilled lessons error:", error);
      showError("load unbilled lessons", error);
      return;
    }

    setInvoiceLessons(data || []);
    setSelectedLessonIds((data || []).map((lesson) => lesson.id));
  }

  function toggleInvoiceLesson(lessonId: string) {
    setSelectedLessonIds((prev) =>
      prev.includes(lessonId)
        ? prev.filter((id) => id !== lessonId)
        : [...prev, lessonId]
    );
  }

  async function handleCreateInvoice(e: any) {
    e.preventDefault();

    if (isSaving) return;

    const isValidStudent = students.some(
      (link: any) => link.student_id === selectedStudentId
    );
    if (!isValidStudent) {
      setStudentNameError("Student name is not in the student list.");
      return;
    }
    setStudentNameError("");

    setIsSaving(true);

    try {

      if (!coachId || !selectedStudentId || selectedLessonIds.length === 0) return;

      const selectedLessons = invoiceLessons.filter((lesson) =>
        selectedLessonIds.includes(lesson.id)
      );

      const total = selectedLessons.reduce(
        (sum, lesson) => sum + Number(lesson.rate || 0),
        0
      );

      const invoiceNumber = generateInvoiceNumber();

      const { data: invoiceData, error: invoiceError } = await supabase
        .from("invoices")
        .insert({
          invoice_number: invoiceNumber,
          coach_id: coachId,
          student_id: selectedStudentId,
          status: "unbilled",
          subtotal: total,
          total,
          issue_date: new Date().toISOString().split("T")[0],
          notes: null,
        })
        .select(`
          *,
          students (
            student_name
          )
        `)
        .single();

      if (invoiceError) {
        console.log("Create invoice error:", invoiceError);
        showError("create the invoice", invoiceError);
        return;
      }

      const invoiceLessonRows = selectedLessonIds.map((lessonId) => ({
        invoice_id: invoiceData.id,
        lesson_id: lessonId,
      }));

      const { error: linkError } = await supabase
        .from("invoice_lessons")
        .insert(invoiceLessonRows);

      if (linkError) {
        console.log("Invoice lesson link error:", linkError);
        showError("attach lessons to the invoice", linkError);
        return;
      }

      // Deliberately not touching lessons.billing_status here — a new
      // invoice always starts at status "unbilled", and lessons only follow
      // an invoice's status when it's explicitly changed later
      // (quickUpdateInvoiceStatus / handleUpdateInvoice). The date range
      // picker intentionally shows already billed/paid lessons too (for
      // mistake-correction), so forcing a status here would overwrite real
      // state that may still be accurate on another invoice.

      // Carry the lesson dates into the cached row (same shape as the list
      // query) so the weekly summary cards place it correctly right away.
      const cachedInvoice = {
        ...invoiceData,
        invoice_lessons: selectedLessons.map((lesson) => ({ lessons: { lesson_date: lesson.lesson_date } })),
      };
      queryClient.setQueryData<any[]>(["invoices", coachId], (prev) => [cachedInvoice, ...(prev ?? [])]);

    } finally {
      setIsSaving(false);
    }


    setSelectedStudentId("");
    setStudentQuery("");
    setStudentNameError("");
    setRangeStart("");
    setRangeEnd("");
    setInvoiceLessons([]);
    setSelectedLessonIds([]);
    setBillAllMode(false);
    setShowAddInvoice(false);
  }

  function formatDateRangeLabel() {
    if (!rangeStart && !rangeEnd) return "Select date range";
    if (rangeStart && !rangeEnd) return `${rangeStart} → End date`;
    return `${rangeStart} → ${rangeEnd}`;
  }

  function getCalendarDays() {
    const year = calendarMonth.getFullYear();
    const month = calendarMonth.getMonth();

    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);

    const days = [];

    for (let i = 0; i < firstDay.getDay(); i++) {
      days.push(null);
    }

    for (let day = 1; day <= lastDay.getDate(); day++) {
      const date = new Date(year, month, day);
      const value = date.toLocaleDateString("en-CA");
      days.push(value);
    }

    return days;
  }

  async function handleDateRangeSelect(dateValue: string) {
    if (!rangeStart || (rangeStart && rangeEnd)) {
      setRangeStart(dateValue);
      setRangeEnd("");
      setInvoiceLessons([]);
      setSelectedLessonIds([]);
      return;
    }

    if (dateValue < rangeStart) {
      setRangeEnd(rangeStart);
      setRangeStart(dateValue);
    } else {
      setRangeEnd(dateValue);
    }

    setIsClosingCalendar(true);

    setTimeout(() => {
      setShowDateRangePicker(false);
      setIsClosingCalendar(false);
    }, 220);
  }

  const studentMatches =
    studentQuery.trim().length > 0 && !selectedStudentId
      ? students.filter((link: any) =>
          link.students?.student_name
            ?.toLowerCase()
            .includes(studentQuery.trim().toLowerCase())
        )
      : [];

  function closeAddInvoice() {
    if (isBulkGenerating) return;
    setShowAddInvoice(false);
    setSelectedStudentId("");
    setStudentQuery("");
    setStudentNameError("");
    setRangeStart("");
    setRangeEnd("");
    setInvoiceLessons([]);
    setSelectedLessonIds([]);
    setShowDateRangePicker(false);
    setBillAllMode(false);
    setInvoiceCreateMode("single");
    setBulkRangeStart("");
    setBulkRangeEnd("");
    setBulkGenerateError("");
  }

  function applyBulkQuickRange(preset: "thisWeek" | "lastWeek" | "thisMonth" | "lastMonth") {
    const toValue = (d: Date) => d.toLocaleDateString("en-CA");
    const now = new Date();
    let start: Date;
    let end: Date;

    if (preset === "thisWeek" || preset === "lastWeek") {
      const day = now.getDay();
      const diffToMonday = day === 0 ? -6 : 1 - day;
      start = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diffToMonday);
      if (preset === "lastWeek") start.setDate(start.getDate() - 7);
      end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
    } else {
      const monthOffset = preset === "lastMonth" ? -1 : 0;
      start = new Date(now.getFullYear(), now.getMonth() + monthOffset, 1);
      end = new Date(now.getFullYear(), now.getMonth() + monthOffset + 1, 0);
    }

    setBulkRangeStart(toValue(start));
    setBulkRangeEnd(toValue(end));
  }

  // Groups every unbilled lesson in the date range by student and creates one
  // invoice per student, mirroring handleCreateInvoice's per-invoice logic
  // but across the whole roster instead of a single selected student.
  async function handleGenerateAllInvoices(e: any) {
    e.preventDefault();

    if (!coachId || !bulkRangeStart || !bulkRangeEnd || isBulkGenerating) return;

    setBulkGenerateError("");
    setIsBulkGenerating(true);

    try {
      const { data: lessons, error } = await supabase
        .from("lessons")
        .select("*")
        .eq("coach_id", coachId)
        .eq("billing_status", "unbilled")
        .gte("lesson_date", bulkRangeStart)
        .lte("lesson_date", bulkRangeEnd)
        .order("lesson_date", { ascending: true })
        .order("start_time", { ascending: true });

      if (error) {
        console.log("Load unbilled lessons for bulk generate error:", error);
        setBulkGenerateError("Something went wrong loading lessons. Please try again.");
        return;
      }

      const lessonsByStudent = new Map<string, any[]>();
      for (const lesson of lessons || []) {
        const existing = lessonsByStudent.get(lesson.student_id) || [];
        existing.push(lesson);
        lessonsByStudent.set(lesson.student_id, existing);
      }

      if (lessonsByStudent.size === 0) {
        setBulkGenerateResult({ invoiceCount: 0, studentCount: 0 });
        setShowAddInvoice(false);
        setInvoiceCreateMode("single");
        setBulkRangeStart("");
        setBulkRangeEnd("");
        return;
      }

      let invoiceCount = 0;

      for (const [studentId, studentLessons] of lessonsByStudent) {
        const total = studentLessons.reduce(
          (sum, lesson) => sum + Number(lesson.rate || 0),
          0
        );

        const { data: invoiceData, error: invoiceError } = await supabase
          .from("invoices")
          .insert({
            invoice_number: generateInvoiceNumber(),
            coach_id: coachId,
            student_id: studentId,
            status: "unbilled",
            subtotal: total,
            total,
            issue_date: new Date().toISOString().split("T")[0],
            notes: null,
          })
          .select("id")
          .single();

        if (invoiceError) {
          console.log("Bulk create invoice error:", invoiceError);
          showError("create some of the invoices", invoiceError);
          continue;
        }

        const invoiceLessonRows = studentLessons.map((lesson) => ({
          invoice_id: invoiceData.id,
          lesson_id: lesson.id,
        }));

        const { error: linkError } = await supabase
          .from("invoice_lessons")
          .insert(invoiceLessonRows);

        if (linkError) {
          console.log("Bulk invoice lesson link error:", linkError);
          showError("create some of the invoices", linkError);
          continue;
        }

        invoiceCount += 1;
      }

      queryClient.invalidateQueries({ queryKey: ["invoices", coachId] });

      setBulkGenerateResult({ invoiceCount, studentCount: lessonsByStudent.size });
      setShowAddInvoice(false);
      setInvoiceCreateMode("single");
      setBulkRangeStart("");
      setBulkRangeEnd("");
    } finally {
      setIsBulkGenerating(false);
    }
  }

  async function openEditInvoice(invoice: any) {
    setEditingInvoice(invoice);

    setOriginalInvoiceStatus(invoice.status || "unbilled");
    setEditInvoiceStatus(invoice.status || "unbilled"); 
    setEditIssueDate(invoice.issue_date || "");
    setEditDueDate(invoice.due_date || "");
    setEditNotes(invoice.notes || "");

    const { data, error } = await supabase
      .from("invoice_lessons")
      .select(`
        lesson_id,
        lessons (
          id,
          lesson_date,
          start_time,
          duration_minutes,
          rate,
          billing_status
        )
      `)
      .eq("invoice_id", invoice.id);

    if (error) {
      console.log("Load invoice lessons error:", error);
      showError("load this invoice's lessons", error);
      setEditInvoiceLessons([]);
      setEditSelectedLessonIds([]);
    } else {
      const lessons = (data?.map((row: any) => row.lessons) || []).sort(
        (a: any, b: any) =>
          a.lesson_date.localeCompare(b.lesson_date) ||
          (a.start_time || "").localeCompare(b.start_time || "")
      );

      setEditInvoiceLessons(lessons);
      setEditSelectedLessonIds(data?.map((row: any) => row.lesson_id) || []);
    }

    setShowEditInvoice(true);
  }

  function closeEditInvoice() {
    setShowEditInvoice(false);
    setEditingInvoice(null);

    setEditInvoiceStatus("unbilled");
    setEditIssueDate("");
    setEditDueDate("");
    setEditNotes("");
    setEditInvoiceLessons([]);
    setEditSelectedLessonIds([]);
  }

  function toggleEditInvoiceLesson(lessonId: string) {
    setEditSelectedLessonIds((prev) =>
      prev.includes(lessonId)
        ? prev.filter((id) => id !== lessonId)
        : [...prev, lessonId]
    );
  }

  async function handleUpdateInvoice(e: any) {
    e.preventDefault();

    if (!editingInvoice || !coachId) return;

    const selectedLessons = editInvoiceLessons.filter((lesson) =>
      editSelectedLessonIds.includes(lesson.id)
    );

    const total = editSelectedLessonIds.reduce((sum, lessonId) => {
      const lesson = editInvoiceLessons.find(
        (lesson) => lesson.id === lessonId
      );

      return sum + Number(lesson?.rate || 0);
    }, 0);

    const originalLessonIds = editInvoiceLessons.map((lesson) => lesson.id);

    const removedLessonIds = originalLessonIds.filter(
      (lessonId) => !editSelectedLessonIds.includes(lessonId)
    );

    const invoiceStatusChanged =
      editInvoiceStatus !== originalInvoiceStatus;

    if (editSelectedLessonIds.length === 0) {
      const { error: deleteInvoiceError } = await supabase
        .from("invoices")
        .delete()
        .eq("id", editingInvoice.id)
        .eq("coach_id", coachId);

      if (deleteInvoiceError) {
        console.log("Delete empty invoice error:", deleteInvoiceError);
        showError("update the invoice", deleteInvoiceError);
        return;
      }

      if (removedLessonIds.length > 0) {
        await supabase
          .from("lessons")
          .update({
            billing_status: "unbilled",
          })
          .in("id", removedLessonIds)
          .eq("coach_id", coachId);
      }

      queryClient.setQueryData<any[]>(["invoices", coachId], (prev) => (prev ?? []).filter((inv) => inv.id !== editingInvoice.id));

      setEditInvoiceLessons(selectedLessons);
      closeEditInvoice();
      return;
    }

    const { error: deleteLinksError } = await supabase
      .from("invoice_lessons")
      .delete()
      .eq("invoice_id", editingInvoice.id);

    if (deleteLinksError) {
      console.log("Delete old invoice lesson links error:", deleteLinksError);
      showError("update the invoice", deleteLinksError);
      return;
    }

    const { error: linkError } = await supabase
      .from("invoice_lessons")
      .insert(
        editSelectedLessonIds.map((lessonId) => ({
          invoice_id: editingInvoice.id,
          lesson_id: lessonId,
        }))
      );

    if (linkError) {
      console.log("Update invoice lessons error:", linkError);
      showError("update the invoice", linkError);
      return;
    }

    if (removedLessonIds.length > 0) {
      await supabase
        .from("lessons")
        .update({
          billing_status: "unbilled",
        })
        .in("id", removedLessonIds)
        .eq("coach_id", coachId);
    }

    if (invoiceStatusChanged && editSelectedLessonIds.length > 0) {
      const { error: selectedLessonsError } = await supabase
        .from("lessons")
        .update({
          billing_status: editInvoiceStatus,
        })
        .in("id", editSelectedLessonIds)
        .eq("coach_id", coachId);

      if (selectedLessonsError) {
        console.log(
          "Update selected lessons billing status error:",
          selectedLessonsError
        );
        return;
      }
    }

    const finalSelectedLessons = invoiceStatusChanged
      ? selectedLessons.map((lesson) => ({
          ...lesson,
          billing_status: editInvoiceStatus,
        }))
      : selectedLessons;

    const finalInvoiceStatus =
      invoiceStatusFromLessons(finalSelectedLessons);

    const { data: updatedInvoice, error: invoiceError } = await supabase
      .from("invoices")
      .update({
        status: finalInvoiceStatus,
        // Stamp the payment day only on the transition into "paid"; keep the
        // original stamp on re-saves, clear it if moved back out of paid.
        paid_at:
          finalInvoiceStatus === "paid"
            ? editingInvoice.status === "paid"
              ? editingInvoice.paid_at ?? new Date().toISOString()
              : new Date().toISOString()
            : null,
        issue_date: editIssueDate || null,
        due_date: editDueDate || null,
        notes: editNotes || null,
        subtotal: total,
        total,
      })
      .eq("id", editingInvoice.id)
      .eq("coach_id", coachId)
      .select(`
        *,
        students (
          student_name,
          email,
          phone_number,
          parent_name,
          parent_phone
        )
      `)
      .single();

    if (invoiceError) {
      console.log("Update invoice error:", invoiceError);
      showError("update the invoice", invoiceError);
      return;
    }

    queryClient.setQueryData<any[]>(["invoices", coachId], (prev) => (prev ?? []).map((inv) => inv.id === editingInvoice.id ? { ...inv, ...updatedInvoice } : inv));

    closeEditInvoice();
  }

  async function handleDeleteInvoice(invoiceId: string) {


    const { error } = await supabase
      .from("invoices")
      .delete()
      .eq("id", invoiceId)
      .eq("coach_id", coachId);

    if (error) {
      console.log("Delete invoice error:", error);
      showError("delete the invoice", error);
      return;
    }

    queryClient.setQueryData<any[]>(["invoices", coachId], (prev) => (prev ?? []).filter((inv) => inv.id !== invoiceId));

    closeEditInvoice();
  }

  function generateInvoiceNumber() {
    const year = new Date().getFullYear();

    const randomCode = Math.random()
      .toString(36)
      .substring(2, 6)
      .toUpperCase();

    return `INV-${year}-${randomCode}`;
  }

  async function quickUpdateInvoiceStatus(invoice: any) {
    if (statusUpdatingId === invoice.id) return;
    const cycle: Record<string, string> = { unbilled: "billed", billed: "paid", paid: "unbilled" };
    const next = cycle[invoice.status || "unbilled"] || "unbilled";
    setStatusUpdatingId(invoice.id);

    // A combined invoice shares invoice_group_id with its siblings — cycling
    // the pill on any one of them moves the whole group together, forward or
    // backward, so the group's status can't drift out of sync.
    let groupIds = [invoice.id];
    if (invoice.invoice_group_id) {
      const { data: siblings } = await supabase
        .from("invoices")
        .select("id")
        .eq("invoice_group_id", invoice.invoice_group_id);
      if (siblings && siblings.length > 0) groupIds = siblings.map((s: any) => s.id);
    }

    const { data, error } = await supabase
      .from("invoices")
      .update({ status: next, paid_at: next === "paid" ? new Date().toISOString() : null })
      .in("id", groupIds)
      .eq("coach_id", coachId)
      .select("*, students(student_name, email, phone_number, parent_name, parent_phone)");
    if (!error && data) {
      queryClient.setQueryData<any[]>(["invoices", coachId], (prev) => (prev ?? []).map((inv) => {
        const updated = data.find((d: any) => d.id === inv.id);
        return updated ? { ...inv, ...updated } : inv;
      }));
      const { data: lessonLinks } = await supabase
        .from("invoice_lessons").select("lesson_id").in("invoice_id", groupIds);
      const lessonIds = (lessonLinks || []).map((l: any) => l.lesson_id);
      if (lessonIds.length > 0) {
        await supabase.from("lessons").update({ billing_status: next }).in("id", lessonIds);
      }
      queryClient.invalidateQueries({ queryKey: ["invoices", coachId] });
      queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
    }
    setStatusUpdatingId(null);
  }

  async function openInvoiceDetailView(invoice: any) {
    setInvoiceDetailView(invoice);
    setInvoiceDetailViewLoading(true);
    setInvoiceDetailViewLessons([]);

    const { data, error } = await supabase
      .from("invoice_lessons")
      .select("lessons(*)")
      .eq("invoice_id", invoice.id);

    if (!error && data) {
      const lessons = data
        .map((row: any) => row.lessons)
        .filter(Boolean)
        .sort((a: any, b: any) =>
          a.lesson_date.localeCompare(b.lesson_date) ||
          (a.start_time || "").localeCompare(b.start_time || "")
        );
      setInvoiceDetailViewLessons(lessons);
    }

    setInvoiceDetailViewLoading(false);
  }

  // True min-to-max span of the invoice's actual attached lesson dates —
  // recomputed live every time it's called, so correcting a lesson's date
  // (on the Lessons page) automatically fixes this the next time the invoice
  // is opened. Deliberately not a fixed calendar-week bucket (the previous
  // approach): bucketing off only the earliest lesson date meant a lesson
  // dated outside that week (e.g. corrected from the 7th to the 8th) could
  // still display as if it fell within the old range.
  function getInvoiceDateRangeLabel(lessons: any[]) {
    const dates = lessons.map((l: any) => l.lesson_date).filter(Boolean).sort();
    if (dates.length === 0) return "";

    const fmt = (dateStr: string) =>
      new Date(`${dateStr}T00:00:00`).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
      });

    const first = dates[0];
    const last = dates[dates.length - 1];

    return first === last ? fmt(first) : `${fmt(first)} – ${fmt(last)}`;
  }

  const sentInvoices = invoices.filter((inv) => inv.sent_at);

  const filteredSentInvoices = sentInvoices
    .filter((inv) => {
      if (logSearch.trim()) {
        const q = logSearch.trim().toLowerCase();
        const name = (inv.students?.student_name || inv.student_name || "").toLowerCase();
        const number = (inv.invoice_number || "").toLowerCase();
        if (!name.includes(q) && !number.includes(q)) return false;
      }
      if (logDeliveryFilter !== "all") {
        const method = inv.delivery_method || "email";
        if (logDeliveryFilter === "email" && !(method === "email" || method === "both")) return false;
        if (logDeliveryFilter === "text" && !(method === "text" || method === "both")) return false;
      }
      if (logStatusFilter !== "all" && (inv.status || "unbilled") !== logStatusFilter) return false;

      const sentDay = (inv.sent_at || "").slice(0, 10);
      if (logStartDate && sentDay < logStartDate) return false;
      if (logEndDate && sentDay > logEndDate) return false;
      return true;
    })
    .sort((a, b) => {
      const da = a.sent_at || "";
      const db = b.sent_at || "";
      return logSort === "newest" ? db.localeCompare(da) : da.localeCompare(db);
    });

  function formatSentDate(iso: string) {
    if (!iso) return "";
    const d = new Date(iso);
    return (
      d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) +
      " · " +
      d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
    );
  }

  function deliveryLabel(method: string) {
    if (method === "text") return "Text";
    if (method === "both") return "Email + Text";
    return "Email";
  }

  const currentInvoices = invoices.filter(
    (invoice) => (invoice.status || "unbilled") === "unbilled"
  );

  const billedInvoices = invoices.filter(
    (invoice) => invoice.status === "billed"
  );

  const pastInvoices = invoices.filter(
    (invoice) => invoice.status === "paid"
  );

  async function maybeGenerateInvoicePdf(invoice: any): Promise<string | null> {
    if (!isPro || !coachId || !invoice.student_id) return null;

    const { data: link } = await supabase
      .from("coach_students")
      .select("invoice_delivery_method, auto_generate_pdf")
      .eq("coach_id", coachId)
      .eq("student_id", invoice.student_id)
      .maybeSingle();

    if (!link?.auto_generate_pdf) return null;
    // "auto" and "both" can both still resolve to an email being sent server-side -
    // only a pure "text" preference can never involve an email to attach this to.
    if (link.invoice_delivery_method === "text") return null;

    const { data: lessonRows, error: lessonsError } = await supabase
      .from("invoice_lessons")
      .select("lessons(lesson_date, start_time, duration_minutes, hourly_rate, rate)")
      .eq("invoice_id", invoice.id);

    if (lessonsError) {
      console.log("Load invoice lessons for PDF error:", lessonsError);
      return null;
    }

    const lessons = (lessonRows || [])
      .map((row: any) => row.lessons)
      .filter(Boolean)
      .sort((a: any, b: any) =>
        a.lesson_date.localeCompare(b.lesson_date) || (a.start_time || "").localeCompare(b.start_time || "")
      );

    const { data: brand } = await supabase
      .from("invoice_brand_settings")
      .select("business_name, accent_color, logo_url, footer_note")
      .eq("user_id", userId)
      .maybeSingle();

    const studentName = invoice.students?.student_name || invoice.student_name || "Student";

    // Optional Venmo/Zelle for the "How to pay" box. Errors are ignored on
    // purpose: before supabase/sql/payment_details.sql runs, the columns
    // don't exist and the PDF is simply generated without the box.
    const { data: payment } = await supabase
      .from("coaches")
      .select("venmo_handle, paypal_handle, zelle_contact, zelle_name, offer_venmo, offer_paypal, offer_zelle")
      .eq("id", coachId)
      .maybeSingle();

    const pdfBlob = await generateInvoicePdf({
      businessName: brand?.business_name || fullName || "Invoice",
      accentColor: brand?.accent_color || "#3b33d9",
      logoUrl: brand?.logo_url || undefined,
      footerNote: brand?.footer_note || undefined,
      studentName,
      invoiceNumber: invoice.invoice_number,
      issueDate: invoice.issue_date,
      dueDate: invoice.due_date,
      lessons,
      total: invoice.total,
      payment: offeredPayment(payment),
    });

    const filePath = `${coachId}/${invoice.id}.pdf`;
    const { error: uploadError } = await supabase.storage
      .from("invoice-pdfs")
      .upload(filePath, pdfBlob, { contentType: "application/pdf", upsert: true });

    if (uploadError) {
      console.log("Invoice PDF upload error:", uploadError);
      return null;
    }

    const { error: invoiceUpdateError } = await supabase
      .from("invoices")
      .update({ pdf_path: filePath, pdf_generated_at: new Date().toISOString() })
      .eq("id", invoice.id);

    if (invoiceUpdateError) {
      console.log("Invoice pdf_path save error:", invoiceUpdateError);
      return null;
    }

    queryClient.invalidateQueries({ queryKey: ["invoices", coachId] });
    queryClient.invalidateQueries({ queryKey: ["auto-generated-pdf-invoices", coachId] });

    return filePath;
  }

  // The Supabase auth client runs a background timer that periodically tries
  // to (non-blockingly) grab a browser-level lock to check whether the
  // session needs refreshing — if another tab/instance holds it at that
  // exact moment it's supposed to just back off quietly, but this can still
  // transiently interfere with whatever's attaching the auth token to a
  // request fired at the same instant, causing an otherwise-fine call to
  // fail once. A single automatic retry after a short delay absorbs that
  // instead of surfacing it to the coach as a failed send.
  async function invokeFunctionWithRetry(name: string, body: any) {
    let result = await supabase.functions.invoke(name, { body });
    if (result.error && !result.data?.error) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      result = await supabase.functions.invoke(name, { body });
    }
    return result;
  }

  // supabase-js's functions.invoke() does NOT parse a non-2xx response body
  // into `data` — it comes back as `error` (a FunctionsHttpError) whose
  // `.message` is just the generic "Edge Function returned a non-2xx status
  // code", with the real `{ error: "..." }` JSON we sent sitting unread on
  // `error.context` (the raw Response). Without this, every edge-function
  // failure below was showing that generic SDK message instead of the
  // specific reason, no matter how it's meant to be presented afterward.
  async function extractFunctionErrorMessage(data: any, error: any, fallback: string): Promise<string> {
    if (data?.error) return data.error;
    if (error?.context && typeof error.context.json === "function") {
      try {
        const body = await error.context.json();
        if (body?.error) return body.error;
      } catch {
        // response body wasn't JSON — fall through
      }
    }
    return error?.message || fallback;
  }

  async function sendInvoice(invoice: any) {
    const invoiceId = invoice.id;
    if (sendingInvoiceId) return;

    setSendingInvoiceId(invoiceId);
    setSendError("");
    setSendSuccessRecipient("");

    let pdfPath: string | null = null;
    try {
      pdfPath = await maybeGenerateInvoicePdf(invoice);
    } catch (err) {
      console.log("Auto-generate PDF error:", err);
      // Never block sending the invoice on a PDF generation failure.
    }

    const { data, error } = await invokeFunctionWithRetry("send-single-invoice", { invoiceId, pdfPath });

    setSendingInvoiceId(null);

    if (error || data?.error) {
      const rawError = await extractFunctionErrorMessage(data, error, "Invoice could not be sent.");

      let customMessage = "Invoice could not be sent. Please try again.";

      if (rawError.toLowerCase().includes("student email")) {
        customMessage =
          "Student email is missing. Please open this student and add their email before sending the invoice.";
      } else if (rawError.toLowerCase().includes("parent email")) {
        customMessage =
          "Parent email is missing. Please open this student and add the parent email before sending the invoice.";
      } else if (rawError.toLowerCase().includes("no email")) {
        customMessage =
          "No email was found for this student. Please add either a student email or parent email before sending.";
      } else if (rawError.toLowerCase().includes("text delivery")) {
        customMessage =
          "Text invoice delivery is not available yet. Please use email delivery for now.";
      }

      setSendError(customMessage);
      return;
    }

    queryClient.setQueryData<any[]>(["invoices", coachId], (prev) => (prev ?? []).map((inv) =>
      inv.id === invoiceId
        ? { ...inv, status: "billed", sent_at: new Date().toISOString(), delivery_method: data.deliveryMethod || "email", recipient_email: data.recipientEmail }
        : inv
    ));

    queryClient.invalidateQueries({ queryKey: ["invoices", coachId] });
    queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });

    setSendSuccessRecipient(
      data.recipientPhone || data.recipientEmail || "recipient"
    );

    setSendSuccessMethod(data.deliveryMethod || "email");
  }

  function last10Digits(phone: string) {
    return String(phone || "").replace(/\D/g, "").slice(-10);
  }

  // Other students under this coach who share this invoice's parent phone
  // (the only requirement — matches "parent phone number is equal and not
  // null or empty") and currently have their own pending invoice. A sibling
  // is excluded only on a genuine email *conflict* — both this invoice's and
  // that sibling's parent_email are non-empty and different — not merely
  // because an email is missing, since most students won't have one on file.
  function findBillableSiblings(invoice: any): any[] {
    const parentDigits = last10Digits(invoice.students?.parent_phone);
    if (!parentDigits) return [];
    const anchorEmail = (invoice.students?.parent_email || "").trim().toLowerCase();

    return (invoicesData || []).filter((inv: any) => {
      if (inv.id === invoice.id) return false;
      if ((inv.status || "unbilled") !== "unbilled") return false;
      if (inv.student_id === invoice.student_id) return false;
      if (last10Digits(inv.students?.parent_phone) !== parentDigits) return false;
      const siblingEmail = (inv.students?.parent_email || "").trim().toLowerCase();
      if (anchorEmail && siblingEmail && anchorEmail !== siblingEmail) return false;
      return true;
    });
  }

  async function sendCombinedInvoice(invoiceIds: string[]) {
    if (sendingCombined || sendingInvoiceId) return;

    setSendingCombined(true);
    setSendError("");
    setSendSuccessRecipient("");

    const { data, error } = await invokeFunctionWithRetry("send-combined-invoice", { invoiceIds });

    setSendingCombined(false);
    setCombinePrompt(null);

    if (error || data?.error) {
      const rawError = await extractFunctionErrorMessage(data, error, "Combined invoice could not be sent.");
      console.log("Combined invoice send error:", rawError);

      let customMessage = "Combined invoice could not be sent. Please try again.";
      const lower = rawError.toLowerCase();

      if (lower.includes("could not be found")) {
        customMessage = "One of these invoices couldn't be found. Please refresh the page and try again.";
      } else if (lower.includes("already been sent")) {
        customMessage = "One of these invoices has already been sent. Please refresh the page and try again.";
      } else if (lower.includes("deleted")) {
        customMessage = "One of these students has been deleted, so their invoice can't be combined. Please send the others separately.";
      } else if (lower.includes("phone number")) {
        customMessage = "These students' parent phone numbers don't actually match. Please check their contact info.";
      } else if (lower.includes("parent email")) {
        customMessage = "These students have different parent emails on file. Please make them match, or send invoices separately.";
      } else if (lower.includes("sms consent")) {
        customMessage = "SMS consent isn't enabled for one of these students. Please update their profile, or send invoices separately.";
      } else if (lower.includes("same coach")) {
        customMessage = "Something went wrong combining these invoices. Please refresh the page and try again.";
      }

      setSendError(customMessage);
      return;
    }

    queryClient.invalidateQueries({ queryKey: ["invoices", coachId] });
    queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });

    setSendSuccessRecipient(data.recipientPhone || data.recipientEmail || "recipient");
    setSendSuccessMethod(data.deliveryMethod || "email");
  }

  // Prefers the stored per-lesson `rate`, same as the invoice-generation
  // logic, falling back to hourly_rate × (duration_minutes / 60).
  function lessonAmount(lesson: any): number {
    if (lesson.rate != null) return Number(lesson.rate) || 0;
    const hourly = Number(lesson.hourly_rate) || 0;
    const minutes = Number(lesson.duration_minutes) || 0;
    return Math.round(hourly * (minutes / 60) * 100) / 100;
  }

  function buildInvoiceShareText(invoice: any, lessons: any[]) {
    const studentName =
      invoice.students?.student_name || invoice.student_name || "Student";

    const lines: string[] = [];
    lines.push(`Invoice ${invoice.invoice_number || ""}`.trim());
    lines.push(`For: ${studentName}`);
    lines.push("");

    const sortedLessons = [...lessons].sort((a, b) =>
      (a.lesson_date || "").localeCompare(b.lesson_date || "")
    );

    for (const lesson of sortedLessons) {
      lines.push(`${formatDate(lesson.lesson_date)} — ${formatMoney(lessonAmount(lesson))}`);
    }

    if (sortedLessons.length > 0) lines.push("");

    lines.push(`Total: ${formatMoney(invoice.total)}`);

    return lines.join("\n");
  }

  async function shareInvoice(invoice: any) {
    if (sharingInvoiceId) return;

    setSharingInvoiceId(invoice.id);
    setShareCopiedId(null);

    try {
      const { data, error } = await supabase
        .from("invoice_lessons")
        .select("lessons(lesson_date, rate, hourly_rate, duration_minutes)")
        .eq("invoice_id", invoice.id);

      const lessons =
        !error && data ? data.map((row: any) => row.lessons).filter(Boolean) : [];

      const text = buildInvoiceShareText(invoice, lessons);

      if (isNativeApp) {
        await shareText({ text }).catch((shareErr) => showError("share this invoice", shareErr));
        return;
      }

      if (navigator.share) {
        try {
          await navigator.share({ text });
        } catch (shareErr: any) {
          // AbortError just means the user closed the share sheet — not a failure.
          if (shareErr?.name !== "AbortError") {
            console.log("Share failed, falling back to clipboard:", shareErr);
            await navigator.clipboard.writeText(text);
            setShareCopiedId(invoice.id);
            setTimeout(() => {
              setShareCopiedId((prev) => (prev === invoice.id ? null : prev));
            }, 2000);
          }
        }
      } else {
        await navigator.clipboard.writeText(text);
        setShareCopiedId(invoice.id);
        setTimeout(() => {
          setShareCopiedId((prev) => (prev === invoice.id ? null : prev));
        }, 2000);
      }
    } finally {
      setSharingInvoiceId(null);
    }
  }

  function getMonthWeekBucket(dateStr: string) {
    const date = new Date(`${dateStr}T00:00:00`);
    const day = date.getDate();
    const year = date.getFullYear();
    const month = date.getMonth();

    let bucketStart: number;
    if (day <= 7) bucketStart = 1;
    else if (day <= 14) bucketStart = 8;
    else if (day <= 21) bucketStart = 15;
    else bucketStart = 22;

    const lastDayOfMonth = new Date(year, month + 1, 0).getDate();
    const bucketEnd = bucketStart === 22 ? lastDayOfMonth : bucketStart + 6;

    const start = new Date(year, month, bucketStart);
    const end = new Date(year, month, bucketEnd);

    return {
      monthLabel: start.toLocaleDateString("en-US", { month: "long", year: "numeric" }),
      weekKey: `${year}-${String(month + 1).padStart(2, "0")}-${String(bucketStart).padStart(2, "0")}`,
      weekLabel: `${start.toLocaleDateString("en-US", { month: "short", day: "numeric" })} – ${end.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`,
    };
  }

  const groupedPastInvoices = pastInvoices.reduce((groups: any, invoice: any) => {
    const lessonDates = (invoice.invoice_lessons || [])
      .map((il: any) => il.lessons?.lesson_date)
      .filter(Boolean)
      .sort();

    const firstDate = lessonDates[0];
    const anchorRaw = firstDate || invoice.period_start || invoice.issue_date || invoice.created_at;
    const anchorDate = (anchorRaw || "").slice(0, 10);

    const { monthLabel, weekKey, weekLabel } = getMonthWeekBucket(anchorDate);

    if (!groups[monthLabel]) groups[monthLabel] = {};
    if (!groups[monthLabel][weekKey]) {
      groups[monthLabel][weekKey] = { label: weekLabel, invoices: [] };
    }
    groups[monthLabel][weekKey].invoices.push(invoice);

    return groups;
  }, {});

  // What a schedule is stored as, and the anchor it counts from: kept while
  // the schedule is unchanged, so saving other settings doesn't restart it.
  function storedSchedule(
    choice: string, every: string, unit: ScheduleUnit, day: string, dayOfMonth: string,
    saved: { frequency?: string; every?: number; day?: number; dayOfMonth?: number; anchor?: string | null },
  ) {
    const frequency = choice === "custom" ? (unit === "month" ? "monthly" : "weekly") : choice;
    const count = choice === "custom" ? Number(every) : 1;
    const unchanged = saved.frequency === frequency && (saved.every || 1) === count
      && saved.day === Number(day) && saved.dayOfMonth === Number(dayOfMonth);
    const anchor = count > 1 ? (unchanged && saved.anchor ? saved.anchor : localNow(invoiceTimezone).date) : null;
    return { frequency, every: count, anchor };
  }

  const generationSchedule = () => storedSchedule(
    invoiceGenerationFrequency, invoiceGenerationEvery, invoiceGenerationUnit,
    invoiceGenerationDay, invoiceGenerationDayOfMonth,
    {
      frequency: invoiceSettingsData?.invoice_generation_frequency,
      every: scheduleCycles?.invoice_generation_every,
      day: invoiceSettingsData?.invoice_generation_day,
      dayOfMonth: invoiceSettingsData?.invoice_generation_day_of_month,
      anchor: scheduleCycles?.invoice_generation_anchor,
    },
  );

  const autoSchedule = () => storedSchedule(
    autoInvoiceFrequency, autoInvoiceEvery, autoInvoiceUnit, autoInvoiceDay, autoInvoiceDayOfMonth,
    {
      frequency: invoiceSettingsData?.auto_invoice_frequency,
      every: scheduleCycles?.auto_invoice_every,
      day: invoiceSettingsData?.auto_invoice_day,
      dayOfMonth: invoiceSettingsData?.auto_invoice_day_of_month,
      anchor: scheduleCycles?.auto_invoice_anchor,
    },
  );

  function nextRunLabel(stored: { every: number; anchor: string | null }, unit: ScheduleUnit, day: string, dayOfMonth: string, time: string) {
    const now = localNow(invoiceTimezone);
    const next = nextRunDate(
      { unit, every: stored.every, day: Number(day), dayOfMonth: Number(dayOfMonth), anchor: stored.anchor, time },
      now.date,
      now.time,
    );
    return next ? `Next: ${formatRunDate(next)}` : "";
  }

  function everyPicker(every: string, setEvery: (v: string) => void, unit: ScheduleUnit, setUnit: (v: ScheduleUnit) => void) {
    return (
      <div className="input-block">
        <label>Repeat every</label>
        <div className="invoice-settings-every">
          <select aria-label="Number of weeks or months" value={every} onChange={(e) => setEvery(e.target.value)}>
            {Array.from({ length: MAX_EVERY - 1 }, (_, i) => i + 2).map((n) => (
              <option key={n} value={String(n)}>{n}</option>
            ))}
          </select>
          <select aria-label="Weeks or months" value={unit} onChange={(e) => setUnit(e.target.value as ScheduleUnit)}>
            <option value="week">weeks</option>
            <option value="month">months</option>
          </select>
        </div>
      </div>
    );
  }

  async function handleSaveInvoiceSettings(e: any) {
    e.preventDefault();

    if (!coachId || savingInvoiceSettings) return;

    setSavingInvoiceSettings(true);

    const generation = generationSchedule();
    const auto = autoSchedule();

    const { error } = await supabase
      .from("coaches")
      .update({
        invoice_generation_frequency: generation.frequency,
        invoice_generation_day: Number(invoiceGenerationDay),
        invoice_generation_day_of_month: Number(invoiceGenerationDayOfMonth),
        invoice_generation_time: invoiceGenerationTime,
        invoice_review_day: Number(invoiceReviewDay),
        invoice_review_time: invoiceReviewTime,
        auto_invoice_enabled: autoInvoiceEnabled,
        auto_invoice_frequency: auto.frequency,
        auto_invoice_day: Number(autoInvoiceDay),
        auto_invoice_day_of_month: Number(autoInvoiceDayOfMonth),
        auto_invoice_time: autoInvoiceTime,
        ...(customScheduleAvailable && {
          invoice_generation_every: generation.every,
          invoice_generation_anchor: generation.anchor,
          auto_invoice_every: auto.every,
          auto_invoice_anchor: auto.anchor,
        }),
      })
      .eq("id", coachId);

    setSavingInvoiceSettings(false);

    if (error) {
      console.log("Save invoice settings error:", error);
      showError("save your invoice settings", error);
      return;
    }

    queryClient.invalidateQueries({ queryKey: ["invoice-settings", coachId] });
    setShowInvoiceSettings(false);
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
    <div className="invoices-page">
        <div className="invoices-wrapper">
        <div className="invoices-body">
            <div className="invoices-header">
                <div className="invoices-header-add">
                    <h1>Invoices</h1>

                     <div className="invoices-header-actions">

                     <button
                        type="button"
                        className="invoices-log-btn"
                        aria-disabled={showTutorial}
                        title="Sent invoice log"
                        onClick={(e) => {
                          if (showTutorial) { e.preventDefault(); return; }
                          setShowSentLog(true);
                        }}
                      >
                        <FaHistory />
                      </button>

                      <button
                        ref={settingsBtnRef}
                        type="button"
                        className={`invoices-settings-btn${showTutorial && tutorialStep === 4 ? " tutorial-highlighted" : ""}`}
                        aria-disabled={showTutorial}
                        onClick={(e) => {
                          if (showTutorial) {
                            e.preventDefault();
                            return;
                          }
                          setShowInvoiceSettings(true);
                        }}
                      >
                        <FaCog />
                      </button>

                      <button
                      ref={addInvoiceBtnRef}
                      type="button"
                      className={`invoices-add-btn${showTutorial && tutorialStep === 1 ? " tutorial-highlighted" : ""}`}
                      aria-disabled={showTutorial}
                      onClick={(e) => {
                        if (showTutorial) {
                          e.preventDefault();
                          return;
                        }
                        openAddInvoice();
                      }}
                      >
                        <FaPlus />
                      </button>
                    </div>
                </div>
            </div>
            <div className="invoice-stat-grid">
              <div className="invoice-stat-card purple-stat">
                <div className="invoice-stat-icon"><FaWallet /></div>
                <span>Unpaid this week</span>
                <strong>{formatMoney(unpaidTotal)}</strong>
                <p>{unpaidInvoicesThisWeek.length} invoices · {summaryWeekLabel}</p>
              </div>

              <div className="invoice-stat-card green-stat">
                <div className="invoice-stat-icon"><FaFileInvoiceDollar /></div>
                <span>Paid this week</span>
                <strong>{formatMoney(paidThisWeek)}</strong>
                <p>{paidInvoicesThisWeek.length} invoices · {summaryWeekLabel}</p>
              </div>

              <div className="invoice-stat-card orange-stat">
                <div className="invoice-stat-icon"><FaReceipt /></div>
                <span>Unbilled invoices</span>
                <strong>{draftInvoices.length}</strong>
                <p>{formatMoney(draftInvoices.reduce((t, i) => t + Number(i.total || 0), 0))}</p>
              </div>

              <div className="invoice-stat-card red-stat">
                <div className="invoice-stat-icon"><FaClock /></div>
                <span>Billed Invoices</span>
                <strong>{pendingInvoices.length}</strong>
                <p>{formatMoney(pendingInvoices.reduce((t, i) => t + Number(i.total || 0), 0))}</p>
              </div>
            </div>


            <div className="invoices-list-view">
              <section className="invoices-group">
                <div className="invoices-group-title">
                  <h2>Current Invoices</h2>
                  <span>
                    {currentInvoices.length}{" "}
                    {currentInvoices.length === 1 ? "invoice" : "invoices"}
                  </span>
                </div>

                {currentInvoices.length === 0 ? (
                  <p className="invoices-empty">No current invoices.</p>
                ) : (
                  <div className="invoices-group-card">
                    {currentInvoices.map((invoice) => (
                      <div key={invoice.id} className="invoices-row" style={{ cursor: "pointer" }} onClick={() => openInvoiceDetailView(invoice)}>
                        <div className="invoices-avatar">
                          {(invoice.students?.student_name || invoice.student_name) ? (invoice.students?.student_name || invoice.student_name).charAt(0).toUpperCase() : "I"}
                        </div>
                        <div className="invoices-info">
                          <strong>{invoice.invoice_number || "Invoice"}</strong>
                          <span>{invoice.students?.student_name || invoice.student_name || "Student"} • {formatMoney(invoice.total)}</span>
                          <button type="button"
                            className={`invoice-status-pill ${invoice.status || "unbilled"}`}
                            onClick={(e) => { e.stopPropagation(); quickUpdateInvoiceStatus(invoice); }}
                            disabled={statusUpdatingId === invoice.id}>
                            {statusUpdatingId === invoice.id ? "..." : (invoice.status || "unbilled").charAt(0).toUpperCase() + (invoice.status || "unbilled").slice(1)}
                          </button>
                        </div>
                        <div className="invoice-actions">
                          <div className="invoice-share-wrap">
                            <button type="button" className="invoice-share-btn"
                              disabled={sharingInvoiceId === invoice.id}
                              onClick={(e) => { e.stopPropagation(); shareInvoice(invoice); }}>
                              {sharingInvoiceId === invoice.id ? "..." : <IoShareOutline />}
                            </button>
                            {shareCopiedId === invoice.id && (
                              <span className="invoice-share-copied">Copied!</span>
                            )}
                          </div>
                          <button type="button" className="invoice-edit-btn"
                            onClick={(e) => { e.stopPropagation(); openEditInvoice(invoice); }}>
                            <FaEdit />
                          </button>
                          <button type="button" className="invoice-send-btn"
                            disabled={sendingInvoiceId === invoice.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              const siblings = findBillableSiblings(invoice);
                              if (siblings.length > 0) setCombinePrompt({ invoice, siblings });
                              else sendInvoice(invoice);
                            }}>
                            {sendingInvoiceId === invoice.id ? "..." : <FaPaperPlane />}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="invoices-group">
                <div className="invoices-group-title">
                  <h2>Billed Invoices</h2>
                  <span>{billedInvoices.length} {billedInvoices.length === 1 ? "invoice" : "invoices"}</span>
                </div>
                {billedInvoices.length === 0 ? (
                  <p className="invoices-empty">No billed invoices awaiting payment.</p>
                ) : (
                  <div className="invoices-group-card">
                    {billedInvoices.map((invoice) => (
                      <div key={invoice.id} className="invoices-row" style={{ cursor: "pointer" }} onClick={() => openInvoiceDetailView(invoice)}>
                        <div className="invoices-avatar" style={{ background: "#dbeafe", color: "#2563eb" }}>
                          {(invoice.students?.student_name || invoice.student_name) ? (invoice.students?.student_name || invoice.student_name).charAt(0).toUpperCase() : "I"}
                        </div>
                        <div className="invoices-info">
                          <strong>{invoice.invoice_number || "Invoice"}</strong>
                          <span>{invoice.students?.student_name || invoice.student_name || "Student"} • {formatMoney(invoice.total)}</span>
                          <span>
                            <button type="button"
                              className={`invoice-status-pill ${invoice.status || "unbilled"}`}
                              onClick={(e) => { e.stopPropagation(); quickUpdateInvoiceStatus(invoice); }}
                              disabled={statusUpdatingId === invoice.id}>
                              {statusUpdatingId === invoice.id ? "..." : (invoice.status || "unbilled").charAt(0).toUpperCase() + (invoice.status || "unbilled").slice(1)}
                            </button>
                            {invoice.due_date && (
                              <span style={{ fontSize: 11, marginLeft: 6, color: new Date(invoice.due_date + "T00:00:00") < new Date() ? "#ef4444" : "var(--secondary-text)" }}>
                                Due {formatDate(invoice.due_date)}
                              </span>
                            )}
                          </span>
                        </div>
                        <div className="invoice-actions">
                          <button type="button" className="invoice-edit-btn"
                            onClick={(e) => { e.stopPropagation(); openEditInvoice(invoice); }}>
                            <FaEdit />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="invoices-group past-invoices-group">
                <div className="invoices-group-title">
                  <h2>Past Invoices</h2>
                  <span>
                    {pastInvoices.length}{" "}
                    {pastInvoices.length === 1 ? "invoice" : "invoices"}
                  </span>
                </div>

                {pastInvoices.length === 0 ? (
                  <p className="invoices-empty">No past invoices.</p>
                ) : (
                  <div className="invoice-archive">
                    {Object.entries(groupedPastInvoices).map(
                      ([monthLabel, weeks]: any) => (
                        <div key={monthLabel} className="invoice-month-group">
                          <button
                            type="button"
                            className="invoice-month-toggle"
                            onClick={() =>
                              setOpenMonths((prev: any) => ({
                                ...prev,
                                [monthLabel]: !prev[monthLabel],
                              }))
                            }
                          >
                            <span>
                              {openMonths[monthLabel] ? (
                                <FaChevronDown />
                              ) : (
                                <FaChevronRight />
                              )}

                              {monthLabel}
                            </span>

                            <strong>
                              {(Object.values(weeks) as any[]).reduce(
                                (sum: number, week: any) =>
                                  sum + week.invoices.length,
                                0
                              )}
                            </strong>
                          </button>

                          {openMonths[monthLabel] && (
                            <div className="invoice-week-list">
                              {Object.entries(weeks).map(([weekKey, week]: any) => (
                                <div key={weekKey} className="invoice-week-group">
                                  <button
                                    type="button"
                                    className="invoice-week-toggle"
                                    onClick={() =>
                                      setOpenWeeks((prev: any) => ({
                                        ...prev,
                                        [weekKey]: !prev[weekKey],
                                      }))
                                    }
                                  >
                                    <span>
                                      {openWeeks[weekKey] ? (
                                        <FaChevronDown />
                                      ) : (
                                        <FaChevronRight />
                                      )}
                                      {week.label}
                                    </span>

                                    <strong>{week.invoices.length}</strong>
                                  </button>

                                  {openWeeks[weekKey] && (
                                    <div className="invoices-group-card">
                                      {week.invoices.map((invoice: any) => (
                                        <div key={invoice.id} className="invoices-row past-invoice-row" style={{ cursor: "pointer" }} onClick={() => openInvoiceDetailView(invoice)}>
                                          <div className="invoices-avatar">
                                            {(invoice.students?.student_name || invoice.student_name) ? (invoice.students?.student_name || invoice.student_name).charAt(0).toUpperCase() : "I"}
                                          </div>
                                          <div className="invoices-info">
                                            <strong>{invoice.invoice_number || "Invoice"}</strong>
                                            <span>{invoice.students?.student_name || invoice.student_name || "Student"} • {formatMoney(invoice.total)}</span>
                                            <button type="button"
                                              className={`invoice-status-pill ${(invoice.status || "unbilled").trim().toLowerCase()}`}
                                              onClick={(e) => { e.stopPropagation(); quickUpdateInvoiceStatus(invoice); }}
                                              disabled={statusUpdatingId === invoice.id}>
                                              {statusUpdatingId === invoice.id ? "..." : (invoice.status || "unbilled").charAt(0).toUpperCase() + (invoice.status || "unbilled").slice(1)}
                                            </button>
                                          </div>
                                          <div className="invoice-actions">
                                            <button type="button" className="invoice-edit-btn"
                                              onClick={(e) => { e.stopPropagation(); openEditInvoice(invoice); }}>
                                              <FaEdit />
                                            </button>
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )
                    )}
                  </div>
                )}
              </section>
            </div>
        </div>

        <nav className="bottom-nav">
            <div className="nav-item" onClick={() => navigate("/dashboard")}>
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

            <div className="nav-item active">
            <FaFileInvoiceDollar />
            <span>Invoices</span>
            </div>

            <div className="nav-item" onClick={() => navigate("/more")}>
            <FaEllipsisH />
            <span>More</span>
            </div>
        </nav>
        </div>
        {showAddInvoice && (
          <div
            className="invoices-add-overlay"
            onClick={closeAddInvoice}
          >
            <div
              className="invoices-add-sheet"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="invoices-add-header">
                <h2>{invoiceCreateMode === "bulk" ? "Generate Invoices for All Students" : "Create Invoice"}</h2>
                <button type="button" onClick={closeAddInvoice}>
                  ×
                </button>
              </div>

              <div className="invoice-create-mode-tabs">
                <button
                  type="button"
                  className={invoiceCreateMode === "single" ? "active" : ""}
                  onClick={() => setInvoiceCreateMode("single")}
                >
                  One Student
                </button>
                <button
                  type="button"
                  className={invoiceCreateMode === "bulk" ? "active" : ""}
                  onClick={() => setInvoiceCreateMode("bulk")}
                >
                  All Students
                </button>
              </div>

              {invoiceCreateMode === "bulk" ? (
              <form onSubmit={handleGenerateAllInvoices} className="invoices-add-form">
                <p className="invoice-billall-hint">
                  Creates one invoice per student for every unbilled {term.lowerPlural} in this date range. Students with no unbilled {term.lowerPlural} are skipped.
                </p>

                <div className="input-block">
                  <label>Quick Select</label>
                  <div className="bulk-generate-quick-ranges">
                    <button type="button" onClick={() => applyBulkQuickRange("thisWeek")}>
                      This Week
                    </button>
                    <button type="button" onClick={() => applyBulkQuickRange("lastWeek")}>
                      Last Week
                    </button>
                    <button type="button" onClick={() => applyBulkQuickRange("thisMonth")}>
                      This Month
                    </button>
                    <button type="button" onClick={() => applyBulkQuickRange("lastMonth")}>
                      Last Month
                    </button>
                  </div>
                </div>

                <div className="input-block">
                  <label>Start Date</label>
                  <input
                    type="date"
                    value={bulkRangeStart}
                    max={bulkRangeEnd || undefined}
                    onChange={(e) => setBulkRangeStart(e.target.value)}
                    required
                  />
                </div>

                <div className="input-block">
                  <label>End Date</label>
                  <input
                    type="date"
                    value={bulkRangeEnd}
                    min={bulkRangeStart || undefined}
                    onChange={(e) => setBulkRangeEnd(e.target.value)}
                    required
                  />
                </div>

                {bulkGenerateError && (
                  <p className="invoice-student-error">{bulkGenerateError}</p>
                )}

                <button
                  type="submit"
                  className="invoices-save-btn"
                  disabled={isBulkGenerating || !bulkRangeStart || !bulkRangeEnd}
                >
                  {isBulkGenerating ? "Generating..." : "Generate Invoices"}
                </button>
              </form>
              ) : (
              <form onSubmit={handleCreateInvoice} className="invoices-add-form">
                <div className="input-block student-search-block">
                  <label>Student</label>

                  <input
                    type="text"
                    value={studentQuery}
                    onChange={(e) => {
                      setStudentQuery(e.target.value);
                      setSelectedStudentId("");
                      setStudentNameError("");
                      setInvoiceLessons([]);
                      setSelectedLessonIds([]);
                    }}
                    placeholder="Type student name"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="words"
                    spellCheck={false}
                  />

                  {studentMatches.length > 0 && (
                    <div className="student-suggestions invoice-student-dropdown">
                      {studentMatches.map((link: any) => (
                        <button
                          key={link.student_id}
                          type="button"
                          className="student-suggestion"
                          onClick={() => {
                            setStudentQuery(link.students.student_name);
                            setSelectedStudentId(link.student_id);
                            setStudentNameError("");
                            setInvoiceLessons([]);
                            setSelectedLessonIds([]);
                          }}
                        >
                          {link.students?.student_name}
                        </button>
                      ))}
                    </div>
                  )}

                  {studentNameError && (
                    <p className="invoice-student-error">{studentNameError}</p>
                  )}
                </div>
                <div className="input-block invoice-billall-toggle-wrapper">
                  <button
                    type="button"
                    className={`invoice-billall-toggle ${billAllMode ? "active" : ""}`}
                    onClick={() => {
                      const next = !billAllMode;
                      setBillAllMode(next);
                      if (next) {
                        setShowDateRangePicker(false);
                        setRangeStart("");
                        setRangeEnd("");
                      } else {
                        setInvoiceLessons([]);
                        setSelectedLessonIds([]);
                      }
                    }}
                  >
                    <span className="invoice-billall-checkbox">
                      {billAllMode ? "✓" : ""}
                    </span>
                    Bill all unbilled {term.lowerPlural} for this student
                  </button>
                  <p className="invoice-billall-hint">
                    Skip picking a date range — this pulls in every unbilled {term.lowerPlural} for the student, no matter how far back.
                  </p>
                </div>

                {!billAllMode && (
                <div className="input-block invoice-date-range-wrapper">
                  <label>Date Range</label>
                  <button
                    type="button"
                    className="invoice-date-range-btn"
                    onClick={() => setShowDateRangePicker(true)}
                  >
                    {formatDateRangeLabel()}
                  </button>
                    {showDateRangePicker && (
                      <div className={`invoice-calendar-floating ${
                              isClosingCalendar ? "closing" : ""
                            }`}>
                        <div className="invoice-calendar-header">
                          <button
                            type="button"
                            onClick={() =>
                              setCalendarMonth(
                                new Date(
                                  calendarMonth.getFullYear(),
                                  calendarMonth.getMonth() - 1,
                                  1
                                )
                              )
                            }
                          >
                            ‹
                          </button>

                          <strong>
                            {calendarMonth.toLocaleDateString("en-US", {
                              month: "long",
                              year: "numeric",
                            })}
                          </strong>

                          <button
                            type="button"
                            onClick={() =>
                              setCalendarMonth(
                                new Date(
                                  calendarMonth.getFullYear(),
                                  calendarMonth.getMonth() + 1,
                                  1
                                )
                              )
                            }
                          >
                            ›
                          </button>
                        </div>

                        <div className="invoice-calendar-weekdays">
                          {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => (
                            <span key={day}>{day.charAt(0)}</span>
                          ))}
                        </div>

                        <div className="invoice-calendar-grid">
                          {getCalendarDays().map((dateValue, index) => {
                            const isSelected =
                              dateValue === rangeStart || dateValue === rangeEnd;

                            const isInRange =
                              dateValue &&
                              rangeStart &&
                              rangeEnd &&
                              dateValue > rangeStart &&
                              dateValue < rangeEnd;

                            return (
                              <button
                                key={index}
                                type="button"
                                className={`
                                  invoice-calendar-day
                                  ${isSelected ? "selected" : ""}
                                  ${isInRange ? "in-range" : ""}
                                `}
                                disabled={!dateValue}
                                onClick={() => dateValue && handleDateRangeSelect(dateValue)}
                              >
                                {dateValue ? Number(dateValue.split("-")[2]) : ""}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                </div>
                )}
                {(billAllMode || (rangeStart && rangeEnd)) && (
                  <>
                    {invoiceLessons.length === 0 ? (
                      <p className="invoices-empty">
                        {billAllMode
                          ? `No unbilled ${term.lowerPlural} for this student.`
                          : `No ${term.lowerPlural} in that date range.`}
                      </p>
                    ) : (
                      <div className="invoice-lessons-section">
                        <h3>{term.plural}</h3>

                        <div className="invoice-lessons-picker">
                          {invoiceLessons.map((lesson) => {
                            const billingStatus = lesson.billing_status || "unbilled";

                            return (
                              <button
                                key={lesson.id}
                                type="button"
                                className={`invoice-lesson-option ${
                                  selectedLessonIds.includes(lesson.id) ? "selected" : ""
                                }`}
                                onClick={() => toggleInvoiceLesson(lesson.id)}
                              >
                                <div>
                                  <strong>
                                    {formatDate(lesson.lesson_date)} • {lesson.duration_minutes} min
                                  </strong>

                                  <span>
                                    {formatTime(lesson.start_time)} •{" "}
                                    <b className={`billing-status ${billingStatus}`}>
                                      {billingStatus.charAt(0).toUpperCase() + billingStatus.slice(1)}
                                    </b>
                                  </span>
                                </div>

                                <span className="invoice-lesson-check">
                                  {selectedLessonIds.includes(lesson.id) ? "✓" : ""}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </>
                )}

                <button type="submit" className="invoices-save-btn" disabled={isSaving}>
                  {isSaving ? "Creating..." : "Create Invoice"}
                </button>
              </form>
              )}
            </div>
          </div>
        )}
        {bulkGenerateResult && (
          <div
            className="invoice-success-overlay"
            onClick={() => setBulkGenerateResult(null)}
          >
            <div
              className="invoice-success-card"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="invoice-success-icon">✓</div>

              <h2>
                {bulkGenerateResult.invoiceCount === 0
                  ? "Nothing to Bill"
                  : "Invoices Generated"}
              </h2>

              <p>
                {bulkGenerateResult.invoiceCount === 0
                  ? `No unbilled ${term.lowerPlural} were found in that date range.`
                  : `Created ${bulkGenerateResult.invoiceCount} invoice${bulkGenerateResult.invoiceCount === 1 ? "" : "s"} for ${bulkGenerateResult.studentCount} student${bulkGenerateResult.studentCount === 1 ? "" : "s"}.`}
              </p>

              <button type="button" onClick={() => setBulkGenerateResult(null)}>
                Done
              </button>
            </div>
          </div>
        )}
        {showEditInvoice && editingInvoice && (
          <div
            className="invoices-add-overlay"
            onClick={closeEditInvoice}
          >
            <div
              className="invoices-add-sheet"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="invoices-add-header">
                <h2>Edit Invoice</h2>

                <button type="button" onClick={closeEditInvoice}>
                  ×
                </button>
              </div>

              <form onSubmit={handleUpdateInvoice} className="invoices-add-form">
                <div className="invoice-readonly-number">
                  <span>Invoice Number</span>
                  <strong>
                    {editingInvoice.invoice_number || "No invoice number"}
                  </strong>
                </div>

                <div className="invoice-readonly-number">
                  <span>{term.singular} Date Range</span>
                  <strong>
                    {getInvoiceDateRangeLabel(
                      editInvoiceLessons.filter((lesson) =>
                        editSelectedLessonIds.includes(lesson.id)
                      )
                    ) || "No lessons selected"}
                  </strong>
                </div>

                <div className="input-block">
                  <label>Status</label>
                  <select
                    value={editInvoiceStatus}
                    onChange={(e) => setEditInvoiceStatus(e.target.value)}
                  >
                    <option value="unbilled">Unbilled</option>
                    <option value="billed">Billed</option>
                    <option value="paid">Paid</option>
                  </select>
                </div>

                <div className="input-block">
                  <label>Issue Date</label>
                  <input
                    type="date"
                    value={editIssueDate}
                    onChange={(e) => setEditIssueDate(e.target.value)}
                  />
                </div>

                <div className="input-block">
                  <label>Due Date</label>
                  <input
                    type="date"
                    value={editDueDate}
                    onChange={(e) => setEditDueDate(e.target.value)}
                  />
                </div>

                <div className="input-block">
                  <label>Notes</label>
                  <textarea
                    value={editNotes}
                    onChange={(e) => setEditNotes(e.target.value)}
                    placeholder="Invoice notes"
                  />
                </div>

                {editInvoiceLessons.length > 0 && (
                  <div className="invoice-lessons-section">
                    <h3>{term.plural}</h3>

                    <div className="invoice-lessons-picker">
                      {editInvoiceLessons.map((lesson) => {
                        const isSelected = editSelectedLessonIds.includes(lesson.id);
                        const billingStatus = lesson.billing_status || "unbilled";

                        return (
                          <button
                            key={lesson.id}
                            type="button"
                            className={`invoice-lesson-option ${
                              isSelected ? "selected" : ""
                            }`}
                            onClick={() => toggleEditInvoiceLesson(lesson.id)}
                          >
                            <div>
                              <strong>
                                {formatDate(lesson.lesson_date)} • {lesson.duration_minutes} min
                              </strong>

                              <span>
                                {formatTime(lesson.start_time)} •{" "}
                                <b className={`billing-status ${billingStatus}`}>
                                  {billingStatus.charAt(0).toUpperCase() + billingStatus.slice(1)}
                                </b>
                              </span>
                            </div>

                            <span className="invoice-lesson-check">
                              {isSelected ? "✓" : ""}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <button type="submit" className="invoices-save-btn">
                  Save Changes
                </button>

                <button
                  type="button"
                  className="invoices-delete-btn"
                  onClick={() => handleDeleteInvoice(editingInvoice.id)}
                >
                  Delete Invoice
                </button>
              </form>
            </div>
          </div>
        )}
        {combinePrompt && (
          <div
            className="invoice-success-overlay"
            onClick={() => setCombinePrompt(null)}
          >
            <div
              className="invoice-success-card"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="invoice-success-icon">
                ✓
              </div>

              <h2>Combine Invoices?</h2>

              <p>
                {combinePrompt.invoice.students?.parent_name || "This parent"} has{" "}
                {combinePrompt.siblings.length + 1} pending invoices. Send one combined
                message instead of {combinePrompt.siblings.length + 1} separate ones?
              </p>

              <div className="invoice-combine-list">
                {[combinePrompt.invoice, ...combinePrompt.siblings].map((inv) => (
                  <div key={inv.id} className="invoice-combine-row">
                    <span>{inv.students?.student_name || inv.student_name}</span>
                    <span>{formatMoney(inv.total)}</span>
                  </div>
                ))}
                <div className="invoice-combine-row invoice-combine-total">
                  <span>Total</span>
                  <span>
                    {formatMoney(
                      [combinePrompt.invoice, ...combinePrompt.siblings].reduce(
                        (sum, inv) => sum + Number(inv.total || 0),
                        0
                      )
                    )}
                  </span>
                </div>
              </div>

              <button
                type="button"
                disabled={sendingCombined}
                onClick={() => {
                  const all = [combinePrompt.invoice, ...combinePrompt.siblings];
                  sendCombinedInvoice(all.map((inv) => inv.id));
                }}
              >
                {sendingCombined ? "Sending..." : "Send Combined"}
              </button>

              <button
                type="button"
                disabled={sendingCombined}
                onClick={() => {
                  const inv = combinePrompt.invoice;
                  setCombinePrompt(null);
                  sendInvoice(inv);
                }}
              >
                Send Just This One
              </button>
            </div>
          </div>
        )}
        {sendSuccessRecipient && (
          <div
            className="invoice-success-overlay"
            onClick={() => {
              setSendSuccessRecipient("");
              setSendSuccessMethod("");
            }}
          >
            <div
              className="invoice-success-card"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="invoice-success-icon">
                ✓
              </div>

              <h2>Invoice Sent</h2>

              <p>
                Invoice was successfully sent by{" "}
                <strong>
                  {sendSuccessMethod === "text"
                    ? "text message"
                    : sendSuccessMethod === "both"
                    ? "email and text message"
                    : "email"}
                </strong>{" "}
                to <strong>{sendSuccessRecipient}</strong>.
              </p>

              <button
                type="button"
                onClick={() => {
                  setSendSuccessRecipient("");
                  setSendSuccessMethod("");
                }}
              >
                Done
              </button>
            </div>
          </div>
        )}
        {sendError && (
          <div
            className="invoice-success-overlay"
            onClick={() => setSendError("")}
          >
            <div
              className="invoice-success-card"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="invoice-error-icon">
                !
              </div>

              <h2>Failed</h2>

              <p>
                Please add student's info before sending invoices
              </p>

              <button
                type="button"
                onClick={() => setSendError("")}
              >
                Close
              </button>
            </div>
          </div>
        )}
        {sendingInvoiceId && (
          <div className="invoice-sending-overlay">
            <div className="invoice-sending-card">
              <div className="billio-mini-spinner" />

              <h2>Sending Invoice</h2>
              <p>Please wait while Billio sends this invoice.</p>
            </div>
          </div>
        )}
        {invoiceDetailView && (
          <div
            className="invoices-add-overlay"
            style={{ zIndex: 400 }}
            onClick={() => setInvoiceDetailView(null)}
          >
            <div
              className="invoices-add-sheet"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="invoices-add-header">
                <div>
                  <h2>{invoiceDetailView.invoice_number || "Invoice"}</h2>
                  {!invoiceDetailViewLoading && invoiceDetailViewLessons.length > 0 && (
                    <span style={{ fontSize: 13, color: "var(--secondary-text)", fontWeight: 500 }}>
                      {getInvoiceDateRangeLabel(invoiceDetailViewLessons)}
                    </span>
                  )}
                </div>
                <button type="button" onClick={() => setInvoiceDetailView(null)}>×</button>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "0 16px 16px" }}>
                <button
                  type="button"
                  className={`invoice-status-pill ${invoiceDetailView.status || "unbilled"}`}
                  onClick={(e) => { e.stopPropagation(); quickUpdateInvoiceStatus(invoiceDetailView); setInvoiceDetailView(null); }}
                  disabled={statusUpdatingId === invoiceDetailView.id}
                >
                  {statusUpdatingId === invoiceDetailView.id ? "..." : (invoiceDetailView.status || "unbilled").charAt(0).toUpperCase() + (invoiceDetailView.status || "unbilled").slice(1)}
                </button>
                <strong style={{ marginLeft: "auto", fontSize: 16 }}>
                  {formatMoney(invoiceDetailView.total)}
                </strong>
              </div>

              {invoiceDetailViewLoading ? (
                <div style={{ display: "flex", justifyContent: "center", padding: "32px 0" }}>
                  <div className="billio-mini-spinner" />
                </div>
              ) : invoiceDetailViewLessons.length === 0 ? (
                <p className="invoices-empty" style={{ padding: "0 16px 24px" }}>No {term.lowerPlural} attached to this invoice.</p>
              ) : (
                <div className="invoices-group-card" style={{ margin: "0 16px 24px" }}>
                  {invoiceDetailViewLessons.map((lesson: any) => (
                    <div key={lesson.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 14px", borderBottom: "1px solid var(--border)" }}>
                      <div>
                        <strong style={{ fontSize: 14, display: "block" }}>{formatDate(lesson.lesson_date)}</strong>
                        <span style={{ fontSize: 13, color: "var(--secondary-text)" }}>{formatTime(lesson.start_time)} • {lesson.duration_minutes} min</span>
                      </div>
                      <strong style={{ fontSize: 14, whiteSpace: "nowrap" }}>{formatMoney(lesson.rate)}</strong>
                    </div>
                  ))}
                </div>
              )}

              <div style={{ display: "flex", gap: 10, padding: "0 16px 16px" }}>
                <button
                  type="button"
                  className="invoices-save-btn"
                  style={{ flex: 1 }}
                  onClick={(e) => { e.stopPropagation(); setInvoiceDetailView(null); openEditInvoice(invoiceDetailView); }}
                >
                  Edit Invoice
                </button>
              </div>
            </div>
          </div>
        )}

        {showSentLog && (
          <div className="invoice-log-overlay" onClick={() => setShowSentLog(false)}>
            <div className="invoice-log-sheet" onClick={(e) => e.stopPropagation()}>
              <div className="invoice-log-header">
                <div>
                  <h2>Sent Invoices History</h2>
                  <span>{filteredSentInvoices.length} of {sentInvoices.length} shown</span>
                </div>
                <button type="button" onClick={() => setShowSentLog(false)}>×</button>
              </div>

              <div className="invoice-log-filters">
                <input
                  type="text"
                  className="invoice-log-search"
                  placeholder="Search by student or invoice #"
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                />

                <div className="invoice-log-segment">
                  {["all", "email", "text"].map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      className={logDeliveryFilter === opt ? "active" : ""}
                      onClick={() => setLogDeliveryFilter(opt)}
                    >
                      {opt === "all" ? "All" : opt === "email" ? "Email" : "Text"}
                    </button>
                  ))}
                </div>

                <div className="invoice-log-segment">
                  {["all", "billed", "paid", "unbilled"].map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      className={logStatusFilter === opt ? "active" : ""}
                      onClick={() => setLogStatusFilter(opt)}
                    >
                      {opt === "all" ? "All" : opt.charAt(0).toUpperCase() + opt.slice(1)}
                    </button>
                  ))}
                </div>

                <div className="invoice-log-dates">
                  <div className="input-block">
                    <label>From</label>
                    <input type="date" value={logStartDate} onChange={(e) => setLogStartDate(e.target.value)} />
                  </div>
                  <div className="input-block">
                    <label>To</label>
                    <input type="date" value={logEndDate} onChange={(e) => setLogEndDate(e.target.value)} />
                  </div>
                </div>

                <div className="invoice-log-toolbar">
                  <button
                    type="button"
                    className="invoice-log-sort"
                    onClick={() => setLogSort((s) => (s === "newest" ? "oldest" : "newest"))}
                  >
                    {logSort === "newest" ? "Newest first" : "Oldest first"}
                  </button>
                  {(logSearch || logDeliveryFilter !== "all" || logStatusFilter !== "all" || logStartDate || logEndDate) && (
                    <button
                      type="button"
                      className="invoice-log-clear"
                      onClick={() => {
                        setLogSearch(""); setLogDeliveryFilter("all");
                        setLogStatusFilter("all"); setLogStartDate(""); setLogEndDate("");
                      }}
                    >
                      Clear filters
                    </button>
                  )}
                </div>
              </div>

              {filteredSentInvoices.length === 0 ? (
                <p className="invoices-empty">No sent invoices match your filters.</p>
              ) : (
                <div className="invoices-group-card invoice-log-list">
                  {filteredSentInvoices.map((invoice) => (
                    <div
                      key={invoice.id}
                      className="invoices-row"
                      style={{ cursor: "pointer" }}
                      onClick={() => { setShowSentLog(false); openInvoiceDetailView(invoice); }}
                    >
                      <div className="invoices-avatar" style={{ background: "#dbeafe", color: "#2563eb" }}>
                        {(invoice.students?.student_name || invoice.student_name) ? (invoice.students?.student_name || invoice.student_name).charAt(0).toUpperCase() : "I"}
                      </div>
                      <div className="invoices-info">
                        <strong>{invoice.invoice_number || "Invoice"}</strong>
                        <span>{invoice.students?.student_name || invoice.student_name || "Student"} • {formatMoney(invoice.total)}</span>
                        <span className="invoice-log-meta">
                          <span className={`invoice-log-method ${invoice.delivery_method || "email"}`}>
                            {deliveryLabel(invoice.delivery_method || "email")}
                          </span>
                          <span className="invoice-log-sent">Sent {formatSentDate(invoice.sent_at)}</span>
                        </span>
                      </div>
                      <span
                        className={`invoice-status-pill ${invoice.status || "unbilled"}`}
                        style={{ pointerEvents: "none" }}
                      >
                        {(invoice.status || "unbilled").charAt(0).toUpperCase() + (invoice.status || "unbilled").slice(1)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {showInvoiceSettings && (
          <div
            className="invoice-settings-overlay"
            onClick={() => setShowInvoiceSettings(false)}
          >
            <div
              className="invoice-settings-sheet"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="invoice-settings-header">
                <h2>Invoice Settings</h2>

                <button
                  type="button"
                  onClick={() => setShowInvoiceSettings(false)}
                >
                  ×
                </button>
              </div>

              {!isPro && (
                <div className="invoice-pro-overlay">
                  <div className="invoice-pro-overlay-card">
                    <div className="invoice-pro-overlay-icon">
                      <FaLock />
                    </div>
                    <strong>Pro Feature</strong>
                    <p>Invoice automation is available for Pro users only.</p>
                    <button
                      type="button"
                      className="invoice-pro-overlay-btn"
                      onClick={() => navigate("/upgrade")}
                    >
                      Upgrade to Pro
                    </button>
                  </div>
                </div>
              )}

              <form className="invoice-settings-form" onSubmit={handleSaveInvoiceSettings}>
                <section className="invoice-settings-section">
                  <h3>Generate Invoices</h3>
                  <p>
                    Choose when Billio should automatically create invoices from
                    unbilled lessons.
                  </p>

                  <div className="input-block">
                    <label>Frequency</label>
                    <select
                      value={invoiceGenerationFrequency}
                      onChange={(e) => setInvoiceGenerationFrequency(e.target.value)}
                    >
                      <option value="weekly">Weekly</option>
                      <option value="monthly">Monthly</option>
                      {customScheduleAvailable && <option value="custom">Custom</option>}
                    </select>
                  </div>

                  {invoiceGenerationFrequency === "custom" &&
                    everyPicker(invoiceGenerationEvery, setInvoiceGenerationEvery, invoiceGenerationUnit, setInvoiceGenerationUnit)}

                  {invoiceGenerationFrequency === "monthly" ||
                  (invoiceGenerationFrequency === "custom" && invoiceGenerationUnit === "month") ? (
                    <div className="input-block">
                      <label>Day of month</label>
                      <select
                        value={invoiceGenerationDayOfMonth}
                        onChange={(e) => setInvoiceGenerationDayOfMonth(e.target.value)}
                      >
                        {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                          <option key={d} value={String(d)}>{d}</option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div className="input-block">
                      <label>Day</label>
                      <select
                        value={invoiceGenerationDay}
                        onChange={(e) => setInvoiceGenerationDay(e.target.value)}
                      >
                        <option value="0">Sunday</option>
                        <option value="1">Monday</option>
                        <option value="2">Tuesday</option>
                        <option value="3">Wednesday</option>
                        <option value="4">Thursday</option>
                        <option value="5">Friday</option>
                        <option value="6">Saturday</option>
                      </select>
                    </div>
                  )}

                  <div className="input-block">
                    <label>Time</label>
                    <input
                      type="time"
                      value={invoiceGenerationTime}
                      onChange={(e) => setInvoiceGenerationTime(e.target.value)}
                    />
                  </div>

                  {invoiceGenerationFrequency === "custom" && (
                    <p className="invoice-settings-next">
                      {nextRunLabel(generationSchedule(), invoiceGenerationUnit, invoiceGenerationDay, invoiceGenerationDayOfMonth, invoiceGenerationTime)}
                    </p>
                  )}
                </section>

                <section className="invoice-settings-section">
                  <h3>Send Review Reminder</h3>
                  <p>
                    Choose when Billio should notify you that invoices are ready to
                    review.
                  </p>
                  {invoiceGenerationFrequency === "custom" && (
                    <p className="invoice-settings-next invoice-settings-review-note">
                      With a custom schedule, you'll get it once after each run.
                    </p>
                  )}

                  <div className="input-block">
                    <label>Day</label>
                    <select
                      value={invoiceReviewDay}
                      onChange={(e) => setInvoiceReviewDay(e.target.value)}
                    >
                      <option value="0">Sunday</option>
                      <option value="1">Monday</option>
                      <option value="2">Tuesday</option>
                      <option value="3">Wednesday</option>
                      <option value="4">Thursday</option>
                      <option value="5">Friday</option>
                      <option value="6">Saturday</option>
                    </select>
                  </div>

                  <div className="input-block">
                    <label>Time</label>
                    <input
                      type="time"
                      value={invoiceReviewTime}
                      onChange={(e) => setInvoiceReviewTime(e.target.value)}
                    />
                  </div>
                </section>

                <section className="invoice-settings-section">
                  <h3>Automatic Invoices</h3>
                  <p>
                    Automatically send all unbilled invoices to your students on a
                    schedule. You'll receive a summary of what was sent and anything
                    that failed due to missing student info.
                  </p>

                  <div className="input-block">
                    <label>Automatic sending</label>
                    <select
                      value={autoInvoiceEnabled ? "yes" : "no"}
                      onChange={(e) => setAutoInvoiceEnabled(e.target.value === "yes")}
                    >
                      <option value="no">Off</option>
                      <option value="yes">On</option>
                    </select>
                  </div>

                  {autoInvoiceEnabled && (
                    <>
                      <div className="input-block">
                        <label>Frequency</label>
                        <select
                          value={autoInvoiceFrequency}
                          onChange={(e) => setAutoInvoiceFrequency(e.target.value)}
                        >
                          <option value="weekly">Weekly</option>
                          <option value="biweekly">Bi-weekly</option>
                          <option value="monthly">Monthly</option>
                          {customScheduleAvailable && <option value="custom">Custom</option>}
                        </select>
                      </div>

                      {autoInvoiceFrequency === "custom" &&
                        everyPicker(autoInvoiceEvery, setAutoInvoiceEvery, autoInvoiceUnit, setAutoInvoiceUnit)}

                      {autoInvoiceFrequency === "weekly" ||
                      (autoInvoiceFrequency === "custom" && autoInvoiceUnit === "week") ? (
                        <div className="input-block">
                          <label>Day</label>
                          <select
                            value={autoInvoiceDay}
                            onChange={(e) => setAutoInvoiceDay(e.target.value)}
                          >
                            <option value="0">Sunday</option>
                            <option value="1">Monday</option>
                            <option value="2">Tuesday</option>
                            <option value="3">Wednesday</option>
                            <option value="4">Thursday</option>
                            <option value="5">Friday</option>
                            <option value="6">Saturday</option>
                          </select>
                        </div>
                      ) : (
                        <div className="input-block">
                          <label>
                            Day of month
                            {autoInvoiceFrequency === "biweekly" ? " (repeats 14 days later)" : ""}
                          </label>
                          <select
                            value={autoInvoiceDayOfMonth}
                            onChange={(e) => setAutoInvoiceDayOfMonth(e.target.value)}
                          >
                            {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                              <option key={d} value={String(d)}>{d}</option>
                            ))}
                          </select>
                        </div>
                      )}

                      <div className="input-block">
                        <label>Time</label>
                        <input
                          type="time"
                          value={autoInvoiceTime}
                          onChange={(e) => setAutoInvoiceTime(e.target.value)}
                        />
                      </div>

                      {autoInvoiceFrequency === "custom" && (
                        <p className="invoice-settings-next">
                          {nextRunLabel(autoSchedule(), autoInvoiceUnit, autoInvoiceDay, autoInvoiceDayOfMonth, autoInvoiceTime)}
                        </p>
                      )}
                    </>
                  )}
                </section>

                <section className="invoice-settings-section">
                  <h3>Timezone</h3>
                  <p>
                    Used for invoice automation and lesson reminder timing.
                  </p>

                  <div className="invoice-settings-timezone-row">
                    <span>{timezoneLabel(invoiceTimezone)}</span>
                    <button
                      type="button"
                      className="invoice-settings-timezone-link"
                      onClick={() => navigate("/settings")}
                    >
                      Change in Settings
                    </button>
                  </div>
                </section>

                <button
                  type="submit"
                  className="invoice-settings-save-btn"
                  disabled={savingInvoiceSettings}
                >
                  {savingInvoiceSettings ? "Saving..." : "Save Settings"}
                </button>
              </form>
            </div>
          </div>
        )}

        {showTutorial && (
          <>
            <div
              className="tutorial-overlay"
              style={spotlightRect ? { background: "transparent" } : undefined}
            />

            {spotlightRect && (
              <div
                className="tutorial-spotlight"
                style={{
                  top: spotlightRect.top,
                  left: spotlightRect.left,
                  width: spotlightRect.width,
                  height: spotlightRect.height,
                }}
              />
            )}

            <div className="tutorial-card">
              {tutorialStep === 0 && (
                <>
                  <div className="tutorial-icon-wrap">🧾</div>
                  <h2 className="tutorial-title">Welcome to Invoices</h2>
                  <p className="tutorial-text">
                    This page helps you turn completed lessons into invoices, track what is unbilled, see what has already been sent, and keep paid invoices organized.
                  </p>
                  <div className="tutorial-dots">
                    {[0, 1, 2, 3, 4].map((step) => (
                      <span key={step} className={`tutorial-dot${tutorialStep === step ? " tutorial-dot-active" : ""}`} />
                    ))}
                  </div>
                  <button className="tutorial-btn-primary" onClick={advanceTutorial}>
                    Show me around →
                  </button>
                  <button className="tutorial-btn-skip" onClick={dismissTutorial}>
                    Skip tutorial
                  </button>
                </>
              )}

              {tutorialStep === 1 && (
                <>
                  <div className="tutorial-arrow-label">
                    <span className="tutorial-arrow-up">↗</span>
                    <span>Preview only — not clickable during tutorial</span>
                  </div>
                  <h2 className="tutorial-title">Create Invoices</h2>
                  <p className="tutorial-text">
                    The <strong>+ button</strong> lets you manually create an invoice by choosing a student, selecting a date range, and picking the lessons you want to include.
                  </p>
                  <div className="tutorial-dots">
                    {[0, 1, 2, 3, 4].map((step) => (
                      <span key={step} className={`tutorial-dot${tutorialStep === step ? " tutorial-dot-active" : ""}`} />
                    ))}
                  </div>
                  <button className="tutorial-btn-primary" onClick={advanceTutorial}>
                    Next
                  </button>
                  <button className="tutorial-btn-skip" onClick={dismissTutorial}>
                    Skip tutorial
                  </button>
                </>
              )}

              {tutorialStep === 2 && (
                <>
                  <div className="tutorial-icon-wrap">📊</div>
                  <h2 className="tutorial-title">Invoice Overview</h2>
                  <p className="tutorial-text">
                    The cards at the top summarize your billing: paid and unpaid invoices for this week's lessons (Sunday–Saturday), unbilled invoices, and invoices that have already been billed.
                  </p>
                  <div className="tutorial-dots">
                    {[0, 1, 2, 3, 4].map((step) => (
                      <span key={step} className={`tutorial-dot${tutorialStep === step ? " tutorial-dot-active" : ""}`} />
                    ))}
                  </div>
                  <button className="tutorial-btn-primary" onClick={advanceTutorial}>
                    Next
                  </button>
                  <button className="tutorial-btn-skip" onClick={dismissTutorial}>
                    Skip tutorial
                  </button>
                </>
              )}

              {tutorialStep === 3 && (
                <>
                  <div className="tutorial-icon-wrap">✅</div>
                  <h2 className="tutorial-title">Track Invoice Status</h2>
                  <p className="tutorial-text">
                    Invoices are grouped into current, billed, and past. <strong>Unbilled</strong> means still being prepared, <strong>billed</strong> means sent or awaiting payment, and <strong>paid</strong> moves it into history. Update status, edit, or send invoices right from here.
                  </p>
                  <div className="tutorial-dots">
                    {[0, 1, 2, 3, 4].map((step) => (
                      <span key={step} className={`tutorial-dot${tutorialStep === step ? " tutorial-dot-active" : ""}`} />
                    ))}
                  </div>
                  <button className="tutorial-btn-primary" onClick={advanceTutorial}>
                    Next
                  </button>
                  <button className="tutorial-btn-skip" onClick={dismissTutorial}>
                    Skip tutorial
                  </button>
                </>
              )}

              {tutorialStep === 4 && (
                <>
                  <div className="tutorial-arrow-label">
                    <span className="tutorial-arrow-up">↗</span>
                    <span>Preview only — not clickable during tutorial</span>
                  </div>
                  <h2 className="tutorial-title">Invoice Settings</h2>
                  <p className="tutorial-text">
                    The <strong>⚙️ Settings icon</strong> controls invoice automation — auto-generate invoices on a schedule, get reminders before sending, and enable automatic delivery. Everyone can view this page; automation controls need Pro.
                  </p>
                  <div className="tutorial-dots">
                    {[0, 1, 2, 3, 4].map((step) => (
                      <span key={step} className={`tutorial-dot${tutorialStep === step ? " tutorial-dot-active" : ""}`} />
                    ))}
                  </div>
                  <button className="tutorial-btn-primary" onClick={advanceTutorial}>
                    Finish
                  </button>
                  <button className="tutorial-btn-skip" onClick={dismissTutorial}>
                    Close
                  </button>
                </>
              )}
            </div>
          </>
        )}
    </div>
  );
}

export default Invoices;