// "Any time" lessons: a lesson can have a date and a student but no time yet
// (Add lesson → "No set time"; start_time is null — supabase/sql/lessons_any_time.sql).
// They're listed at the top of their day, and shown as "Any time".

export const ANY_TIME = "Any time";

/** "3:30 PM", or "Any time" for a lesson without a time. */
export function formatLessonTime(time: string | null | undefined) {
  if (!time) return ANY_TIME;
  const [hours, minutes] = time.slice(0, 5).split(":").map(Number);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return ANY_TIME;
  const period = hours >= 12 ? "PM" : "AM";
  const display = hours % 12 === 0 ? 12 : hours % 12;
  return `${display}:${String(minutes).padStart(2, "0")} ${period}`;
}

type Timed = { lesson_date?: string | null; start_time?: string | null };

/** Earliest first by date, then "Any time" lessons, then by time. */
export function compareLessonTimes(a: Timed, b: Timed) {
  const byDate = (a.lesson_date || "").localeCompare(b.lesson_date || "");
  if (byDate !== 0) return byDate;
  // "" (no time) sorts before every "HH:MM".
  return (a.start_time || "").slice(0, 5).localeCompare((b.start_time || "").slice(0, 5));
}
