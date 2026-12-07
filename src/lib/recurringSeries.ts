// One set of rules for recurring lesson series (`recurring_lessons` + the
// `lessons` rows carrying its recurring_series_id), shared by the Lessons page
// (Make Recurring, "Entire series", Delete Series) and More > Recurring Lessons,
// so a series reads and changes the same way from both.
//
// The series' title is the lessons' lesson_type: one field, two names.
//
// Rebuilding a series after an edit only replaces the upcoming, unbilled
// occurrences the series itself generated (same weekday and time as before
// the edit). Occurrences a coach moved or invoiced are left alone, and their
// slot isn't generated again, so there's never a duplicate. Same idea as
// groupSchedule.ts for group classes.

import { supabase } from "./supabaseClient";
import { fetchAllRows } from "./fetchAllRows";

export const SERIES_DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
export const SERIES_DAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
// A series never generates more than this far ahead of where generation starts.
export const SERIES_MAX_MONTHS = 12;

export type SeriesFrequency = "weekly" | "biweekly";

export type SeriesShape = {
  frequency: SeriesFrequency | string;
  days_of_week?: string[] | null;
  start_date: string;
  end_date?: string | null;
  start_time?: string | null;
};

// Everything a generated lesson row copies from its series.
export type SeriesDetails = SeriesShape & {
  student_id: string;
  title?: string | null;
  duration_minutes: number;
  hourly_rate?: number | null;
  notes?: string | null;
  // Dates the coach deleted one lesson of the series on: never re-added.
  // Missing before supabase/sql/recurring_skipped_dates.sql has run.
  skipped_dates?: string[] | null;
  // A video series: every lesson gets this room (video_lessons_scheduled.sql).
  virtual_room_id?: string | null;
};

type SeriesLessonRow = {
  id: string;
  lesson_date: string | null;
  start_time?: string | null;
  billing_status?: string | null;
  recurring_occurrence_date?: string | null;
};

const dayString = (date: Date) => date.toLocaleDateString("en-CA");

function weekdayName(date: string) {
  const jsDay = new Date(`${date}T00:00:00`).getDay();
  return SERIES_DAYS[jsDay === 0 ? 6 : jsDay - 1];
}

const sameTime = (a?: string | null, b?: string | null) => (a || "").slice(0, 5) === (b || "").slice(0, 5);

export const todayString = () => dayString(new Date());

/**
 * The series' dates from `from` (default: its start date) to its end date,
 * at most SERIES_MAX_MONTHS past `from`. Every-2-weeks series count their
 * weeks from `anchor` (default: the series' start date), so rebuilding from
 * today keeps the same weeks instead of restarting the count.
 */
export function seriesOccurrences(
  series: Pick<SeriesShape, "frequency" | "days_of_week" | "start_date" | "end_date">,
  from?: string,
  anchor?: string
): string[] {
  const start = from && from > series.start_date ? from : series.start_date;
  if (!series.end_date || series.end_date < start) return [];

  const dayIndexes = (series.days_of_week || []).map((d) => SERIES_DAYS.indexOf(d)).filter((i) => i >= 0);
  const end = new Date(`${series.end_date}T00:00:00`);
  const cap = new Date(`${start}T00:00:00`);
  cap.setMonth(cap.getMonth() + SERIES_MAX_MONTHS);
  const last = end < cap ? end : cap;

  const anchorMs = new Date(`${anchor || series.start_date}T00:00:00`).getTime();
  const dates: string[] = [];
  const cur = new Date(`${start}T00:00:00`);
  while (cur <= last) {
    const jsDay = cur.getDay();
    if (dayIndexes.includes(jsDay === 0 ? 6 : jsDay - 1)) {
      // Rounded: a day-light-saving change makes some weeks an hour short.
      const weekDiff = Math.floor(Math.round((cur.getTime() - anchorMs) / 3600000) / (7 * 24));
      if (series.frequency !== "biweekly" || ((weekDiff % 2) + 2) % 2 === 0) dates.push(dayString(cur));
    }
    cur.setDate(cur.getDate() + 1);
  }
  return dates;
}

