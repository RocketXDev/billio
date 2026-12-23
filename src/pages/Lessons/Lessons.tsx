import { useState, useEffect, useRef } from "react";
import { readyForCalls } from "../../lib/callSupport";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FaHome,
  FaRegClock,
  FaFileInvoiceDollar,
  FaEllipsisH,
  FaUsers,
  FaPlus,
  FaChevronLeft,
  FaChevronRight,
  FaChevronDown,
  FaCalendarAlt,
  FaList,
  FaClock,
  FaEdit,
  FaTrash,
  FaLock,
  FaRedoAlt,
  FaHistory,
  FaFileImport,
  FaVideo,
  FaStopwatch,
  FaBell,
} from "react-icons/fa";
import { supabase } from "../../lib/supabaseClient";
import { showError, showErrorMessage, showInfo, showWarning } from "../../lib/notify";
import { findOrCreateStudentId, resolveStudentIds } from "../../lib/students";
import { cleanupInvoicesAfterLessonDelete, syncInvoiceStatusFromLesson } from "../../lib/invoiceSync";
import { lessonMonthQuery, monthOf, shiftMonth } from "../../lib/lessonRange";
import { ANY_TIME, compareLessonTimes } from "../../lib/lessonTime";
import { groupClassLabel } from "../../lib/groupLabel";
import ImportLessons from "./ImportLessons";
import { createLessonRoom, joinLink, sendVideoInvite, virtualLessonsEnabledFor } from "../../lib/virtualLessons";
import { rememberSkippedDate, seriesOccurrences, seriesSlotOf, stopSeries, todayString, writeSeriesLessons } from "../../lib/recurringSeries";
import { useNavigate } from "react-router-dom";
import { usePlan } from "../../hooks/usePlan";
import { useCoachIdentity } from "../../hooks/useCoachIdentity";
import { useSettings } from "../../hooks/useSettings";
import { useLessonTerm } from "../../hooks/useLessonTerm";
import { timezoneLabel } from "../../lib/timezones";
import PageTour, { type TourStep } from "../../components/PageTour/PageTour";
import { useFirstVisitTour } from "../../lib/tours";
import "./Lessons.css"
import "../RecurringLessons/RecurringLessons.css"

const RECURRING_DAYS = ["monday","tuesday","wednesday","thursday","friday","saturday","sunday"];
const RECURRING_DAY_LABELS = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
const PRESET_EVENT_COLORS = ["#3b33d9", "#f59e0b", "#3b82f6", "#22c55e", "#dc2626"];

// Minutes-before-lesson presets a coach can toggle on for reminders.
const REMINDER_OFFSET_PRESETS = [
  { minutes: 30, label: "30 minutes before" },
  { minutes: 60, label: "1 hour before" },
  { minutes: 180, label: "3 hours before" },
  { minutes: 1440, label: "1 day before" },
  { minutes: 2880, label: "2 days before" },
  { minutes: 10080, label: "1 week before" },
];

// A new series' dates (see lib/recurringSeries for the shared rules).
function generateOccurrences(
  startDate: string,
  endDate: string,
  frequency: "weekly" | "biweekly",
  daysOfWeek: string[]
): string[] {
  return seriesOccurrences({ frequency, days_of_week: daysOfWeek, start_date: startDate, end_date: endDate });
}

