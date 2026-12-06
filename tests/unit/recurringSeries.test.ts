import { test } from "node:test";
import assert from "node:assert/strict";
import { isRegeneratableSeriesLesson, seriesLessonRow, seriesOccurrences } from "../../src/lib/recurringSeries.ts";

const weekly = { frequency: "weekly", days_of_week: ["monday", "thursday"], start_date: "2026-10-05", end_date: "2026-10-22", start_time: "15:00" };

test("weekly series: every chosen weekday between the dates", () => {
  assert.deepEqual(seriesOccurrences(weekly), ["2026-10-05", "2026-10-08", "2026-10-12", "2026-10-15", "2026-10-19", "2026-10-22"]);
  assert.deepEqual(seriesOccurrences(weekly, "2026-10-14"), ["2026-10-15", "2026-10-19", "2026-10-22"]);
});

test("every-2-weeks series keeps its weeks when rebuilt from a later day", () => {
  const biweekly = { frequency: "biweekly", days_of_week: ["monday"], start_date: "2026-10-05", end_date: "2026-11-30" };
  const all = seriesOccurrences(biweekly);
  assert.deepEqual(all, ["2026-10-05", "2026-10-19", "2026-11-02", "2026-11-16", "2026-11-30"]);
  // Rebuilding on Oct 14 (an off week) must not move it to Oct 12 / 26.
  assert.deepEqual(seriesOccurrences(biweekly, "2026-10-14"), ["2026-10-19", "2026-11-02", "2026-11-16", "2026-11-30"]);
});

test("a series that starts in the future isn't filled in before its start", () => {
  const later = { ...weekly, start_date: "2026-11-02", end_date: "2026-11-12" };
  assert.deepEqual(seriesOccurrences(later, "2026-10-14"), ["2026-11-02", "2026-11-05", "2026-11-09", "2026-11-12"]);
});

test("only the series' own upcoming unbilled slots are rebuilt", () => {
  const today = "2026-10-14";
  const row = (lesson_date: string, extra: Record<string, unknown> = {}) =>
    ({ id: lesson_date, lesson_date, start_time: "15:00:00", billing_status: "unbilled", recurring_occurrence_date: lesson_date, ...extra });

  assert.equal(isRegeneratableSeriesLesson(row("2026-10-15"), weekly, today), true);
  assert.equal(isRegeneratableSeriesLesson(row("2026-10-12"), weekly, today), false, "past");
  assert.equal(isRegeneratableSeriesLesson(row("2026-10-15", { billing_status: "billed" }), weekly, today), false, "invoiced");
  assert.equal(isRegeneratableSeriesLesson(row("2026-10-15", { start_time: "17:00" }), weekly, today), false, "moved to another time");
  assert.equal(isRegeneratableSeriesLesson(row("2026-10-16", { recurring_occurrence_date: "2026-10-15" }), weekly, today), false, "moved to another day");
  assert.equal(isRegeneratableSeriesLesson(row("2026-10-21"), weekly, today), false, "not one of its weekdays");
});

test("a generated lesson copies the series, with its title as the lesson type", () => {
  const lesson = seriesLessonRow("coach-1", "series-1", {
    ...weekly, student_id: "student-2", title: "Piano", duration_minutes: 45, hourly_rate: 60, notes: null,
  }, "2026-10-15");
  assert.equal(lesson.lesson_type, "Piano");
  assert.equal(lesson.rate, 45);
  assert.equal(lesson.recurring_series_id, "series-1");
  assert.equal(lesson.recurring_occurrence_date, "2026-10-15");
  assert.equal(lesson.is_recurring, true);
});