/**
 * True for an upcoming, unbilled occurrence that the series (as it was
 * before this edit) generated: on one of its weekdays, within its dates, at
 * its time. Anything else (moved to another day or time, invoiced, past) is
 * the coach's and stays.
 */
export function isRegeneratableSeriesLesson(row: SeriesLessonRow, before: SeriesShape, today: string) {
  const date = row.lesson_date;
  if (!date || date < today) return false;
  if ((row.billing_status || "unbilled") !== "unbilled") return false;
  if (!sameTime(row.start_time, before.start_time)) return false;
  if (row.recurring_occurrence_date && row.recurring_occurrence_date !== date) return false;
  return (
    date >= before.start_date &&
    (!before.end_date || date <= before.end_date) &&
    (before.days_of_week || []).includes(weekdayName(date))
  );
}

export function seriesLessonRow(coachId: string, seriesId: string, series: SeriesDetails, date: string) {
  const hourlyRate = series.hourly_rate != null && !Number.isNaN(Number(series.hourly_rate)) ? Number(series.hourly_rate) : null;
  return {
    coach_id: coachId,
    student_id: series.student_id,
    lesson_date: date,
    start_time: series.start_time,
    duration_minutes: Number(series.duration_minutes),
    lesson_type: series.title || null,
    hourly_rate: hourlyRate,
    rate: hourlyRate != null ? Number(((hourlyRate * Number(series.duration_minutes)) / 60).toFixed(2)) : null,
    billing_status: "unbilled",
    notes: series.notes || null,
    is_recurring: true,
    recurring_series_id: seriesId,
    recurring_occurrence_date: date,
    // Only when the series knows the column (before the SQL it's absent).
    ...(series.virtual_room_id !== undefined ? { virtual_room_id: series.virtual_room_id } : {}),
  };
}

export type SeriesWriteResult = {
  error: unknown;
  // Lesson ids added or removed, for the Google Calendar push.
  changedIds: string[];
};

/**
 * Creates or rebuilds a series' lesson rows. `before` is the series as it was
 * before an edit (null for a new series). `from` is where generation starts:
 * the start date for a new series, today for an edit.
 */
export async function writeSeriesLessons(options: {
  coachId: string;
  seriesId: string;
  series: SeriesDetails;
  before: SeriesShape | null;
  from: string;
}): Promise<SeriesWriteResult> {
  const { coachId, seriesId, series, before, from } = options;
  const today = todayString();
  const changedIds: string[] = [];

  let rows: SeriesLessonRow[];
  try {
    rows = await fetchAllRows<SeriesLessonRow>((rangeFrom, rangeTo) =>
      supabase
        .from("lessons")
        .select("id, lesson_date, start_time, billing_status, recurring_occurrence_date")
        .eq("coach_id", coachId)
        .eq("recurring_series_id", seriesId)
        .order("id", { ascending: true })
        .range(rangeFrom, rangeTo)
    );
  } catch (loadError) {
    return { error: loadError, changedIds };
  }

  const replace = before ? rows.filter((row) => isRegeneratableSeriesLesson(row, before, today)) : [];
  const replaceIds = new Set(replace.map((row) => row.id));

  if (replace.length > 0) {
    const { error } = await supabase.from("lessons").delete().in("id", [...replaceIds]).eq("coach_id", coachId);
    if (error) return { error, changedIds };
    changedIds.push(...replaceIds);
  }

  // A slot the coach kept (moved, invoiced, already happened) or deleted on
  // its own (a holiday) isn't refilled.
  const taken = new Set([
    ...(rows
      .filter((row) => !replaceIds.has(row.id))
      .map((row) => row.recurring_occurrence_date || row.lesson_date)
      .filter(Boolean) as string[]),
    ...(series.skipped_dates ?? []),
  ]);
  const dates = seriesOccurrences(series, from).filter((date) => !taken.has(date));
  if (dates.length === 0) return { error: null, changedIds };

  const { data: inserted, error } = await supabase
    .from("lessons")
    .insert(dates.map((date) => seriesLessonRow(coachId, seriesId, series, date)))
    .select("id");
  changedIds.push(...((inserted || []) as { id: string }[]).map((row) => row.id));
  return { error, changedIds };
}