function Lessons() {
  const { isPro } = usePlan();
  const { coachId, identityLoading } = useCoachIdentity();
  const { settings } = useSettings();
  const term = useLessonTerm();
  const queryClient = useQueryClient();

  const videoEnabled = !!coachId && virtualLessonsEnabledFor(coachId);
  // Join codes of the coach's rooms, for a video lesson's Start / Copy link.
  const { data: videoRooms } = useQuery({
    queryKey: ["video-lesson-rooms", coachId],
    enabled: videoEnabled,
    queryFn: async () => {
      const { data, error } = await supabase.from("virtual_rooms").select("id, code").eq("coach_id", coachId);
      if (error) throw error;
      return Object.fromEntries((data ?? []).map((room: { id: string; code: string }) => [room.id, room.code])) as Record<string, string>;
    },
  });

  // A room for a video lesson or series: the student is on it, so the
  // waiting room greets them by name. One room per series, so the link stays
  // the same every week.
  async function makeVideoRoom(studentName: string, studentId: string, type: string) {
    const title = [studentName.trim(), type.trim()].filter(Boolean).join(" · ").slice(0, 80) || "Video lesson";
    const { room } = await createLessonRoom(title, [studentId]);
    queryClient.invalidateQueries({ queryKey: ["video-lesson-rooms", coachId] });
    queryClient.invalidateQueries({ queryKey: ["virtual-lessons"] });
    return room.id;
  }

  // The invitation with the join link (and a calendar file by email). Runs
  // after the lesson is saved without holding the form up; if it can't go
  // out, the lesson stays saved and the coach is told how to retry.
  const [sendingInvite, setSendingInvite] = useState(false);
  async function inviteToVideoLesson(roomId: string) {
    setSendingInvite(true);
    try {
      const result = await sendVideoInvite(roomId);
      const to = [result.email, result.phone].filter(Boolean).join(" and ");
      showInfo(`The join link${result.lessons > 1 ? ` for ${result.lessons} lessons` : ""} was sent to ${to}.`, "Invitation sent");
    } catch (error) {
      showErrorMessage(
        "The invitation wasn't sent",
        `${error instanceof Error ? error.message : "Something went wrong."} The ${term.lower} is saved; use Resend invite on it to try again.`,
      );
    } finally {
      setSendingInvite(false);
    }
  }

  // Fire-and-forget push to Google Calendar (no-op if not connected) - never
  // blocks or surfaces errors, since a sync hiccup must not affect saving the
  // actual lesson/event.
  function syncToGoogle(kind: "lesson" | "event", ids: (string | undefined)[]) {
    const cleanIds = ids.filter(Boolean) as string[];
    if (cleanIds.length === 0) return;
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    supabase.functions.invoke("google-calendar", { body: { action: "push", kind, ids: cleanIds, timeZone } })
      .catch((err) => console.log("Google Calendar sync error:", err));
  }

  const [viewMode, setViewMode] = useState<"calendar" | "list">("calendar");
  const [showAddLesson, setShowAddLesson] = useState(false);
  const [showImportLessons, setShowImportLessons] = useState(false);
  // "Video lesson": the lesson (or series) gets its own virtual room and link.
  const [isVideo, setIsVideo] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [lessons, setLessons] = useState<any[]>([]);
  const [events, setEvents] = useState<any[]>([]);

  // Event form states
  const [showAddEvent, setShowAddEvent] = useState(false);
  const [editingEvent, setEditingEvent] = useState<any>(null);
  const [eventTitle, setEventTitle] = useState("");
  const [eventStartDate, setEventStartDate] = useState("");
  const [eventEndDate, setEventEndDate] = useState("");
  const [eventColor, setEventColor] = useState(PRESET_EVENT_COLORS[0]);
  const [eventNotes, setEventNotes] = useState("");
  const [isSavingEvent, setIsSavingEvent] = useState(false);

  // Form States
  const [studentName, setStudentName] = useState("");
  const [lessonDate, setLessonDate] = useState("");
  const [startTime, setStartTime] = useState("");
  // "Any time" lesson: a date and a student, no time yet (lib/lessonTime.ts).
  const [noSetTime, setNoSetTime] = useState(false);
  const [durationMinutes, setDurationMinutes] = useState("30");
  const [lessonType, setLessonType] = useState("");
  const [hourlyRate, setHourlyRate] = useState("");
  const [notes, setNotes] = useState("");

  // Lesson specific states
  const [showEditLesson, setShowEditLesson] = useState(false);
  const [editingLesson, setEditingLesson] = useState<any>(null);
  const [coachStudents, setCoachStudents] = useState<any[]>([]);
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);
  const [billingStatus, setBillingStatus] = useState("unbilled");
  const [rateOptions, setRateOptions] = useState<any[]>([]);
  const visibleRates = rateOptions.slice(0, 3);
  const hiddenRates = rateOptions.slice(3);
  const [showRateSheet, setShowRateSheet] = useState(false);

  // Recurring lesson states (add form)
  const [isRecurring, setIsRecurring] = useState(false);
  const [recurringFrequency, setRecurringFrequency] = useState<"weekly" | "biweekly">("weekly");
  const [recurringDays, setRecurringDays] = useState<string[]>([]);
  const [recurringEndDate, setRecurringEndDate] = useState("");

  // Group lesson states (add form)
  const [isGroup, setIsGroup] = useState(false);
  const [groupStudents, setGroupStudents] = useState<{ id: string | null; name: string }[]>([]);
  const [groupStudentInput, setGroupStudentInput] = useState("");
  const [billingMode, setBillingMode] = useState<"per_student" | "split_total">("per_student");
  // "new" creates a brand new Group Class (More > Group Classes); any other
  // value is the id of an existing one, so this session gets attached to it
  // instead of spawning a duplicate class every time.
  const [selectedGroupClassId, setSelectedGroupClassId] = useState<string>("new");

  // Group lesson states (edit form) — editing a group session for real,
  // not just the first student's row.
  const [showEditGroupLesson, setShowEditGroupLesson] = useState(false);
  const [editingGroupMembers, setEditingGroupMembers] = useState<any[] | null>(null);
  const [editGroupStudents, setEditGroupStudents] = useState<{ id: string | null; name: string }[]>([]);
  const [editGroupStudentInput, setEditGroupStudentInput] = useState("");
  const [editGroupDate, setEditGroupDate] = useState("");
  const [editGroupStartTime, setEditGroupStartTime] = useState("");
  const [editGroupDuration, setEditGroupDuration] = useState("");
  const [editGroupLessonType, setEditGroupLessonType] = useState("");
  const [editGroupBillingMode, setEditGroupBillingMode] = useState<"per_student" | "split_total">("per_student");
  const [editGroupRate, setEditGroupRate] = useState("");
  const [editGroupNotes, setEditGroupNotes] = useState("");
  const [isSavingGroupEdit, setIsSavingGroupEdit] = useState(false);

  // Edit series states
  const [editSeriesMode, setEditSeriesMode] = useState(false);
  const [seriesData, setSeriesData] = useState<any>(null);
  const [seriesFrequency, setSeriesFrequency] = useState<"weekly" | "biweekly">("weekly");
  const [seriesDays, setSeriesDays] = useState<string[]>([]);
  const [seriesEndDate, setSeriesEndDate] = useState("");

  const [viewingLesson, setViewingLesson] = useState<any>(null);
  const [expandedGroupIds, setExpandedGroupIds] = useState<Set<string>>(new Set());

  // History sheet
  const [showLessonHistory, setShowLessonHistory] = useState(false);
  const [historySearch, setHistorySearch] = useState("");
  const [historyStatusFilter, setHistoryStatusFilter] = useState("all");

  // Lesson reminder settings
  const [showReminderSettings, setShowReminderSettings] = useState(false);
  const [remindersEnabled, setRemindersEnabled] = useState(false);
  const [reminderOffsets, setReminderOffsets] = useState<number[]>([]);
  const [selectedReminderStudentIds, setSelectedReminderStudentIds] = useState<string[]>([]);
  const [savingReminderSettings, setSavingReminderSettings] = useState(false);

  const [isSaving, setIsSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isDeletingSeries, setIsDeletingSeries] = useState(false);
  const [showDeleteSeriesModal, setShowDeleteSeriesModal] = useState(false);
  const [statusUpdatingId, setStatusUpdatingId] = useState<string | null>(null);
  const [groupSessionToDelete, setGroupSessionToDelete] = useState<any[] | null>(null);
  const [isDeletingGroupSession, setIsDeletingGroupSession] = useState(false);

  const listViewRef = useRef<HTMLDivElement>(null);


  // Calendar 
  function getLocalDateString(date: Date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");

    return `${year}-${month}-${day}`;
  }

  const [selectedCalendarDate, setSelectedCalendarDate] = useState(getLocalDateString(new Date()));

  const navigate = useNavigate();

  // Lessons load a month at a time around the selected date (see
  // lib/lessonRange). The month grid spills into the neighbouring months, so
  // the selected month and both neighbours are loaded; two more months each
  // way are prefetched in the background so moving either direction is
  // already cached.
  const visibleMonth = monthOf(selectedCalendarDate);
  const lessonMonths = [shiftMonth(visibleMonth, -1), visibleMonth, shiftMonth(visibleMonth, 1)];
  const lessonMonthQueries = useQueries({
    queries: lessonMonths.map((month) => ({
      ...lessonMonthQuery(coachId, month),
      enabled: !!coachId,
    })),
  });
  const lessonsReady = lessonMonthQueries.every((q) => q.data !== undefined);
  // Changes whenever the window moves or any of its months is refetched.
  const lessonsSignature = lessonMonths
    .map((month, i) => `${month}:${lessonMonthQueries[i].dataUpdatedAt}`)
    .join("|");

  // Only the very first load shows the page's loading card — after that,
  // the previous lessons stay up while a not-yet-cached month arrives.
  const [lessonsLoadedOnce, setLessonsLoadedOnce] = useState(false);

  useEffect(() => {
    if (!lessonsReady) return;
    setLessons(lessonMonthQueries.flatMap((q) => q.data ?? []));
    setLessonsLoadedOnce(true);
  }, [lessonsSignature, lessonsReady]);

  useEffect(() => {
    if (!coachId) return;
    for (const delta of [-2, 2]) {
      queryClient.prefetchQuery(lessonMonthQuery(coachId, shiftMonth(visibleMonth, delta)));
    }
  }, [coachId, visibleMonth]);
  useEffect(() => { if (!coachId && !identityLoading) window.location.href = "/login"; }, [coachId, identityLoading]);

  // Same query key/shape as the Group Classes page (More > Group Classes) —
  // lets "Make Group" here attach a session to an existing class instead of
  // always minting a new one.
  const { data: groupClassesData } = useQuery({
    queryKey: ["group-lessons", coachId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("group_lessons")
        .select("*, group_lesson_students(student_id, students(student_name))")
        .eq("coach_id", coachId)
        .eq("active", true)
        .order("start_date", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!coachId,
  });
  const groupClasses = groupClassesData ?? [];

  const { data: eventsData } = useQuery({
    queryKey: ["events", coachId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("events")
        .select("*")
        .eq("coach_id", coachId)
        .order("start_date", { ascending: true });
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!coachId,
  });

  useEffect(() => { if (eventsData) setEvents(eventsData); }, [eventsData]);

  const { data: reminderSettingsData } = useQuery({
    queryKey: ["lesson-reminder-settings", coachId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("coaches")
        .select("lesson_reminders_enabled, lesson_reminder_offsets, invoice_timezone")
        .eq("id", coachId)
        .single();
      if (error) throw error;
      return data;
    },
    enabled: !!coachId,
  });

  useEffect(() => {
    if (!reminderSettingsData) return;
    setRemindersEnabled(!!reminderSettingsData.lesson_reminders_enabled);
    setReminderOffsets(reminderSettingsData.lesson_reminder_offsets ?? []);
  }, [reminderSettingsData]);

  const { data: reminderStudentsData } = useQuery({
    queryKey: ["reminder-students", coachId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("coach_students")
        .select("lesson_reminders_enabled, students(id, student_name, active)")
        .eq("coach_id", coachId);
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!coachId,
  });

  const reminderStudentOptions = (reminderStudentsData ?? [])
    .filter((link: any) => link.students?.active !== false)
    .map((link: any) => ({
      id: link.students?.id,
      name: link.students?.student_name || "Unnamed student",
      enabled: !!link.lesson_reminders_enabled,
    }))
    .filter((s: any) => !!s.id);

  useEffect(() => {
    setSelectedReminderStudentIds(
      reminderStudentOptions.filter((s: any) => s.enabled).map((s: any) => s.id)
    );
    // Only re-sync from the server once the data actually arrives — not on
    // every render, or toggling a checkbox would get clobbered back to the
    // saved state before the coach hits Save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reminderStudentsData]);

  function toggleReminderOffset(minutes: number) {
    setReminderOffsets((prev) =>
      prev.includes(minutes) ? prev.filter((m) => m !== minutes) : [...prev, minutes].sort((a, b) => a - b)
    );
  }

  function toggleReminderStudent(studentId: string) {
    setSelectedReminderStudentIds((prev) =>
      prev.includes(studentId) ? prev.filter((id) => id !== studentId) : [...prev, studentId]
    );
  }

  async function handleSaveReminderSettings(e: any) {
    e.preventDefault();
    if (!coachId || savingReminderSettings) return;

    setSavingReminderSettings(true);

    const { error: coachError } = await supabase
      .from("coaches")
      .update({
        lesson_reminders_enabled: remindersEnabled,
        lesson_reminder_offsets: reminderOffsets,
      })
      .eq("id", coachId);

    if (coachError) {
      console.log("Save lesson reminder settings error:", coachError);
      showError("save reminder settings", coachError);
      setSavingReminderSettings(false);
      return;
    }

    // Two-step set rather than a per-row conditional update: clear
    // everyone for this coach, then turn it back on only for the students
    // currently checked. Every enabled student follows the coach-wide
    // offsets above — there's no per-student timing override.
    const { error: clearError } = await supabase
      .from("coach_students")
      .update({ lesson_reminders_enabled: false })
      .eq("coach_id", coachId);

    if (clearError) {
      console.log("Clear reminder students error:", clearError);
      showError("save reminder settings", clearError);
      setSavingReminderSettings(false);
      return;
    }

    if (selectedReminderStudentIds.length > 0) {
      const { error: enableError } = await supabase
        .from("coach_students")
        .update({ lesson_reminders_enabled: true })
        .eq("coach_id", coachId)
        .in("student_id", selectedReminderStudentIds);

      if (enableError) {
        console.log("Enable reminder students error:", enableError);
        showError("save reminder settings", enableError);
        setSavingReminderSettings(false);
        return;
      }
    }

    setSavingReminderSettings(false);
    queryClient.invalidateQueries({ queryKey: ["lesson-reminder-settings", coachId] });
    queryClient.invalidateQueries({ queryKey: ["reminder-students", coachId] });
    setShowReminderSettings(false);
  }

  // Gate on the data actually being present, not just `isLoading` — react-query
  // reports `isLoading: false` while the query is still `enabled: false` (i.e.
  // before coachId resolves), which would otherwise let the list render empty
  // before lessons actually arrive.
  const loading = identityLoading || !coachId || !lessonsLoadedOnce;

  // First-visit walkthrough (components/PageTour, lib/tours.ts).
  const lessonsTour = useFirstVisitTour("lessons", !loading);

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

  // Resolves true only when the group lesson was actually saved, so the
  // caller keeps the form open (with the coach's input) on any failure.
  async function handleCreateGroupLesson(): Promise<boolean> {
    if (!coachId) return false;

    if (groupStudents.length === 0) {
      showWarning("Please add at least one student.");
      return false;
    }
    if (!hourlyRate) {
      showWarning("Please enter a rate.");
      return false;
    }
    if (isRecurring) {
      if (recurringDays.length === 0) { showWarning("Please select at least one day."); return false; }
      if (!recurringEndDate) { showWarning("Please select an end date."); return false; }
      if (recurringEndDate <= lessonDate) { showWarning("End date must be after start date."); return false; }
    }

    const { ids: resolvedStudentIds, error: studentError } = await resolveStudentIds(coachId, groupStudents);
    if (studentError || !resolvedStudentIds) {
      showError("save the group lesson", studentError);
      return false;
    }

    let groupLessonId = selectedGroupClassId;

    if (selectedGroupClassId === "new") {
      const groupPayload = {
        coach_id: coachId,
        title: lessonType || null,
        start_time: startTime,
        duration_minutes: Number(durationMinutes),
        lesson_type: lessonType || null,
        billing_mode: billingMode,
        rate_amount: Number(hourlyRate),
        frequency: isRecurring ? recurringFrequency : "once",
        days_of_week: isRecurring ? recurringDays : [],
        start_date: lessonDate,
        end_date: isRecurring ? recurringEndDate : null,
        notes: notes || null,
        active: true,
        updated_at: new Date().toISOString(),
      };

      const { data: newGroup, error: groupError } = await supabase
        .from("group_lessons")
        .insert(groupPayload)
        .select()
        .single();

      if (groupError || !newGroup) {
        console.log("Group lesson create error:", groupError);
        showError("save the group lesson", groupError);
        return false;
      }

      groupLessonId = newGroup.id;

      const rosterRows = resolvedStudentIds.map((studentId) => ({
        group_lesson_id: groupLessonId,
        student_id: studentId,
      }));
      const { error: rosterError } = await supabase.from("group_lesson_students").insert(rosterRows);
      if (rosterError) { console.log("Group roster insert error:", rosterError); showError("save the group lesson", rosterError); }
    } else {
      // Attaching a one-off session to an existing Group Class instead of
      // minting a new one — but if the coach added someone new for today,
      // fold them into that class's persistent roster too, so the two views
      // (this page and More > Group Classes) stay in sync.
      const existingGroup = groupClasses.find((g: any) => g.id === selectedGroupClassId);
      const existingRosterIds = new Set(
        (existingGroup?.group_lesson_students || []).map((gs: any) => gs.student_id)
      );
      const newRosterIds = resolvedStudentIds.filter((id) => !existingRosterIds.has(id));

      if (newRosterIds.length > 0) {
        const newRosterRows = newRosterIds.map((studentId) => ({
          group_lesson_id: groupLessonId,
          student_id: studentId,
        }));
        const { error: rosterError } = await supabase.from("group_lesson_students").insert(newRosterRows);
        if (rosterError) { console.log("Group roster update error:", rosterError); showError("save the group lesson", rosterError); }
        else queryClient.invalidateQueries({ queryKey: ["group-lessons", coachId] });
      }
    }

    const occurrences = isRecurring
      ? generateOccurrences(lessonDate, recurringEndDate, recurringFrequency, recurringDays)
      : [lessonDate];

    const studentCount = resolvedStudentIds.length;
    // The rate entered is always an hourly rate — the lesson's total is
    // that rate scaled to the actual duration, and "split total" divides
    // THAT total across students, not the raw hourly figure.
    const lessonTotal = Number(hourlyRate) * (Number(durationMinutes) / 60);
    const perStudentRate =
      billingMode === "split_total"
        ? Number((lessonTotal / studentCount).toFixed(2))
        : lessonTotal;

    const lessonRows = occurrences.flatMap((date) =>
      resolvedStudentIds.map((studentId) => ({
        coach_id: coachId,
        student_id: studentId,
        lesson_date: date,
        start_time: startTime,
        duration_minutes: Number(durationMinutes),
        lesson_type: lessonType || null,
        hourly_rate: billingMode === "per_student" ? Number(hourlyRate) : null,
        rate: perStudentRate,
        billing_status: "unbilled",
        notes: notes || null,
        is_recurring: isRecurring,
        group_lesson_id: groupLessonId,
      }))
    );

    const { data: insertedLessons, error: lessonsError } = await supabase
      .from("lessons").insert(lessonRows).select("id");
    if (lessonsError) {
      console.log("Group lessons insert error:", lessonsError);
      showError("save the group lesson", lessonsError);
      return false;
    }

    syncToGoogle("lesson", (insertedLessons || []).map((l: any) => l.id));

    queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
    queryClient.invalidateQueries({ queryKey: ["coach-students", coachId] });
    queryClient.invalidateQueries({ queryKey: ["students", coachId] });
    queryClient.invalidateQueries({ queryKey: ["group-lessons", coachId] });
    return true;
  }

  async function handleCreateLesson(e: any) {
    e.preventDefault();

    if (isSaving) return;
    setIsSaving(true);

    try {

      if (!coachId) return;

      if (isGroup) {
        if (!(await handleCreateGroupLesson())) return;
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
    setIsVideo(false);
        setRecurringFrequency("weekly");
        setRecurringDays([]);
        setRecurringEndDate("");
        setIsGroup(false);
        setGroupStudents([]);
        setGroupStudentInput("");
        setBillingMode("per_student");
        setSelectedGroupClassId("new");
        setShowAddLesson(false);
        return;
      }

      const cleanStudentName = studentName.trim();

      if (!cleanStudentName) {
        showWarning("Please enter a student name.");
        return;
      }

      const { id: finalStudentId, created: createdStudent, error: studentError } =
        await findOrCreateStudentId(coachId, cleanStudentName, selectedStudentId);
      if (studentError || !finalStudentId) {
        showError("save the lesson", studentError);
        return;
      }
      if (createdStudent) {
        queryClient.invalidateQueries({ queryKey: ["students", coachId] });
        queryClient.invalidateQueries({ queryKey: ["coach-students", coachId] });
      }

      let videoRoomId: string | null = null;
      if (isVideo) {
        try {
          videoRoomId = await makeVideoRoom(cleanStudentName, finalStudentId, lessonType);
        } catch (error) {
          showError("set up the video lesson", error);
          return;
        }
      }
      // Only sent for video lessons (the column comes with video_lessons_scheduled.sql).
      const videoFields: { virtual_room_id?: string } = videoRoomId ? { virtual_room_id: videoRoomId } : {};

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
          ...videoFields,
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
            ...videoFields,
          }));
          const { data: insertedLessons, error: lessonError } = await supabase
            .from("lessons").insert(lessonRows).select("id");
          if (lessonError) { console.log("Recurring lesson insert error:", lessonError); showError("save the lesson", lessonError); }
          else {
            syncToGoogle("lesson", (insertedLessons || []).map((l: any) => l.id));
            if (videoRoomId) void inviteToVideoLesson(videoRoomId);
          }
        }

        queryClient.invalidateQueries({ queryKey: ["recurring-lessons", coachId] });
        queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
      } else {
        const calculatedRate =
          Number(hourlyRate) * (Number(durationMinutes) / 60);

        const { data: lessonData, error: lessonError } = await supabase
          .from("lessons")
          .insert({
            coach_id: coachId,
            student_id: finalStudentId,
            lesson_date: lessonDate,
            start_time: noSetTime ? null : startTime,
            duration_minutes: Number(durationMinutes),
            lesson_type: lessonType || null,
            hourly_rate: Number(hourlyRate),
            rate: calculatedRate,
            notes: notes || null,
            billing_status: "unbilled",
            ...videoFields,
          })
          .select(`
            *,
            students (
              student_name
            )
          `)
          .single();

        if (lessonError) {
          console.log("Lesson create error:", lessonError);
          showError("save the lesson", lessonError);
          return;
        }

        setLessons((prev) => [...prev, lessonData]);
        syncToGoogle("lesson", [lessonData.id]);
        if (videoRoomId) void inviteToVideoLesson(videoRoomId);
        queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
      }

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
    setIsVideo(false);
      setRecurringFrequency("weekly");
      setRecurringDays([]);
      setRecurringEndDate("");
      setShowAddLesson(false);

    } finally {
      setIsSaving(false)
    }

  }


  function formatMoney(amount: any) {
    return Number(amount || 0).toLocaleString("en-US", {
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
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

  async function openEditLesson(lesson: any) {
    setEditingLesson(lesson);
    setStudentName(lesson.students?.student_name || lesson.student_name || "");
    setLessonDate(lesson.lesson_date || "");
    setStartTime(lesson.start_time?.slice(0, 5) || "");
    setNoSetTime(!lesson.start_time && !lesson.is_recurring && !lesson.group_lesson_id);
    setDurationMinutes(String(lesson.duration_minutes || "30"));
    setLessonType(lesson.lesson_type || "");
    setHourlyRate(String(lesson.hourly_rate || ""));
    setNotes(lesson.notes || "");
    setBillingStatus(lesson.billing_status || "unbilled");
    setIsVideo(!!lesson.virtual_room_id);
    setEditSeriesMode(false);
    setSeriesData(null);
    setSeriesDays([]);
    setSeriesEndDate("");
    setSeriesFrequency("weekly");

    if (lesson.is_recurring && lesson.recurring_series_id) {
      const { data: series } = await supabase
        .from("recurring_lessons")
        .select("*")
        .eq("id", lesson.recurring_series_id)
        .single();
      // A stopped series (More > Recurring Lessons) can't be edited as a
      // whole any more: its old lessons edit one at a time.
      if (series && series.active !== false) {
        setSeriesData(series);
        setSeriesFrequency(series.frequency || "weekly");
        setSeriesDays(series.days_of_week || []);
        setSeriesEndDate(series.end_date || "");
      }
    }

    setShowEditLesson(true);
  }

  function closeEditLesson() {
    setShowEditLesson(false);
    setEditingLesson(null);
    setStudentName("");
    setLessonDate("");
    setStartTime("");
    setNoSetTime(false);
    setDurationMinutes(String(settings.defaultLessonDuration));
    setLessonType("");
    setHourlyRate("");
    setNotes("");
    setBillingStatus("unbilled");
    setEditSeriesMode(false);
    setSeriesData(null);
    setSeriesDays([]);
    setSeriesEndDate("");
    setSeriesFrequency("weekly");
    setIsRecurring(false);
    setIsVideo(false);
    setRecurringFrequency("weekly");
    setRecurringDays([]);
    setRecurringEndDate("");
  }

  function openEditGroupSession(members: any[]) {
    const first = members[0];
    setEditingGroupMembers(members);
    setEditGroupStudents(
      members.map((lesson) => ({
        id: lesson.student_id,
        name: lesson.students?.student_name || lesson.student_name || "Student",
      }))
    );
    setEditGroupStudentInput("");
    setEditGroupDate(first.lesson_date || "");
    setEditGroupStartTime(first.start_time?.slice(0, 5) || "");
    setEditGroupDuration(String(first.duration_minutes || "30"));
    setEditGroupLessonType(first.lesson_type || "");

    // hourly_rate is only stored for per_student mode (split_total stores
    // null there — see handleCreateGroupLesson) — reconstruct the hourly
    // total the coach originally typed from the per-student `rate` and the
    // group's size at the time, so re-saving without changes doesn't shift
    // everyone's total.
    const isPerStudent = first.hourly_rate != null;
    const durationHours = Number(first.duration_minutes || 0) / 60;
    const impliedRate = isPerStudent
      ? Number(first.hourly_rate)
      : durationHours > 0
      ? Number(((Number(first.rate || 0) * members.length) / durationHours).toFixed(2))
      : Number(first.rate || 0);

    setEditGroupBillingMode(isPerStudent ? "per_student" : "split_total");
    setEditGroupRate(String(impliedRate || ""));
    setEditGroupNotes(first.notes || "");
    setShowEditGroupLesson(true);
  }

  function closeEditGroupLesson() {
    setShowEditGroupLesson(false);
    setEditingGroupMembers(null);
    setEditGroupStudents([]);
    setEditGroupStudentInput("");
    setEditGroupDate("");
    setEditGroupStartTime("");
    setEditGroupDuration("");
    setEditGroupLessonType("");
    setEditGroupBillingMode("per_student");
    setEditGroupRate("");
    setEditGroupNotes("");
  }

  function addEditGroupStudent(entry: { id: string | null; name: string }) {
    const cleanName = entry.name.trim();
    if (!cleanName) return;
    if (editGroupStudents.some((s) => s.name.toLowerCase() === cleanName.toLowerCase())) return;
    setEditGroupStudents((prev) => [...prev, { id: entry.id, name: cleanName }]);
    setEditGroupStudentInput("");
  }

  function removeEditGroupStudent(name: string) {
    setEditGroupStudents((prev) => prev.filter((s) => s.name !== name));
  }

  async function handleUpdateLesson(e: any) {
    e.preventDefault();
    if (isSaving) return;
    setIsSaving(true);

    try {
      if (!editingLesson || !coachId) return;

      // ── Series edit mode ──
      if (editSeriesMode && seriesData) {
        if (seriesDays.length === 0) { showWarning("Please select at least one day."); return; }
        if (!seriesEndDate) { showWarning("Please select an end date."); return; }

        // Video lesson switched on or off for the whole series.
        const seriesRoom: string | null = seriesData.virtual_room_id ?? null;
        let nextSeriesRoom = isVideo ? seriesRoom : null;
        if (isVideo && !seriesRoom) {
          try {
            nextSeriesRoom = await makeVideoRoom(studentName, editingLesson.student_id, lessonType);
          } catch (error) {
            showError("set up the video lesson", error);
            return;
          }
        }
        const seriesVideoChanged = nextSeriesRoom !== seriesRoom;

        const seriesPayload = {
          ...(seriesVideoChanged ? { virtual_room_id: nextSeriesRoom } : {}),
          title: lessonType.trim() || null,
          start_time: startTime,
          duration_minutes: Number(durationMinutes),
          hourly_rate: hourlyRate ? Number(hourlyRate) : null,
          frequency: seriesFrequency,
          days_of_week: seriesDays,
          end_date: seriesEndDate,
          notes: notes || null,
          updated_at: new Date().toISOString(),
        };

        const { error: seriesUpdateError } = await supabase.from("recurring_lessons").update(seriesPayload).eq("id", seriesData.id).eq("coach_id", coachId);
        if (seriesUpdateError) { showError("update the series", seriesUpdateError); return; }

        // Same rebuild as More > Recurring Lessons: only the series' own
        // upcoming unbilled lessons are replaced; moved or invoiced ones stay.
        const { error: seriesLessonsError, changedIds } = await writeSeriesLessons({
          coachId,
          seriesId: seriesData.id,
          series: { ...seriesData, ...seriesPayload },
          before: seriesData,
          from: todayString(),
        });
        syncToGoogle("lesson", changedIds);
        if (!seriesLessonsError && seriesVideoChanged) {
          // Upcoming lessons the rebuild kept (moved, invoiced) follow too.
          const { error: videoError } = await supabase
            .from("lessons")
            .update({ virtual_room_id: nextSeriesRoom })
            .eq("coach_id", coachId)
            .eq("recurring_series_id", seriesData.id)
            .gte("lesson_date", todayString());
          if (videoError) showError("update the video lessons", videoError);
          else if (nextSeriesRoom) void inviteToVideoLesson(nextSeriesRoom);
        }
        if (seriesLessonsError) {
          queryClient.invalidateQueries({ queryKey: ["recurring-lessons", coachId] });
          queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
          showError("update the series", seriesLessonsError);
          return;
        }

        queryClient.invalidateQueries({ queryKey: ["recurring-lessons", coachId] });
        queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
        closeEditLesson();
        return;
      }

      // Video lesson switched on (a new room) or off for this lesson / new series.
      const lessonRoom: string | null = editingLesson.virtual_room_id ?? null;
      let nextLessonRoom = isVideo ? lessonRoom : null;
      if (isVideo && !lessonRoom) {
        try {
          nextLessonRoom = await makeVideoRoom(studentName, editingLesson.student_id, lessonType);
        } catch (error) {
          showError("set up the video lesson", error);
          return;
        }
      }
      const editVideoFields: { virtual_room_id?: string | null } =
        nextLessonRoom !== lessonRoom || nextLessonRoom ? { virtual_room_id: nextLessonRoom } : {};

      // ── Convert to recurring ──
      if (isRecurring && !editingLesson.is_recurring) {
        if (recurringDays.length === 0) { showWarning("Please select at least one day."); return; }
        if (!recurringEndDate) { showWarning("Please select an end date."); return; }
        if (recurringEndDate <= lessonDate) { showWarning("End date must be after the lesson date."); return; }

        const seriesPayload = {
          coach_id: coachId,
          student_id: editingLesson.student_id,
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
          ...editVideoFields,
        };

        const { data: newSeries, error: seriesError } = await supabase
          .from("recurring_lessons").insert(seriesPayload).select().single();
        if (seriesError || !newSeries) { console.log("Series create error:", seriesError); showError("make the lesson recurring", seriesError); return; }

        const calculatedRate = hourlyRate ? Number(hourlyRate) * (Number(durationMinutes) / 60) : 0;

        // Update the current lesson to be part of the series
        await supabase.from("lessons").update({
          lesson_date: lessonDate,
          start_time: startTime,
          duration_minutes: Number(durationMinutes),
          lesson_type: lessonType || null,
          hourly_rate: hourlyRate ? Number(hourlyRate) : null,
          rate: calculatedRate,
          notes: notes || null,
          billing_status: billingStatus,
          is_recurring: true,
          recurring_series_id: newSeries.id,
          recurring_occurrence_date: lessonDate,
          ...editVideoFields,
        }).eq("id", editingLesson.id).eq("coach_id", coachId);

        // Insert remaining occurrences (skip current lesson's date)
        const occurrences = generateOccurrences(lessonDate, recurringEndDate, recurringFrequency, recurringDays)
          .filter((d) => d !== lessonDate);

        const pushIds = [editingLesson.id];
        if (occurrences.length > 0) {
          const lessonRows = occurrences.map((date) => ({
            coach_id: coachId,
            student_id: editingLesson.student_id,
            lesson_date: date,
            start_time: startTime,
            duration_minutes: Number(durationMinutes),
            lesson_type: lessonType || null,
            hourly_rate: hourlyRate ? Number(hourlyRate) : null,
            rate: calculatedRate,
            billing_status: "unbilled",
            notes: notes || null,
            is_recurring: true,
            recurring_series_id: newSeries.id,
            recurring_occurrence_date: date,
            ...editVideoFields,
          }));
          const { data: insertedLessons, error: occurrencesError } = await supabase.from("lessons").insert(lessonRows).select("id");
          if (occurrencesError) showError("make the lesson recurring", occurrencesError);
          pushIds.push(...(insertedLessons || []).map((l: any) => l.id));
        }
        syncToGoogle("lesson", pushIds);
        if (nextLessonRoom) void inviteToVideoLesson(nextLessonRoom);

        queryClient.invalidateQueries({ queryKey: ["recurring-lessons", coachId] });
        queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
        closeEditLesson();
        return;
      }

      // ── Single lesson edit mode ──
      const calculatedRate = Number(hourlyRate) * (Number(durationMinutes) / 60);

      const { data, error } = await supabase
        .from("lessons")
        .update({
          lesson_date: lessonDate,
          start_time: noSetTime ? null : startTime,
          duration_minutes: Number(durationMinutes),
          lesson_type: lessonType || null,
          hourly_rate: Number(hourlyRate),
          rate: calculatedRate,
          notes: notes || null,
          billing_status: billingStatus,
          ...(nextLessonRoom !== lessonRoom ? { virtual_room_id: nextLessonRoom } : {}),
        })
        .eq("id", editingLesson.id)
        .eq("coach_id", coachId)
        .select("*, students(student_name)")
        .single();

      if (error) {
        console.log("Update lesson error:", error);
        showError("update the lesson", error);
        return;
      }

      setLessons((prev) => prev.map((lesson) => (lesson.id === editingLesson.id ? data : lesson)));
      syncToGoogle("lesson", [data.id]);
      if (nextLessonRoom && nextLessonRoom !== lessonRoom) void inviteToVideoLesson(nextLessonRoom);
      queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
      const invoiceSyncError = await syncInvoiceStatusFromLesson(editingLesson.id);
      if (invoiceSyncError) showError("update the related invoice", invoiceSyncError);
      closeEditLesson();

    } finally {
      setIsSaving(false);
    }
  }

  async function handleDeleteLesson(lessonId: string) {

    if (isDeleting) return; 
    setIsDeleting(true);

    try {

      // Read before deleting: a recurring lesson's date is remembered on its
      // series, so editing the series later doesn't bring it back.
      const seriesSlot = await seriesSlotOf(lessonId);
      const invoiceCleanupError = await cleanupInvoicesAfterLessonDelete(lessonId, coachId);

      if (invoiceCleanupError) showError("update the related invoice", invoiceCleanupError);

      const { error } = await supabase
        .from("lessons")
        .delete()
        .eq("id", lessonId)
        .eq("coach_id", coachId);

      if (error) {
        console.log("Delete lesson error:", error);
        showError("delete the lesson", error);
        return;
      }

      await rememberSkippedDate(coachId, seriesSlot);
      if (seriesSlot) queryClient.invalidateQueries({ queryKey: ["recurring-lessons", coachId] });

      setLessons((prev) => prev.filter((lesson) => lesson.id !== lessonId));
      syncToGoogle("lesson", [lessonId]);
      queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
      setShowEditLesson(false);

    } finally {
      setIsDeleting(false)
    }

  }

  // Deletes every per-student lesson row for one group session (the members
  // already scoped to a single day by buildLessonDisplayGroups) — not the
  // group_lessons series definition, since that's shared with any other
  // occurrence dates of the same recurring group class.
  async function handleDeleteGroupSession(members: any[]) {
    if (isDeletingGroupSession) return;
    setIsDeletingGroupSession(true);

    try {
      const lessonIds = members.map((lesson) => lesson.id);

      for (const lessonId of lessonIds) {
        const invoiceCleanupError = await cleanupInvoicesAfterLessonDelete(lessonId, coachId);
        if (invoiceCleanupError) showError("update the related invoice", invoiceCleanupError);
      }

      const { error } = await supabase
        .from("lessons")
        .delete()
        .in("id", lessonIds)
        .eq("coach_id", coachId);

      if (error) {
        console.log("Delete group session error:", error);
        showError("delete the group session", error);
        return;
      }

      setLessons((prev) => prev.filter((lesson) => !lessonIds.includes(lesson.id)));
      syncToGoogle("lesson", lessonIds);
      queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
      setGroupSessionToDelete(null);

    } finally {
      setIsDeletingGroupSession(false);
    }
  }

  // Edits a whole group session at once: add/remove members, change the
  // rate or billing mode, move the date/time — instead of only ever
  // touching the first student's lesson row. Members who stay get their
  // row updated, dropped members get their row deleted (with the usual
  // invoice cleanup), and newly added members get a fresh row inserted —
  // all sharing the session's existing group_lesson_id so it keeps reading
  // as one group instead of forking into a second one.
  async function handleUpdateGroupSession(e: any) {
    e.preventDefault();
    if (isSavingGroupEdit || !editingGroupMembers || !coachId) return;

    if (editGroupStudents.length === 0) {
      showWarning("Please add at least one student.");
      return;
    }
    if (!editGroupRate) {
      showWarning("Please enter a rate.");
      return;
    }

    setIsSavingGroupEdit(true);

    try {
      const groupLessonId = editingGroupMembers[0].group_lesson_id;

      const { ids: resolvedStudentIds, error: studentError } = await resolveStudentIds(coachId, editGroupStudents);
      if (studentError || !resolvedStudentIds) {
        showError("update the group session", studentError);
        return;
      }

      const finalIdSet = new Set(resolvedStudentIds);
      const originalByStudentId = new Map(
        editingGroupMembers.map((m: any) => [m.student_id, m])
      );

      const toRemove = editingGroupMembers.filter((m: any) => !finalIdSet.has(m.student_id));
      const toKeep = editingGroupMembers.filter((m: any) => finalIdSet.has(m.student_id));
      const toAddIds = resolvedStudentIds.filter((id) => !originalByStudentId.has(id));

      const studentCount = resolvedStudentIds.length;
      const lessonTotal = Number(editGroupRate) * (Number(editGroupDuration) / 60);
      const perStudentRate =
        editGroupBillingMode === "split_total"
          ? Number((lessonTotal / studentCount).toFixed(2))
          : lessonTotal;
      const hourlyRateField = editGroupBillingMode === "per_student" ? Number(editGroupRate) : null;

      for (const member of toRemove) {
        const invoiceCleanupError = await cleanupInvoicesAfterLessonDelete(member.id, coachId);
        if (invoiceCleanupError) showError("update the related invoice", invoiceCleanupError);
      }

      if (toRemove.length > 0) {
        const { error: removeError } = await supabase
          .from("lessons")
          .delete()
          .in("id", toRemove.map((m: any) => m.id))
          .eq("coach_id", coachId);
        if (removeError) { console.log("Remove group member error:", removeError); showError("update the group session", removeError); }
      }

      if (toKeep.length > 0) {
        const { error: updateError } = await supabase
          .from("lessons")
          .update({
            lesson_date: editGroupDate,
            start_time: editGroupStartTime,
            duration_minutes: Number(editGroupDuration),
            lesson_type: editGroupLessonType || null,
            hourly_rate: hourlyRateField,
            rate: perStudentRate,
            notes: editGroupNotes || null,
          })
          .in("id", toKeep.map((m: any) => m.id))
          .eq("coach_id", coachId);
        if (updateError) { console.log("Update group members error:", updateError); showError("update the group session", updateError); }
      }

      let insertedIds: string[] = [];
      if (toAddIds.length > 0) {
        const newRows = toAddIds.map((studentId) => ({
          coach_id: coachId,
          student_id: studentId,
          lesson_date: editGroupDate,
          start_time: editGroupStartTime,
          duration_minutes: Number(editGroupDuration),
          lesson_type: editGroupLessonType || null,
          hourly_rate: hourlyRateField,
          rate: perStudentRate,
          billing_status: "unbilled",
          notes: editGroupNotes || null,
          is_recurring: false,
          group_lesson_id: groupLessonId,
        }));

        const { data: insertedLessons, error: insertError } = await supabase
          .from("lessons").insert(newRows).select("id");

        if (insertError) {
          console.log("Add group member error:", insertError);
          showError("update the group session", insertError);
        } else {
          insertedIds = (insertedLessons || []).map((l: any) => l.id);
        }

        // Fold newly added members into the Group Class's persistent roster
        // (More > Group Classes) too, not just this one occurrence.
        const rosterRows = toAddIds.map((studentId) => ({
          group_lesson_id: groupLessonId,
          student_id: studentId,
        }));
        const { error: rosterError } = await supabase.from("group_lesson_students").insert(rosterRows);
        if (rosterError) { console.log("Group roster update error:", rosterError); showError("update the group session", rosterError); }
      }

      // Keep the Group Class definition's rate/billing/title in sync so the
      // More section reflects what was actually just charged — but leave its
      // start_time/duration/recurrence untouched, since this edit is scoped
      // to one occurrence, not "the whole series moved to a new time."
      if (groupLessonId) {
        const { error: classUpdateError } = await supabase
          .from("group_lessons")
          .update({
            title: editGroupLessonType || null,
            lesson_type: editGroupLessonType || null,
            billing_mode: editGroupBillingMode,
            rate_amount: Number(editGroupRate),
            updated_at: new Date().toISOString(),
          })
          .eq("id", groupLessonId)
          .eq("coach_id", coachId);
        if (classUpdateError) { console.log("Group class update error:", classUpdateError); showError("update the group session", classUpdateError); }
      }

      syncToGoogle("lesson", [
        ...toKeep.map((m: any) => m.id),
        ...insertedIds,
        ...toRemove.map((m: any) => m.id),
      ]);

      queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
      queryClient.invalidateQueries({ queryKey: ["coach-students", coachId] });
      queryClient.invalidateQueries({ queryKey: ["students", coachId] });
      queryClient.invalidateQueries({ queryKey: ["group-lessons", coachId] });

      closeEditGroupLesson();

    } finally {
      setIsSavingGroupEdit(false);
    }
  }

  async function handleDeleteSeries() {
    if (isDeletingSeries || !seriesData || !coachId) return;
    setIsDeletingSeries(true);
    try {
      const { error, changedIds } = await stopSeries(coachId, seriesData.id);
      syncToGoogle("lesson", changedIds);
      if (error) {
        queryClient.invalidateQueries({ queryKey: ["recurring-lessons", coachId] });
        queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
        showError("delete the series", error);
        return;
      }
      queryClient.invalidateQueries({ queryKey: ["recurring-lessons", coachId] });
      queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
      setShowDeleteSeriesModal(false);
      closeEditLesson();
    } finally {
      setIsDeletingSeries(false);
    }
  }

  async function quickUpdateStatus(lesson: any) {
    if (statusUpdatingId === lesson.id) return;
    const cycle: Record<string, string> = {
      unbilled: "billed",
      billed: "paid",
      paid: "unbilled",
    };
    const next = cycle[lesson.billing_status || "unbilled"] || "unbilled";
    setStatusUpdatingId(lesson.id);
    const { data, error } = await supabase
      .from("lessons")
      .update({ billing_status: next })
      .eq("id", lesson.id)
      .eq("coach_id", coachId)
      .select("*, students(student_name)")
      .single();
    if (!error && data) {
      setLessons((prev) => prev.map((l) => (l.id === lesson.id ? data : l)));
      queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
      const invoiceSyncError = await syncInvoiceStatusFromLesson(lesson.id);
      if (invoiceSyncError) showError("update the related invoice", invoiceSyncError);
    }
    setStatusUpdatingId(null);
  }

  async function pullDefaultRate() {
    if (!coachId) return;

    const { data, error } = await supabase
      .from("coaches")
      .select("default_hourly_rate, custom_rates")
      .eq("id", coachId)
      .single();

    if (error) {
      console.log("Default rate fetch error:", error);
      setHourlyRate("");
    } else {
      setHourlyRate(
        data?.default_hourly_rate
          ? String(data.default_hourly_rate)
          : ""
      );
    }

    const options = [];

    if (data?.default_hourly_rate) {
      options.push({
        name: "Default",
        amount: Number(data.default_hourly_rate),
      });
    }

    if (Array.isArray(data?.custom_rates)) {
      options.push(...data.custom_rates);
    }

    setRateOptions(options);

    setDurationMinutes(String(settings.defaultLessonDuration));
    setShowAddLesson(true);
  }

  const studentMatches =
    studentName.trim().length > 0
      ? coachStudents.filter((link: any) =>
          link.students?.student_name
            ?.toLowerCase()
            .includes(studentName.trim().toLowerCase())
        )
      : [];

  const groupStudentMatches =
    groupStudentInput.trim().length > 0
      ? coachStudents.filter(
          (link: any) =>
            link.students?.student_name
              ?.toLowerCase()
              .includes(groupStudentInput.trim().toLowerCase()) &&
            !groupStudents.some((s) => s.id === link.student_id)
        )
      : [];

  const editGroupStudentMatches =
    editGroupStudentInput.trim().length > 0
      ? coachStudents.filter(
          (link: any) =>
            link.students?.student_name
              ?.toLowerCase()
              .includes(editGroupStudentInput.trim().toLowerCase()) &&
            !editGroupStudents.some((s) => s.id === link.student_id)
        )
      : [];

  function addGroupStudent(entry: { id: string | null; name: string }) {
    const cleanName = entry.name.trim();
    if (!cleanName) return;
    if (groupStudents.some((s) => s.name.toLowerCase() === cleanName.toLowerCase())) return;
    setGroupStudents((prev) => [...prev, { id: entry.id, name: cleanName }]);
    setGroupStudentInput("");
  }

  function removeGroupStudent(name: string) {
    setGroupStudents((prev) => prev.filter((s) => s.name !== name));
  }

  function handleToggleGroup() {
    if (isGroup) {
      setGroupStudents([]);
      setGroupStudentInput("");
      setBillingMode("per_student");
      setSelectedGroupClassId("new");
    }
    setIsGroup((prev) => !prev);
  }

  function selectGroupClass(groupId: string) {
    setSelectedGroupClassId(groupId);

    if (groupId === "new") {
      setGroupStudents([]);
      return;
    }

    const group = groupClasses.find((g: any) => g.id === groupId);
    if (!group) return;

    setGroupStudents(
      (group.group_lesson_students || []).map((gs: any) => ({
        id: gs.student_id,
        name: gs.students?.student_name || "Student",
      }))
    );
    setLessonType(group.title || group.lesson_type || "");
    setStartTime(group.start_time || "");
    setDurationMinutes(String(group.duration_minutes || settings.defaultLessonDuration));
    setBillingMode(group.billing_mode || "per_student");
    setHourlyRate(group.rate_amount != null ? String(group.rate_amount) : "");
    setIsRecurring(false);
    setIsVideo(false);
  }

  async function loadCoachStudents() {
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
      console.log("Load students error:", error);
      return;
    }

    setCoachStudents(data || []);
  }

  async function openAddLesson() {
    await pullDefaultRate();
    await loadCoachStudents();
    setShowAddLesson(true);
  }

  function resetEventForm() {
    setEditingEvent(null);
    setEventTitle("");
    setEventStartDate("");
    setEventEndDate("");
    setEventColor(PRESET_EVENT_COLORS[0]);
    setEventNotes("");
  }

  function openAddEvent() {
    resetEventForm();
    setEventStartDate(selectedCalendarDate);
    setEventEndDate(selectedCalendarDate);
    setShowAddEvent(true);
  }

  function openEditEvent(ev: any) {
    setEditingEvent(ev);
    setEventTitle(ev.title);
    setEventStartDate(ev.start_date);
    setEventEndDate(ev.end_date);
    setEventColor(ev.color);
    setEventNotes(ev.notes || "");
    setShowAddEvent(true);
  }

  function closeAddEvent() {
    setShowAddEvent(false);
    resetEventForm();
  }

  async function handleSaveEvent(e: React.FormEvent) {
    e.preventDefault();
    if (!coachId) return;

    if (eventEndDate < eventStartDate) {
      showWarning("End date can't be before the start date.");
      return;
    }

    setIsSavingEvent(true);

    const payload = {
      coach_id: coachId,
      title: eventTitle.trim(),
      start_date: eventStartDate,
      end_date: eventEndDate,
      color: eventColor,
      notes: eventNotes.trim() || null,
    };

    const { data: savedEvent, error } = editingEvent
      ? await supabase.from("events").update(payload).eq("id", editingEvent.id).eq("coach_id", coachId).select("id").single()
      : await supabase.from("events").insert(payload).select("id").single();

    setIsSavingEvent(false);

    if (error) {
      showError("save the event", error);
      return;
    }

    syncToGoogle("event", [savedEvent?.id]);
    queryClient.invalidateQueries({ queryKey: ["events", coachId] });
    closeAddEvent();
  }

  async function handleDeleteEvent() {
    if (!coachId || !editingEvent) return;
    setIsSavingEvent(true);
    const deletedEventId = editingEvent.id;
    const { error } = await supabase
      .from("events")
      .delete()
      .eq("id", deletedEventId)
      .eq("coach_id", coachId);
    setIsSavingEvent(false);

    if (error) {
      showError("delete the event", error);
      return;
    }

    syncToGoogle("event", [deletedEventId]);
    queryClient.invalidateQueries({ queryKey: ["events", coachId] });
    closeAddEvent();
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
    setBillingStatus("unbilled");
    setEditingLesson(null);
    setIsRecurring(false);
    setIsVideo(false);
    setRecurringFrequency("weekly");
    setRecurringDays([]);
    setRecurringEndDate("");
    setSelectedGroupClassId("new");
  }

  function closeAddLesson() {
    setShowAddLesson(false);
    resetLessonForm();
  }

  function getCalendarMonthDays() {
    const selected = new Date(`${selectedCalendarDate}T00:00:00`);

    const year = selected.getFullYear();
    const month = selected.getMonth();

    const firstDayOfMonth = new Date(year, month, 1);
    const startDay = firstDayOfMonth.getDay();

    const calendarStart = new Date(firstDayOfMonth);
    calendarStart.setDate(firstDayOfMonth.getDate() - startDay);

    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(calendarStart);
      date.setDate(calendarStart.getDate() + index);

      const full = getLocalDateString(date);

      return {
        full,
        dayNumber: date.getDate(),
        isCurrentMonth: date.getMonth() === month,
        lessons: lessons.filter((lesson) => lesson.lesson_date === full),
        events: events.filter((ev) => full >= ev.start_date && full <= ev.end_date),
      };
    });
  }

  function changeCalendarMonth(direction: "prev" | "next") {
    const current = new Date(`${selectedCalendarDate}T00:00:00`);
    current.setDate(1);
    current.setMonth(current.getMonth() + (direction === "next" ? 1 : -1));

    setSelectedCalendarDate(getLocalDateString(current));
  }

  function changeCalendarYear(direction: "prev" | "next") {
    const current = new Date(`${selectedCalendarDate}T00:00:00`);
    current.setFullYear(current.getFullYear() + (direction === "next" ? 1 : -1));

    setSelectedCalendarDate(getLocalDateString(current));
  }

const calendarMonthDays = getCalendarMonthDays();

const calendarWeekLabels = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  // "Any time" lessons first, then by time (also right after adding or
  // editing one, before the list is loaded again).
  const selectedCalendarLessons = lessons
    .filter((lesson) => lesson.lesson_date === selectedCalendarDate)
    .sort(compareLessonTimes);

  const selectedCalendarEvents = events.filter(
    (ev) => selectedCalendarDate >= ev.start_date && selectedCalendarDate <= ev.end_date
  );

  // A group lesson is stored as one `lessons` row per student, all sharing
  // group_lesson_id — collapse those back into a single display unit so a
  // group class reads as one connected session instead of N unrelated rows.
  function buildLessonDisplayGroups(lessonsForDay: any[]) {
    const groups: { groupId: string | null; lessons: any[] }[] = [];
    const groupIndexById = new Map<string, number>();

    for (const lesson of lessonsForDay) {
      const groupId = lesson.group_lesson_id;
      if (groupId && groupIndexById.has(groupId)) {
        groups[groupIndexById.get(groupId)!].lessons.push(lesson);
        continue;
      }
      if (groupId) groupIndexById.set(groupId, groups.length);
      groups.push({ groupId: groupId || null, lessons: [lesson] });
    }

    return groups;
  }

  function renderCalendarDetailRow(lesson: any) {
    return (
      <div key={lesson.id} className="calendar-detail-row" style={{ cursor: "pointer" }} onClick={() => setViewingLesson(lesson)}>
        <div className={`calendar-time-icon ${lesson.billing_status || "unbilled"}`}>
          <FaClock />
        </div>

        <div>
          <strong>
            {lesson.virtual_room_id && <FaVideo className="lesson-video-mark" aria-label="Video lesson" />}
            {lesson.students?.student_name || lesson.student_name || "Student"} •{" "}
            {formatTime(lesson.start_time)}
          </strong>
          <span>
            {lesson.duration_minutes} min
            {lesson.lesson_type ? ` • ${lesson.lesson_type}` : ""}
            {" • $"}
            {formatMoney(lesson.rate)}
            {" • "}
            <button
              type="button"
              className={`calendar-billing-label clickable-status ${lesson.billing_status || "unbilled"}`}
              disabled={statusUpdatingId === lesson.id}
              onClick={(e) => { e.stopPropagation(); quickUpdateStatus(lesson); }}
            >
              {statusUpdatingId === lesson.id ? "..." : (lesson.billing_status || "unbilled").charAt(0).toUpperCase() + (lesson.billing_status || "unbilled").slice(1)}
            </button>
          </span>
        </div>

        <button
          type="button"
          className="lesson-edit-btn"
          onClick={(e) => { e.stopPropagation(); openEditLesson(lesson); }}
        >
          <FaEdit />
        </button>
      </div>
    );
  }

  function renderLessonPageRow(lesson: any) {
    return (
      <div key={lesson.id} className="lesson-page-row" style={{ cursor: "pointer" }} onClick={() => setViewingLesson(lesson)}>
        <div className="lesson-page-time">
          <strong>{formatTime(lesson.start_time)}</strong>
          <span>{lesson.duration_minutes} min</span>
        </div>

        <div className="lesson-page-info">
          <strong>
            {lesson.virtual_room_id && <FaVideo className="lesson-video-mark" aria-label="Video lesson" />}
            {lesson.students?.student_name || lesson.student_name || "Student"}
          </strong>
          <span>${formatMoney(lesson.rate)}{lesson.lesson_type ? ` • ${lesson.lesson_type}` : ""}</span>
        </div>

        <button
          type="button"
          className={`lesson-billing-pill ${lesson.billing_status || "unbilled"}`}
          onClick={(e) => { e.stopPropagation(); quickUpdateStatus(lesson); }}
          disabled={statusUpdatingId === lesson.id}
        >
          {statusUpdatingId === lesson.id ? "..." : (lesson.billing_status || "unbilled").charAt(0).toUpperCase() + (lesson.billing_status || "unbilled").slice(1)}
        </button>

        <button
          type="button"
          className="lesson-edit-btn"
          onClick={(e) => { e.stopPropagation(); openEditLesson(lesson); }}
        >
          <FaEdit />
        </button>
      </div>
    );
  }

  function toggleGroupExpanded(groupId: string) {
    setExpandedGroupIds((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  }

  function renderGroupSessionMembers(members: any[]) {
    return (
      <div className="group-session-members">
        {members.map((lesson) => (
          <div
            key={lesson.id}
            className="group-session-member"
            style={{ cursor: "pointer" }}
            onClick={(e) => { e.stopPropagation(); setViewingLesson(lesson); }}
          >
            <span className="group-session-member-name">
              {lesson.students?.student_name || lesson.student_name || "Student"}
            </span>

            <button
              type="button"
              className={`lesson-billing-pill ${lesson.billing_status || "unbilled"}`}
              disabled={statusUpdatingId === lesson.id}
              onClick={(e) => { e.stopPropagation(); quickUpdateStatus(lesson); }}
            >
              {statusUpdatingId === lesson.id ? "..." : (lesson.billing_status || "unbilled").charAt(0).toUpperCase() + (lesson.billing_status || "unbilled").slice(1)}
            </button>

            <button
              type="button"
              className="lesson-edit-btn"
              onClick={(e) => { e.stopPropagation(); openEditLesson(lesson); }}
            >
              <FaEdit />
            </button>
          </div>
        ))}
      </div>
    );
  }

  function formatGroupMemberNames(members: any[]) {
    const names = members.map(
      (m) => m.students?.student_name || m.student_name || "Student"
    );
    const maxShown = 3;
    if (names.length <= maxShown) return names.join(", ");
    return `${names.slice(0, maxShown).join(", ")} +${names.length - maxShown} more`;
  }

  function renderGroupSession(members: any[], variant: "calendar" | "list") {
    const first = members[0];
    const groupId = first.group_lesson_id || first.id;
    const isExpanded = expandedGroupIds.has(groupId);
    const groupTotal = members.reduce((sum, m) => sum + Number(m.rate || 0), 0);
    const namesLabel = formatGroupMemberNames(members);

    if (variant === "calendar") {
      return (
        <div key={groupId} className="group-session-wrap">
          <div
            className="calendar-detail-row"
            style={{ cursor: "pointer" }}
            onClick={() => toggleGroupExpanded(groupId)}
          >
            <div className="calendar-time-icon group">
              <FaUsers />
            </div>

            <div>
              <strong>
                {namesLabel} • {formatTime(first.start_time)}
              </strong>
              <span>
                {first.duration_minutes} min • ${formatMoney(groupTotal)}
              </span>
            </div>

            <div className="group-session-actions">
              <button
                type="button"
                className="lesson-edit-btn"
                onClick={(e) => { e.stopPropagation(); openEditGroupSession(members); }}
              >
                <FaEdit />
              </button>

              <FaChevronDown className={`group-session-chevron${isExpanded ? " expanded" : ""}`} />
            </div>
          </div>

          {isExpanded && renderGroupSessionMembers(members)}
        </div>
      );
    }

    return (
      <div key={groupId} className="group-session-wrap">
        <div
          className="lesson-page-row group-session-header-row"
          style={{ cursor: "pointer" }}
          onClick={() => toggleGroupExpanded(groupId)}
        >
          <div className="lesson-page-time">
            <strong>{formatTime(first.start_time)}</strong>
            <span>{first.duration_minutes} min</span>
          </div>

          <div className="lesson-page-info">
            <strong>{namesLabel}</strong>
            <span><FaUsers /> ${formatMoney(groupTotal)}</span>
          </div>

          <div className="group-session-actions">
            <button
              type="button"
              className="lesson-edit-btn"
              onClick={(e) => { e.stopPropagation(); openEditGroupSession(members); }}
            >
              <FaEdit />
            </button>

            <FaChevronDown className={`group-session-chevron${isExpanded ? " expanded" : ""}`} />
          </div>
        </div>

        {isExpanded && renderGroupSessionMembers(members)}
      </div>
    );
  }

  function hexToRgba(hex: string, alpha: number) {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function eventDayTint(colors: string[]) {
    if (colors.length <= 1) {
      const c = colors[0];
      return { background: `linear-gradient(135deg, ${hexToRgba(c, 0.22)}, ${hexToRgba(c, 0.06)})` };
    }

    const shown = colors.slice(0, 3);
    const stripeWidth = 100 / shown.length;
    const stops: string[] = [];
    shown.forEach((c, i) => {
      const rgba = hexToRgba(c, 0.22);
      stops.push(`${rgba} ${i * stripeWidth}%`, `${rgba} ${(i + 1) * stripeWidth}%`);
    });
    return { background: `linear-gradient(90deg, ${stops.join(", ")})` };
  }

  function formatEventDateRange(start: string, end: string) {
    const opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
    const startLabel = new Date(`${start}T00:00:00`).toLocaleDateString("en-US", opts);
    if (start === end) return startLabel;
    const endLabel = new Date(`${end}T00:00:00`).toLocaleDateString("en-US", opts);
    return `${startLabel} - ${endLabel}`;
  }

  const calendarMonthLabel = new Date(
    `${selectedCalendarDate}T00:00:00`
  ).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
  });

  const today = new Date();
  const selectedDate = new Date(`${selectedCalendarDate}T00:00:00`);
  const isViewingCurrentMonth =
    selectedDate.getMonth() === today.getMonth() &&
    selectedDate.getFullYear() === today.getFullYear();

  const lessonsTourSteps: TourStep[] = [
    {
      target: '[data-tour="lessons-add"]',
      title: `Add a ${term.lower}`,
      text: "Pick a student, time and rate.",
    },
    {
      target: '[data-tour="lessons-views"]',
      title: "Two views",
      text: `See ${term.lowerPlural} by day, or as one list.`,
    },
    {
      target: '[data-tour="lessons-day"]',
      title: "Track payment",
      text: "Tap a status to move it from unbilled to billed to paid.",
    },
  ];

  return (
    <div className="lessons-page">
      <div className="lessons-wrapper">
        <div className="lessons-body">
            <div className="lessons-header">
                <div className="lessons-header-add">
                    <h1>{term.plural}</h1>
                    <div className="lessons-header-actions">
                      <button
                        type="button"
                        className="lessons-log-btn"
                        title={`${term.singular} history`}
                        onClick={() => setShowLessonHistory(true)}
                      >
                        <FaHistory />
                      </button>
                      <button
                        type="button"
                        className="lessons-reminders-btn"
                        title={`${term.singular} reminders`}
                        onClick={() => setShowReminderSettings(true)}
                      >
                        <FaBell />
                      </button>
                      <button
                        type="button"
                        className="lessons-import-btn"
                        title="Import from a spreadsheet"
                        aria-label="Import from a spreadsheet"
                        onClick={() => setShowImportLessons(true)}
                      >
                        <FaFileImport />
                      </button>
                      <button
                          type="button"
                          className="lessons-add-btn"
                          data-tour="lessons-add"
                          onClick={() => openAddLesson()}
                      >
                          <FaPlus />
                      </button>
                    </div>
                </div>
            </div>
            <div className="lessons-view-toggle" data-tour="lessons-views">
            <div
                className={`lessons-toggle-slider ${
                viewMode === "list" ? "lessons-toggle-slider-right" : ""
                }`}
            />

            <button
                type="button"
                className={`lessons-toggle-option ${viewMode === "calendar" ? "active" : ""}`}
                onClick={() => setViewMode("calendar")}
            >
                <FaCalendarAlt />
                Calendar
            </button>

            <button
                type="button"
                className={`lessons-toggle-option ${viewMode === "list" ? "active" : ""}`}
                onClick={() => setViewMode("list")}
            >
                <FaList />
                List
            </button>
            </div>
            {loading ? (
              <div className="lessons-loading-card">
                <div className="billio-mini-spinner"></div>
                <p>Loading {term.lowerPlural}...</p>
              </div>
            ) : (<>
                {viewMode === "calendar" && (
                <div className="calendar-view">
                  <div className="calendar-top">
                    <button type="button" onClick={() => changeCalendarYear("prev")}>
                      «
                    </button>

                    <button type="button" onClick={() => changeCalendarMonth("prev")}>
                      <FaChevronLeft />
                    </button>

                    <h2>{calendarMonthLabel}</h2>

                    <button type="button" onClick={() => changeCalendarMonth("next")}>
                      <FaChevronRight />
                    </button>

                    <button type="button" onClick={() => changeCalendarYear("next")}>
                      »
                    </button>
                  </div>

                  <div className="calendar-add-event-row">
                    <button type="button" className="calendar-add-event-btn" onClick={openAddEvent}>
                      <FaPlus /> Multi-Day Event
                    </button>
                  </div>

                  <div className="calendar-days">
                    {calendarWeekLabels.map((day) => (
                      <span key={day}>{day}</span>
                    ))}
                  </div>

                  <div className="calendar-grid-wrapper">
                    <div className="calendar-grid">
                      {calendarMonthDays.map((day) => (
                        <button
                          key={day.full}
                          type="button"
                          className={`calendar-day-card ${
                            selectedCalendarDate === day.full ? "active" : ""
                          } ${!day.isCurrentMonth ? "muted" : ""}`}
                          style={day.events.length > 0 ? eventDayTint(day.events.map((e: any) => e.color)) : undefined}
                          onClick={() => setSelectedCalendarDate(day.full)}
                        >
                          <strong>{day.dayNumber}</strong>

                          {day.lessons.length > 0 && (
                            <>
                              <div className="calendar-lesson-dot purple-dot" />
                            </>
                          )}

                          {day.events.length > 3 && (
                            <span className="calendar-event-overflow">+{day.events.length - 3}</span>
                          )}
                        </button>
                      ))}
                    </div>

                    {!isPro && !isViewingCurrentMonth && (
                      <div className="calendar-pro-overlay">
                        <div className="calendar-pro-overlay-card">
                          <div className="calendar-pro-overlay-icon">
                            <FaLock />
                          </div>
                          <strong>Pro Feature</strong>
                          <p>Unlimited calendar available only for Pro users.</p>
                          <button
                            type="button"
                            className="calendar-pro-overlay-btn"
                            onClick={() => navigate("/upgrade")}
                          >
                            Upgrade to Pro
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  <section className="calendar-detail-card" data-tour="lessons-day">
                  <div className="calendar-detail-header">
                    <div>
                      <h3>
                        {new Date(`${selectedCalendarDate}T00:00:00`).toLocaleDateString(
                          "en-US",
                          {
                            month: "long",
                            day: "numeric",
                            year: "numeric",
                          }
                        )}
                      </h3>

                      <span className="calendar-detail-count">
                        {selectedCalendarLessons.length}{" "}
                        {selectedCalendarLessons.length === 1
                          ? term.lower
                          : term.lowerPlural}
                      </span>
                    </div>

                    {(isPro || isViewingCurrentMonth) && (
                      <button
                        type="button"
                        className="calendar-add-lesson-btn"
                        onClick={()=> {setLessonDate(selectedCalendarDate);
                        openAddLesson();}}
                      >
                        <FaPlus />
                      </button>
                    )}
                  </div>

                  {selectedCalendarEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="calendar-event-banner"
                      style={{ borderColor: ev.color }}
                      onClick={() => openEditEvent(ev)}
                    >
                      <span className="calendar-event-dot" style={{ background: ev.color }} />
                      <div>
                        <strong>{ev.title}</strong>
                        <span>{formatEventDateRange(ev.start_date, ev.end_date)}</span>
                      </div>
                    </div>
                  ))}

                  {selectedCalendarLessons.length === 0 ? (
                      <p className="empty-lessons">No {term.lowerPlural} for this day.</p>
                    ) : (
                      buildLessonDisplayGroups(selectedCalendarLessons).map((group) =>
                        group.groupId
                          ? renderGroupSession(group.lessons, "calendar")
                          : renderCalendarDetailRow(group.lessons[0])
                      )
                    )}
                  </section>
                </div>
              )}
              {viewMode === "list" && (
                <div ref={listViewRef} className="lessons-list-view">
                  {/* Day navigation header */}
                  <div className="lessons-list-date-nav">
                    <button
                      type="button"
                      onClick={() => {
                        const d = new Date(`${selectedCalendarDate}T00:00:00`);
                        d.setDate(d.getDate() - 1);
                        setSelectedCalendarDate(getLocalDateString(d));
                      }}
                    >
                      <FaChevronLeft />
                    </button>
                    <span>
                      {new Date(`${selectedCalendarDate}T00:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "long", day: "numeric" })}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const d = new Date(`${selectedCalendarDate}T00:00:00`);
                        d.setDate(d.getDate() + 1);
                        setSelectedCalendarDate(getLocalDateString(d));
                      }}
                    >
                      <FaChevronRight />
                    </button>
                  </div>

                  {selectedCalendarEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="calendar-event-banner"
                      style={{ borderColor: ev.color }}
                      onClick={() => openEditEvent(ev)}
                    >
                      <span className="calendar-event-dot" style={{ background: ev.color }} />
                      <div>
                        <strong>{ev.title}</strong>
                        <span>{formatEventDateRange(ev.start_date, ev.end_date)}</span>
                      </div>
                    </div>
                  ))}

                  {selectedCalendarLessons.length === 0 ? (
                    <div className="lessons-list-empty">
                      <p>No {term.lowerPlural} for this day.</p>
                      <button
                        type="button"
                        className="lessons-list-empty-add"
                        onClick={() => { setLessonDate(selectedCalendarDate); openAddLesson(); }}
                      >
                        <FaPlus /> Add {term.lower}
                      </button>
                    </div>
                  ) : (
                    <div className="lesson-group-card">
                      {buildLessonDisplayGroups(selectedCalendarLessons).map((group) =>
                        group.groupId
                          ? renderGroupSession(group.lessons, "list")
                          : renderLessonPageRow(group.lessons[0])
                      )}
                    </div>
                  )}
                </div>
              )}
            </>)}
        </div>

        <nav className="bottom-nav">
            <div className="nav-item" onClick={() => navigate("/dashboard")}>
                <FaHome />
                <span>Dashboard</span>
            </div>
    
            <div className="nav-item active" onClick={() => navigate("/lessons")}>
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
      </div>

      {showAddLesson && (
        <div className="add-lesson-overlay" onClick={
          closeAddLesson}>
          <div className="add-lesson-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="add-lesson-header">
              <h2>Add {term.singular}</h2>
              <button type="button" onClick={closeAddLesson}>
                ×
              </button>
            </div>

            <form onSubmit={handleCreateLesson} autoComplete="off" className="add-lesson-form">
              {!noSetTime && (
              <div className="lesson-recurring-toggle-row">
                <div className="lesson-recurring-toggle-label">
                  <FaUsers className="lesson-recurring-icon" />
                  <span>Make Group</span>
                </div>
                <button
                  type="button"
                  className={`lesson-recurring-toggle-btn ${isGroup ? "active" : ""}`}
                  onClick={handleToggleGroup}
                >
                  <span className="lesson-recurring-toggle-knob" />
                </button>
              </div>
              )}

              {isGroup && (
                <div className="input-block">
                  <label htmlFor="groupClassSelect">Group Class</label>
                  <select
                    id="groupClassSelect"
                    value={selectedGroupClassId}
                    onChange={(e) => selectGroupClass(e.target.value)}
                  >
                    <option value="new">+ New Group Class</option>
                    {groupClasses.map((group: any) => (
                      <option key={group.id} value={group.id}>
                        {groupClassLabel(group, `Group ${term.singular}`)}
                      </option>
                    ))}
                  </select>
                  {selectedGroupClassId !== "new" && (
                    <p className="invoice-billall-hint">
                      Adding a one-off session to this existing class — its roster, rate, and schedule are prefilled below.
                    </p>
                  )}
                </div>
              )}

              {isGroup ? (
                <div className="input-block student-search-block">
                  <label htmlFor="groupStudentInput">Students</label>

                  {groupStudents.length > 0 && (
                    <div className="group-student-chips">
                      {groupStudents.map((s) => (
                        <span key={s.name} className="group-student-chip">
                          {s.name}
                          {!s.id && <em>(new)</em>}
                          <button type="button" onClick={() => removeGroupStudent(s.name)}>
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="group-student-add-row">
                    <input
                      id="groupStudentInput"
                      type="text"
                      value={groupStudentInput}
                      onChange={(e) => setGroupStudentInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          addGroupStudent({ id: null, name: groupStudentInput });
                        }
                      }}
                      placeholder="Search or add a student"
                      autoComplete="new-password"
                      autoCorrect="off"
                      autoCapitalize="words"
                      spellCheck={false}
                    />
                    <button
                      type="button"
                      className="group-student-add-btn"
                      onClick={() => addGroupStudent({ id: null, name: groupStudentInput })}
                    >
                      <FaPlus />
                    </button>
                  </div>

                  {groupStudentMatches.length > 0 && (
                    <div className="student-suggestions">
                      {groupStudentMatches.map((link: any) => (
                        <button
                          key={link.student_id}
                          type="button"
                          className="student-suggestion"
                          onClick={() =>
                            addGroupStudent({ id: link.student_id, name: link.students.student_name })
                          }
                        >
                          {link.students.student_name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="input-block student-search-block">
                  <label htmlFor="studentName">Student Name</label>

                  <input
                    id="studentName"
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
              )}

              <div className="input-block">
                <label htmlFor="lessonDate">{term.singular} Date</label>
                <input
                  id="lessonDate"
                  type="date"
                  placeholder={`${term.singular} Date`}
                  value={lessonDate}
                  onChange={(e) => setLessonDate(e.target.value)}
                  required
                />
              </div>

              {/* "Any time": one-off lessons only (not group or recurring). */}
              {!isGroup && !isRecurring && (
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
                    setIsVideo(false);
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

              {noSetTime ? (
                <p className="lesson-no-time-hint">
                  Shows as "Any time" at the top of the day, at your default length ({settings.defaultLessonDuration} min)
                  until you time the {term.lower} or add the time.
                </p>
              ) : (
                <div className="input-block">
                  <label htmlFor="startTime">Start Time</label>
                  <input
                    id="startTime"
                    type="time"
                    placeholder={`${term.singular} Time`}
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    required
                  />
                </div>
              )}

              {!noSetTime && (
                <div className="input-block">
                  <label htmlFor="durationMinutes">Duration</label>
                  <input
                    id="durationMinutes"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={durationMinutes}
                    onChange={(e) => setDurationMinutes(e.target.value.replace(/\D/g, ""))}
                    required
                  />
                </div>
              )}

              <div className="input-block">
                <label htmlFor="lessonType">{term.singular} Type</label>
                <input
                  id="lessonType"
                  type="text"
                  placeholder="Freestyle, jumps, choreography..."
                  value={lessonType}
                  onChange={(e) => setLessonType(e.target.value)}
                />
              </div>

              {isGroup && (
                <div className="input-block">
                  <label>Billing</label>
                  <div className="rl-chip-group">
                    <button
                      type="button"
                      className={`rl-chip${billingMode === "per_student" ? " active" : ""}`}
                      onClick={() => setBillingMode("per_student")}
                    >
                      Charge each student
                    </button>
                    <button
                      type="button"
                      className={`rl-chip${billingMode === "split_total" ? " active" : ""}`}
                      onClick={() => setBillingMode("split_total")}
                    >
                      Split total rate
                    </button>
                  </div>
                </div>
              )}

              <div className="input-block">
                <label htmlFor="hourlyRate">
                  {isGroup
                    ? billingMode === "split_total"
                      ? `Hourly Rate (total split across ${groupStudents.length || "N"} students)`
                      : "Rate Per Student"
                    : "Hourly Rate"}
                </label>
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
                  id="hourlyRate"
                  type="text"
                  inputMode="decimal"
                  value={hourlyRate ? `$${hourlyRate}` : ""}
                  onChange={(e) =>
                    setHourlyRate(
                      e.target.value.replace(/[^0-9.]/g, "")
                    )
                  }
                  placeholder="$100"
                />
              </div>

              <div className="input-block">
                <label htmlFor="notes">Notes</label>
                <textarea
                  id="notes"
                  placeholder={`Optional ${term.lower} notes...`}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>

              {videoEnabled && !isGroup && !noSetTime && (
                <div className="lesson-recurring-toggle-row">
                  <div className="lesson-recurring-toggle-label">
                    <FaVideo className="lesson-recurring-icon" />
                    <span>Video lesson</span>
                  </div>
                  <button
                    type="button"
                    className={`lesson-recurring-toggle-btn ${isVideo ? "active" : ""}`}
                    onClick={() => setIsVideo((on) => !on)}
                    aria-label="Video lesson"
                    aria-pressed={isVideo}
                  >
                    <span className="lesson-recurring-toggle-knob" />
                  </button>
                </div>
              )}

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
                    <label htmlFor="recurringEndDate">End Date</label>
                    <input
                      id="recurringEndDate"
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

              <button type="submit" className="save-lesson-btn" disabled={isSaving}>
                {isSaving
                  ? "Saving..."
                  : isGroup
                  ? `Create Group ${term.singular}`
                  : isRecurring
                  ? `Create Recurring ${term.singular}`
                  : `Save ${term.singular}`}
              </button>
            </form>
          </div>
        </div>
      )}
      {showImportLessons && coachId && (
        <ImportLessons
          coachId={coachId}
          isPro={isPro}
          defaultDate={selectedCalendarDate}
          defaultDuration={settings.defaultLessonDuration}
          lessonTerm={term}
          onClose={() => setShowImportLessons(false)}
          onImported={(ids, firstDate) => {
            setShowImportLessons(false);
            syncToGoogle("lesson", ids);
            queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
            queryClient.invalidateQueries({ queryKey: ["students", coachId] });
            queryClient.invalidateQueries({ queryKey: ["coach-students", coachId] });
            setSelectedCalendarDate(firstDate);
          }}
        />
      )}
      {showAddEvent && (
        <div className="add-lesson-overlay" onClick={closeAddEvent}>
          <div className="add-lesson-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="add-lesson-header">
              <h2>{editingEvent ? "Edit Multi-Day Event" : "Add Multi-Day Event"}</h2>
              <button type="button" onClick={closeAddEvent}>
                ×
              </button>
            </div>

            <form onSubmit={handleSaveEvent} autoComplete="off" className="add-lesson-form">
              <div className="input-block">
                <label htmlFor="eventTitle">Title</label>
                <input
                  id="eventTitle"
                  type="text"
                  placeholder="Regional Championship"
                  value={eventTitle}
                  onChange={(e) => setEventTitle(e.target.value)}
                  required
                />
              </div>

              <div className="input-block">
                <label htmlFor="eventStartDate">Start Date</label>
                <input
                  id="eventStartDate"
                  type="date"
                  value={eventStartDate}
                  onChange={(e) => setEventStartDate(e.target.value)}
                  required
                />
              </div>

              <div className="input-block">
                <label htmlFor="eventEndDate">End Date</label>
                <input
                  id="eventEndDate"
                  type="date"
                  value={eventEndDate}
                  onChange={(e) => setEventEndDate(e.target.value)}
                  min={eventStartDate || undefined}
                  required
                />
              </div>

              <div className="input-block">
                <label>Color</label>
                <div className="event-color-row">
                  {PRESET_EVENT_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={`event-color-swatch ${eventColor === color ? "active" : ""}`}
                      style={{ background: color }}
                      onClick={() => setEventColor(color)}
                      aria-label={color}
                    />
                  ))}
                </div>
              </div>

              <div className="input-block">
                <label htmlFor="eventNotes">Notes</label>
                <textarea
                  id="eventNotes"
                  placeholder="Optional notes"
                  value={eventNotes}
                  onChange={(e) => setEventNotes(e.target.value)}
                />
              </div>

              <button type="submit" className="save-lesson-btn" disabled={isSavingEvent}>
                {isSavingEvent ? "Saving..." : "Save Event"}
              </button>

              {editingEvent && (
                <button
                  type="button"
                  className="delete-lesson-btn"
                  disabled={isSavingEvent}
                  onClick={handleDeleteEvent}
                >
                  <FaTrash /> Delete Event
                </button>
              )}
            </form>
          </div>
        </div>
      )}
      {showEditLesson && editingLesson && (
        <div className="add-lesson-overlay" onClick={closeEditLesson}>
          <div className="add-lesson-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="add-lesson-header">
              <div>
                <h2>Edit {term.singular}</h2>
                {editingLesson.is_recurring && (
                  <span className="edit-lesson-recurring-badge">
                    <FaRedoAlt /> Recurring
                  </span>
                )}
                {editingLesson.group_lesson_id && (
                  <span className="edit-lesson-recurring-badge">
                    <FaUsers /> Group {term.singular}
                  </span>
                )}
              </div>
              <button type="button" onClick={closeEditLesson}>×</button>
            </div>

            {/* Scope toggle for recurring lessons */}
            {editingLesson.is_recurring && seriesData && (
              <div className="edit-series-scope">
                <div className={`edit-series-scope-slider${editSeriesMode ? " edit-series-scope-slider-right" : ""}`} />
                <button
                  type="button"
                  className={`edit-series-scope-btn${!editSeriesMode ? " active" : ""}`}
                  onClick={() => setEditSeriesMode(false)}
                >
                  This {term.lower} only
                </button>
                <button
                  type="button"
                  className={`edit-series-scope-btn${editSeriesMode ? " active" : ""}`}
                  onClick={() => setEditSeriesMode(true)}
                >
                  Entire series
                </button>
              </div>
            )}

            <form autoComplete="off" onSubmit={handleUpdateLesson} className="add-lesson-form">
              <div className="input-block">
                <label htmlFor="editStudentName">Student Name</label>
                <input id="editStudentName" type="text" value={studentName} disabled />
              </div>

              {/* Date only shown for single-lesson edits */}
              {!editSeriesMode && (
                <div className="input-block">
                  <label htmlFor="editLessonDate">{term.singular} Date</label>
                  <input
                    id="editLessonDate"
                    type="date"
                    value={lessonDate}
                    onChange={(e) => setLessonDate(e.target.value)}
                    required
                  />
                </div>
              )}

              {/* "Any time": one-off lessons only (not group or recurring). */}
              {!editSeriesMode && !editingLesson.is_recurring && !editingLesson.group_lesson_id && !isRecurring && (
                <div className="lesson-recurring-toggle-row">
                <div className="lesson-recurring-toggle-label">
                  <FaRegClock className="lesson-recurring-icon" />
                  <span>No set time</span>
                </div>
                <button
                  type="button"
                  className={`lesson-recurring-toggle-btn ${noSetTime ? "active" : ""}`}
                  onClick={() => {
                    setNoSetTime((on) => !on);
                    setIsVideo(false);
                    setIsRecurring(false);
                  }}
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
                  <label htmlFor="editStartTime">Start Time</label>
                  <input
                    id="editStartTime"
                    type="time"
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    required
                  />
                </div>
              )}

              <div className="input-block">
                <label htmlFor="editDurationMinutes">Duration (min)</label>
                <input
                  id="editDurationMinutes"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={durationMinutes}
                  onChange={(e) => setDurationMinutes(e.target.value.replace(/\D/g, ""))}
                  required
                />
              </div>

              {/* Billing status only for single-lesson edits */}
              {!editSeriesMode && (
                <div className="input-block">
                  <label>Billing Status</label>
                  <select value={billingStatus} onChange={(e) => setBillingStatus(e.target.value)}>
                    <option value="unbilled">Unbilled</option>
                    <option value="billed">Billed</option>
                    <option value="paid">Paid</option>
                  </select>
                </div>
              )}

              <div className="input-block">
                <label htmlFor="editLessonType">{term.singular} Type</label>
                <input
                  id="editLessonType"
                  type="text"
                  value={lessonType}
                  onChange={(e) => setLessonType(e.target.value)}
                />
              </div>

              <div className="input-block">
                <label htmlFor="editHourlyRate">Hourly Rate</label>
                {rateOptions.length > 0 && (
                  <div className="rate-options-row">
                    {visibleRates.map((rate, index) => (
                      <button
                        key={`${rate.name}-${index}`}
                        type="button"
                        className={`rate-option-chip ${Number(hourlyRate) === Number(rate.amount) ? "active" : ""}`}
                        onClick={() => setHourlyRate(String(rate.amount))}
                      >
                        {rate.name} ${Number(rate.amount).toFixed(0)}
                      </button>
                    ))}
                    {hiddenRates.length > 0 && (
                      <button type="button" className="rate-option-chip more-rate-chip" onClick={() => setShowRateSheet(true)}>
                        More +{hiddenRates.length}
                      </button>
                    )}
                  </div>
                )}
                <input
                  id="editHourlyRate"
                  type="text"
                  inputMode="decimal"
                  value={hourlyRate ? `$${hourlyRate}` : ""}
                  onChange={(e) => setHourlyRate(e.target.value.replace(/[^0-9.]/g, ""))}
                  placeholder="$100"
                />
              </div>

              <div className="input-block">
                <label htmlFor="editNotes">Notes</label>
                <textarea id="editNotes" value={notes} onChange={(e) => setNotes(e.target.value)} />
              </div>

              {videoEnabled && !editingLesson.group_lesson_id && !noSetTime && (
                <div className="lesson-recurring-toggle-row">
                  <div className="lesson-recurring-toggle-label">
                    <FaVideo className="lesson-recurring-icon" />
                    <span>Video lesson</span>
                  </div>
                  <button
                    type="button"
                    className={`lesson-recurring-toggle-btn ${isVideo ? "active" : ""}`}
                    onClick={() => setIsVideo((on) => !on)}
                    aria-label="Video lesson"
                    aria-pressed={isVideo}
                  >
                    <span className="lesson-recurring-toggle-knob" />
                  </button>
                </div>
              )}

              {/* Make Recurring — only for non-recurring lessons */}
              {!editingLesson.is_recurring && !noSetTime && (
                <>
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
                        <label htmlFor="editRecurringEndDate">End Date</label>
                        <input
                          id="editRecurringEndDate"
                          type="date"
                          value={recurringEndDate}
                          onChange={(e) => setRecurringEndDate(e.target.value)}
                          min={lessonDate || undefined}
                        />
                      </div>

                      {recurringPreviewCount > 0 && (
                        <div className="rl-preview">
                          <FaRedoAlt style={{ fontSize: 12, marginRight: 8, flexShrink: 0 }} />
                          <span>This will create <strong>{recurringPreviewCount} {term.lowerPlural}</strong> total.</span>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}

              {/* Series-specific fields */}
              {editSeriesMode && (
                <>
                  <div className="edit-series-divider">
                    <FaRedoAlt />
                    <span>Series Settings</span>
                  </div>

                  <div className="input-block">
                    <label>Frequency</label>
                    <div className="rl-chip-group">
                      {(["weekly", "biweekly"] as const).map((f) => (
                        <button
                          key={f}
                          type="button"
                          className={`rl-chip${seriesFrequency === f ? " active" : ""}`}
                          onClick={() => setSeriesFrequency(f)}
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
                          className={`rl-day-btn${seriesDays.includes(day) ? " active" : ""}`}
                          onClick={() => setSeriesDays((prev) =>
                            prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]
                          )}
                        >
                          {RECURRING_DAY_LABELS[i]}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="input-block">
                    <label htmlFor="editSeriesEndDate">Series End Date</label>
                    <input
                      id="editSeriesEndDate"
                      type="date"
                      value={seriesEndDate}
                      onChange={(e) => setSeriesEndDate(e.target.value)}
                      min={new Date().toLocaleDateString("en-CA")}
                    />
                  </div>

                  {seriesDays.length > 0 && seriesEndDate && (
                    <div className="rl-preview">
                      <FaRedoAlt style={{ fontSize: 12, marginRight: 8, flexShrink: 0 }} />
                      <span>Will regenerate <strong>{seriesOccurrences({ frequency: seriesFrequency, days_of_week: seriesDays, start_date: seriesData?.start_date || todayString(), end_date: seriesEndDate }, todayString()).filter((d) => !(seriesData?.skipped_dates || []).includes(d)).length} future {term.lowerPlural}</strong> (unbilled only).</span>
                    </div>
                  )}
                </>
              )}

              <button type="submit" className="save-lesson-btn" disabled={isSaving}>
                {isSaving ? "Saving..." : editSeriesMode ? "Update Series" : isRecurring ? `Create Recurring ${term.singular}` : "Save Changes"}
              </button>

              {editSeriesMode && seriesData ? (
                <button
                  type="button"
                  className="delete-lesson-btn"
                  onClick={() => setShowDeleteSeriesModal(true)}
                >
                  <FaTrash />
                  Delete Series
                </button>
              ) : (
                <button
                  type="button"
                  className="delete-lesson-btn"
                  onClick={() => handleDeleteLesson(editingLesson.id)}
                  disabled={isDeleting}
                >
                  <FaTrash />
                  {isDeleting ? "Deleting..." : `Delete ${term.singular}`}
                </button>
              )}
            </form>
          </div>
        </div>
      )}
      {showEditGroupLesson && editingGroupMembers && (
        <div className="add-lesson-overlay" onClick={closeEditGroupLesson}>
          <div className="add-lesson-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="add-lesson-header">
              <div>
                <h2>Edit Group {term.singular}</h2>
                <span className="edit-lesson-recurring-badge">
                  <FaUsers /> {editGroupStudents.length} students
                </span>
              </div>
              <button type="button" onClick={closeEditGroupLesson}>×</button>
            </div>

            <form onSubmit={handleUpdateGroupSession} autoComplete="off" className="add-lesson-form">
              <div className="input-block student-search-block">
                <label htmlFor="editGroupStudentInput">Students</label>

                {editGroupStudents.length > 0 && (
                  <div className="group-student-chips">
                    {editGroupStudents.map((s) => (
                      <span key={s.name} className="group-student-chip">
                        {s.name}
                        {!s.id && <em>(new)</em>}
                        <button type="button" onClick={() => removeEditGroupStudent(s.name)}>
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                <div className="group-student-add-row">
                  <input
                    id="editGroupStudentInput"
                    type="text"
                    value={editGroupStudentInput}
                    onChange={(e) => setEditGroupStudentInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addEditGroupStudent({ id: null, name: editGroupStudentInput });
                      }
                    }}
                    placeholder="Search or add a student"
                    autoComplete="new-password"
                    autoCorrect="off"
                    autoCapitalize="words"
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    className="group-student-add-btn"
                    onClick={() => addEditGroupStudent({ id: null, name: editGroupStudentInput })}
                  >
                    <FaPlus />
                  </button>
                </div>

                {editGroupStudentMatches.length > 0 && (
                  <div className="student-suggestions">
                    {editGroupStudentMatches.map((link: any) => (
                      <button
                        key={link.student_id}
                        type="button"
                        className="student-suggestion"
                        onClick={() =>
                          addEditGroupStudent({ id: link.student_id, name: link.students.student_name })
                        }
                      >
                        {link.students.student_name}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="input-block">
                <label htmlFor="editGroupDate">{term.singular} Date</label>
                <input
                  id="editGroupDate"
                  type="date"
                  value={editGroupDate}
                  onChange={(e) => setEditGroupDate(e.target.value)}
                  required
                />
              </div>

              <div className="input-block">
                <label htmlFor="editGroupStartTime">Start Time</label>
                <input
                  id="editGroupStartTime"
                  type="time"
                  value={editGroupStartTime}
                  onChange={(e) => setEditGroupStartTime(e.target.value)}
                  required
                />
              </div>

              <div className="input-block">
                <label htmlFor="editGroupDuration">Duration</label>
                <input
                  id="editGroupDuration"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={editGroupDuration}
                  onChange={(e) => setEditGroupDuration(e.target.value.replace(/\D/g, ""))}
                  required
                />
              </div>

              <div className="input-block">
                <label htmlFor="editGroupLessonType">{term.singular} Type</label>
                <input
                  id="editGroupLessonType"
                  type="text"
                  placeholder="Freestyle, jumps, choreography..."
                  value={editGroupLessonType}
                  onChange={(e) => setEditGroupLessonType(e.target.value)}
                />
              </div>

              <div className="input-block">
                <label>Billing</label>
                <div className="rl-chip-group">
                  <button
                    type="button"
                    className={`rl-chip${editGroupBillingMode === "per_student" ? " active" : ""}`}
                    onClick={() => setEditGroupBillingMode("per_student")}
                  >
                    Charge each student
                  </button>
                  <button
                    type="button"
                    className={`rl-chip${editGroupBillingMode === "split_total" ? " active" : ""}`}
                    onClick={() => setEditGroupBillingMode("split_total")}
                  >
                    Split total rate
                  </button>
                </div>
              </div>

              <div className="input-block">
                <label htmlFor="editGroupRate">
                  {editGroupBillingMode === "split_total"
                    ? `Hourly Rate (total split across ${editGroupStudents.length || "N"} students)`
                    : "Rate Per Student"}
                </label>
                <input
                  id="editGroupRate"
                  type="text"
                  inputMode="decimal"
                  value={editGroupRate ? `$${editGroupRate}` : ""}
                  onChange={(e) => setEditGroupRate(e.target.value.replace(/[^0-9.]/g, ""))}
                  placeholder="$100"
                />
              </div>

              <div className="input-block">
                <label htmlFor="editGroupNotes">Notes</label>
                <textarea
                  id="editGroupNotes"
                  placeholder={`Optional ${term.lower} notes...`}
                  value={editGroupNotes}
                  onChange={(e) => setEditGroupNotes(e.target.value)}
                />
              </div>

              <button type="submit" className="save-lesson-btn" disabled={isSavingGroupEdit}>
                {isSavingGroupEdit ? "Saving..." : "Save Changes"}
              </button>

              <button
                type="button"
                className="delete-lesson-btn"
                onClick={() => { setGroupSessionToDelete(editingGroupMembers); closeEditGroupLesson(); }}
              >
                <FaTrash />
                Delete Group {term.singular}
              </button>
            </form>
          </div>
        </div>
      )}
      {showDeleteSeriesModal && (
        <div className="billio-confirm-overlay" onClick={() => setShowDeleteSeriesModal(false)}>
          <div className="billio-confirm-card" onClick={(e) => e.stopPropagation()}>
            <div className="billio-confirm-icon" style={{ background: "#fee2e2", color: "#dc2626" }}>
              <FaTrash />
            </div>
            <h2>Delete Series?</h2>
            <p>
              This will deactivate the series and delete all <strong>upcoming unbilled</strong> occurrences.
              Past, billed, and paid {term.lowerPlural} are not affected.
            </p>
            <div className="billio-confirm-actions">
              <button type="button" className="billio-cancel-btn" onClick={() => setShowDeleteSeriesModal(false)}>Cancel</button>
              <button type="button" className="billio-danger-btn" disabled={isDeletingSeries} onClick={handleDeleteSeries}>
                {isDeletingSeries ? "Deleting..." : "Delete Series"}
              </button>
            </div>
          </div>
        </div>
      )}

      {groupSessionToDelete && (
        <div className="billio-confirm-overlay" onClick={() => setGroupSessionToDelete(null)}>
          <div className="billio-confirm-card" onClick={(e) => e.stopPropagation()}>
            <div className="billio-confirm-icon" style={{ background: "#fee2e2", color: "#dc2626" }}>
              <FaTrash />
            </div>
            <h2>Delete Group {term.singular}?</h2>
            <p>
              This will delete this {term.lower} for all <strong>{groupSessionToDelete.length} students</strong> in the group: {formatGroupMemberNames(groupSessionToDelete)}.
            </p>
            <div className="billio-confirm-actions">
              <button type="button" className="billio-cancel-btn" onClick={() => setGroupSessionToDelete(null)}>Cancel</button>
              <button
                type="button"
                className="billio-danger-btn"
                disabled={isDeletingGroupSession}
                onClick={() => handleDeleteGroupSession(groupSessionToDelete)}
              >
                {isDeletingGroupSession ? "Deleting..." : "Delete Group " + term.singular}
              </button>
            </div>
          </div>
        </div>
      )}

      {viewingLesson && (
        <div className="add-lesson-overlay" onClick={() => setViewingLesson(null)}>
          <div className="add-lesson-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="add-lesson-header">
              <div>
                <h2>{viewingLesson.students?.student_name || viewingLesson.student_name || term.singular}</h2>
                <span className="lesson-view-date">
                  {new Date(`${viewingLesson.lesson_date}T00:00:00`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}
                </span>
              </div>
              <button type="button" onClick={() => setViewingLesson(null)}>×</button>
            </div>

            <div className="lesson-view-body">
              <div className="lesson-view-card">
                <div className="lesson-view-row">
                  <span>Time</span>
                  <strong>{formatTime(viewingLesson.start_time)}</strong>
                </div>
                <div className="lesson-view-row">
                  <span>Duration</span>
                  <strong>{viewingLesson.duration_minutes} min</strong>
                </div>
                {viewingLesson.lesson_type && (
                  <div className="lesson-view-row">
                    <span>Type</span>
                    <strong>{viewingLesson.lesson_type}</strong>
                  </div>
                )}
                <div className="lesson-view-row">
                  <span>Rate</span>
                  <strong>${formatMoney(viewingLesson.rate)}</strong>
                </div>
                <div className="lesson-view-row">
                  <span>Status</span>
                  <button
                    type="button"
                    className={`lesson-billing-pill ${viewingLesson.billing_status || "unbilled"}`}
                    disabled={statusUpdatingId === viewingLesson.id}
                    onClick={() => { quickUpdateStatus(viewingLesson); setViewingLesson(null); }}
                  >
                    {statusUpdatingId === viewingLesson.id ? "..." : (viewingLesson.billing_status || "unbilled").charAt(0).toUpperCase() + (viewingLesson.billing_status || "unbilled").slice(1)}
                  </button>
                </div>
              </div>
              {viewingLesson.notes && (
                <div className="lesson-view-notes">
                  <span>Notes</span>
                  <span>{viewingLesson.notes}</span>
                </div>
              )}
              {viewingLesson.virtual_room_id && (
                <div className="lesson-view-video">
                  <div className="lesson-view-video-head">
                    <FaVideo />
                    <strong>Video {term.lower}</strong>
                  </div>
                  {videoRooms?.[viewingLesson.virtual_room_id] ? (
                    <span className="lesson-view-video-link">{joinLink(videoRooms[viewingLesson.virtual_room_id])}</span>
                  ) : (
                    <span className="lesson-view-video-link">Loading the link…</span>
                  )}
                  <div className="lesson-view-video-actions">
                    <button
                      type="button"
                      className="lesson-view-video-copy"
                      disabled={!videoRooms?.[viewingLesson.virtual_room_id]}
                      onClick={async () => {
                        const code = videoRooms?.[viewingLesson.virtual_room_id];
                        if (!code) return;
                        try {
                          await navigator.clipboard.writeText(joinLink(code));
                          setCopiedLink(true);
                          window.setTimeout(() => setCopiedLink(false), 2000);
                        } catch (error) {
                          showError("copy the link", error);
                        }
                      }}
                    >
                      {copiedLink ? "Copied" : "Copy link"}
                    </button>
                    <button
                      type="button"
                      className="lesson-view-video-start"
                      onClick={async () => {
                        // App Store builds before 1.0.1 can't use the camera or microphone.
                        if (await readyForCalls()) navigate(`/virtual-lessons/call/${viewingLesson.virtual_room_id}`);
                      }}
                    >
                      <FaVideo /> Start call
                    </button>
                  </div>
                  <button
                    type="button"
                    className="lesson-view-video-resend"
                    disabled={sendingInvite}
                    onClick={() => inviteToVideoLesson(viewingLesson.virtual_room_id)}
                  >
                    {sendingInvite ? "Sending…" : "Resend invite"}
                  </button>
                </div>
              )}
            </div>

            <div className="lesson-view-actions">
              {/* Time today's lesson live: the timer saves the real start time
                  and length onto this lesson. Pro, like the timer itself. */}
              {viewingLesson.lesson_date === todayString() &&
                (viewingLesson.billing_status || "unbilled") === "unbilled" &&
                !viewingLesson.group_lesson_id && (
                <button
                  type="button"
                  className={`lesson-view-timer-btn${isPro ? "" : " locked"}`}
                  onClick={() => navigate(isPro ? `/timer?lesson=${viewingLesson.id}` : "/upgrade")}
                >
                  {isPro ? <FaStopwatch /> : <FaLock />} Start timer
                  {!isPro && <span className="pro-only-bubble lesson-view-timer-pro">Pro</span>}
                </button>
              )}
              <button
                type="button"
                className="save-lesson-btn"
                onClick={() => { setViewingLesson(null); openEditLesson(viewingLesson); }}
              >
                Edit {term.singular}
              </button>
            </div>
          </div>
        </div>
      )}

      {showReminderSettings && (
        <div
          className="reminder-settings-overlay"
          onClick={() => setShowReminderSettings(false)}
        >
          <div
            className="reminder-settings-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="reminder-settings-header">
              <h2>{term.singular} Reminders</h2>
              <button type="button" onClick={() => setShowReminderSettings(false)}>
                ×
              </button>
            </div>

            <p className="reminder-settings-timezone-note">
              Reminders use your <strong>{timezoneLabel(reminderSettingsData?.invoice_timezone)}</strong> timezone —{" "}
              <button type="button" onClick={() => navigate("/settings")}>change in Settings</button>.
            </p>

            <form className="reminder-settings-form" onSubmit={handleSaveReminderSettings}>
              <section className="reminder-settings-section">
                <h3>Send reminders</h3>
                <p>
                  When on, Billio emails or texts (Pro only) the student or parent before their {term.lower}. 
                </p>

                <div className="input-block">
                  <label>Automatic reminders</label>
                  <select
                    value={remindersEnabled ? "yes" : "no"}
                    onChange={(e) => setRemindersEnabled(e.target.value === "yes")}
                  >
                    <option value="no">Off</option>
                    <option value="yes">On</option>
                  </select>
                </div>
              </section>

              {remindersEnabled && (
                <section className="reminder-settings-section">
                  <h3>When to send</h3>
                  <p>Choose any combination — each fires independently, reminding about the lesson it's tied to.</p>

                  <div className="reminder-offset-grid">
                    {REMINDER_OFFSET_PRESETS.map((preset) => (
                      <button
                        key={preset.minutes}
                        type="button"
                        className={`reminder-offset-choice${
                          reminderOffsets.includes(preset.minutes) ? " active" : ""
                        }`}
                        onClick={() => toggleReminderOffset(preset.minutes)}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  {reminderOffsets.length === 0 && (
                    <p className="reminder-offset-warning">
                      Pick at least one option above — reminders stay off otherwise, even
                      with automatic reminders turned on.
                    </p>
                  )}
                </section>
              )}

              {remindersEnabled && (
                <section className="reminder-settings-section">
                  <h3>Students</h3>
                  <p>
                    Reminders only go out to students picked here — turning this on
                    doesn't remind everyone automatically.
                  </p>

                  {reminderStudentOptions.length === 0 ? (
                    <p className="reminder-students-empty">No active students yet.</p>
                  ) : (
                    <div className="reminder-student-picker">
                      {reminderStudentOptions.map((student: any) => (
                        <button
                          key={student.id}
                          type="button"
                          className={`reminder-student-option${
                            selectedReminderStudentIds.includes(student.id) ? " selected" : ""
                          }`}
                          onClick={() => toggleReminderStudent(student.id)}
                        >
                          <span>{student.name}</span>
                          <span className="reminder-student-check">
                            {selectedReminderStudentIds.includes(student.id) ? "✓" : ""}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {selectedReminderStudentIds.length === 0 && reminderStudentOptions.length > 0 && (
                    <p className="reminder-offset-warning">
                      No students selected — nobody will get a reminder yet.
                    </p>
                  )}
                </section>
              )}

              {!isPro && (
                <p className="reminder-settings-pro-note">
                  <FaLock /> Want to text students too? SMS reminders are included with Pro.
                </p>
              )}

              <button
                type="submit"
                className="reminder-settings-save-btn"
                disabled={savingReminderSettings}
              >
                {savingReminderSettings ? "Saving..." : "Save Settings"}
              </button>
            </form>
          </div>
        </div>
      )}

      {showLessonHistory && (() => {
        const allSorted = [...lessons].sort((a, b) =>
          new Date(`${b.lesson_date}T${b.start_time || "00:00"}`).getTime() -
          new Date(`${a.lesson_date}T${a.start_time || "00:00"}`).getTime()
        );
        const filtered = allSorted.filter((l) => {
          const nameMatch = historySearch.trim()
            ? (l.students?.student_name || "").toLowerCase().includes(historySearch.trim().toLowerCase())
            : true;
          const statusMatch = historyStatusFilter === "all" || l.billing_status === historyStatusFilter;
          return nameMatch && statusMatch;
        });
        return (
          <div className="invoice-log-overlay" onClick={() => setShowLessonHistory(false)}>
            <div className="invoice-log-sheet" onClick={(e) => e.stopPropagation()}>
              <div className="invoice-log-header">
                <div>
                  <h2>{term.singular} History</h2>
                  <span>{filtered.length} of {lessons.length} {term.lowerPlural}</span>
                </div>
                <button type="button" onClick={() => setShowLessonHistory(false)}>×</button>
              </div>

              <div className="invoice-log-filters">
                <input
                  type="text"
                  className="invoice-log-search"
                  placeholder="Search by student name..."
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                />
                <div className="invoice-log-segment">
                  {["all", "unbilled", "billed", "paid"].map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      className={historyStatusFilter === opt ? "active" : ""}
                      onClick={() => setHistoryStatusFilter(opt)}
                    >
                      {opt === "all" ? "All" : opt.charAt(0).toUpperCase() + opt.slice(1)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="invoice-log-list">
                {filtered.length === 0 ? (
                  <p style={{ textAlign: "center", color: "var(--secondary-text)", padding: "24px 0" }}>No {term.lowerPlural} found.</p>
                ) : filtered.map((lesson) => (
                  <div
                    key={lesson.id}
                    className="lesson-history-row"
                    onClick={() => { setShowLessonHistory(false); setViewingLesson(lesson); }}
                  >
                    <div className="lesson-history-date">
                      <strong>{new Date(`${lesson.lesson_date}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</strong>
                      <span>{new Date(`${lesson.lesson_date}T00:00:00`).getFullYear()}</span>
                    </div>
                    <div className="lesson-history-info">
                      <strong>{lesson.students?.student_name || lesson.student_name || "Student"}</strong>
                      <span>{formatTime(lesson.start_time)} · {lesson.duration_minutes} min · ${formatMoney(lesson.rate)}</span>
                    </div>
                    <span className={`lesson-billing-pill ${lesson.billing_status || "unbilled"}`}>
                      {(lesson.billing_status || "unbilled").charAt(0).toUpperCase() + (lesson.billing_status || "unbilled").slice(1)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      })()}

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

      {lessonsTour.open && <PageTour steps={lessonsTourSteps} onDone={lessonsTour.finish} />}
    </div>
  );
}

export default Lessons;