/**
 * Stops a series: it leaves More > Recurring Lessons, and its upcoming
 * unbilled lessons are removed. Past, billed and paid lessons stay.
 */
export async function stopSeries(coachId: string, seriesId: string): Promise<SeriesWriteResult> {
  const today = todayString();
  const changedIds: string[] = [];

  const { error: deactivateError } = await supabase
    .from("recurring_lessons")
    .update({ active: false, updated_at: new Date().toISOString() })
    .eq("id", seriesId)
    .eq("coach_id", coachId);
  if (deactivateError) return { error: deactivateError, changedIds };

  const { data: upcoming, error: loadError } = await supabase
    .from("lessons")
    .select("id")
    .eq("coach_id", coachId)
    .eq("recurring_series_id", seriesId)
    .eq("billing_status", "unbilled")
    .gte("lesson_date", today);
  if (loadError) return { error: loadError, changedIds };

  const ids = ((upcoming || []) as { id: string }[]).map((row) => row.id);
  if (ids.length === 0) return { error: null, changedIds };
  const { error } = await supabase.from("lessons").delete().in("id", ids).eq("coach_id", coachId);
  if (!error) changedIds.push(...ids);
  return { error, changedIds };
}

// ── Skipped dates ──────────────────────────────────────────────────────────
// Deleting one lesson of a series remembers its date on the series, so an
// edit of the whole series later doesn't put it back. Every place that
// deletes a single lesson calls seriesSlotOf BEFORE deleting (the row is gone
// afterwards) and rememberSkippedDate after the delete succeeded.

export type SeriesSlot = { seriesId: string; date: string };

/** The series and original date of a lesson, or null if it isn't recurring. */
export async function seriesSlotOf(lessonId: string): Promise<SeriesSlot | null> {
  const { data } = await supabase
    .from("lessons")
    .select("recurring_series_id, recurring_occurrence_date, lesson_date")
    .eq("id", lessonId)
    .maybeSingle();
  const row = data as { recurring_series_id: string | null; recurring_occurrence_date: string | null; lesson_date: string | null } | null;
  const date = row?.recurring_occurrence_date || row?.lesson_date;
  return row?.recurring_series_id && date ? { seriesId: row.recurring_series_id, date } : null;
}

/**
 * Adds the date to the series' skipped dates. Never throws or shows an error:
 * the lesson is already deleted, and before the SQL has run (no
 * skipped_dates column) this quietly does nothing, exactly as before.
 */
export async function rememberSkippedDate(coachId: string, slot: SeriesSlot | null) {
  if (!slot) return;
  try {
    const { data, error } = await supabase
      .from("recurring_lessons")
      .select("skipped_dates")
      .eq("id", slot.seriesId)
      .eq("coach_id", coachId)
      .maybeSingle();
    if (error || !data) return;
    const skipped = ((data as { skipped_dates: string[] | null }).skipped_dates ?? []);
    if (skipped.includes(slot.date)) return;
    const { error: updateError } = await supabase
      .from("recurring_lessons")
      .update({ skipped_dates: [...skipped, slot.date].sort() })
      .eq("id", slot.seriesId)
      .eq("coach_id", coachId);
    if (updateError) console.log("Skipped date not saved:", updateError);
  } catch (err) {
    console.log("Skipped date not saved:", err);
  }
}

// Fire-and-forget push to Google Calendar (no-op if not connected). Never
// blocks or surfaces errors: a sync hiccup must not affect saving lessons.
export function pushLessonsToGoogle(ids: (string | undefined)[]) {
  const cleanIds = ids.filter(Boolean) as string[];
  if (cleanIds.length === 0) return;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  supabase.functions
    .invoke("google-calendar", { body: { action: "push", kind: "lesson", ids: cleanIds, timeZone } })
    .catch((err) => console.log("Google Calendar sync error:", err));
}
