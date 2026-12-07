import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanName, matchStudent, parseDate, parseLessonRows, parseLessons, parseTime, splitRows } from "../../src/lib/lessonImport.ts";

const opts = { stripNotes: true, shortHoursArePm: true, baseDate: "2026-10-14" };
const pick = (text: string, o = opts) => parseLessonRows(text, o).map((r) => [r.time, r.name, r.date, r.duration]);

test("time and name pasted from Excel (tabs), with notes after a dash", () => {
  assert.deepEqual(pick("9:00\tEllie-foxtrot\n9:30\tMax - waltz\n10:00 AM\tSofia (tango)"), [
    ["09:00", "Ellie", null, null],
    ["09:30", "Max", null, null],
    ["10:00", "Sofia", null, null],
  ]);
});

test("a CSV with a header row, columns in any order", () => {
  assert.deepEqual(pick("Student,Time,Date,Duration\nEllie-foxtrot,4:30 PM,10/16/2026,45 min\nMax,17:15,Oct 17,30"), [
    ["16:30", "Ellie", "2026-10-16", 45],
    ["17:15", "Max", "2026-10-17", 30],
  ]);
});

test("name first, time second, no header; semicolons; blank and title rows ignored", () => {
  assert.deepEqual(pick("Monday schedule;;\n\nEllie-foxtrot;9am\nMax;9.45\n;;"), [
    [null, "Monday schedule", null, null],
    ["09:00", "Ellie", null, null],
    ["09:45", "Max", null, null],
  ]);
});

test("a day heading dates the rows under it", () => {
  assert.deepEqual(pick("Thursday\n9:00,Ellie\nFriday\n9:00,Max\n10/20,\n9:00,Sofia"), [
    ["09:00", "Ellie", "2026-10-15", null],
    ["09:00", "Max", "2026-10-16", null],
    ["09:00", "Sofia", "2026-10-20", null],
  ]);
});

test("time ranges and end times give the duration", () => {
  assert.deepEqual(pick("9:00-9:45,Ellie\n3:00 - 4:00 PM,Max\n10:00,10:30,Sofia"), [
    ["09:00", "Ellie", null, 45],
    ["15:00", "Max", null, 60],
    ["10:00", "Sofia", null, 30],
  ]);
});

test("time and name in one cell", () => {
  assert.deepEqual(pick("9:00 Ellie-foxtrot\n2:30pm Max Diaz"), [
    ["09:00", "Ellie", null, null],
    ["14:30", "Max Diaz", null, null],
  ]);
});

test("times without AM/PM: 1–6 follow the coach's choice, 7–12 and 13–23 are clear", () => {
  assert.deepEqual(parseTime("3:00", true), { minutes: 15 * 60, ambiguous: true });
  assert.deepEqual(parseTime("5:30", false), { minutes: 5 * 60 + 30, ambiguous: true });
  assert.deepEqual(parseTime("9:15", true), { minutes: 9 * 60 + 15, ambiguous: false });
  assert.deepEqual(parseTime("12:00", true), { minutes: 12 * 60, ambiguous: false });
  assert.deepEqual(parseTime("12:30 AM", true), { minutes: 30, ambiguous: false });
  assert.deepEqual(parseTime("18:00", true), { minutes: 18 * 60, ambiguous: false });
  assert.deepEqual(parseTime("9:00:00 AM", true), { minutes: 9 * 60, ambiguous: false });
  assert.equal(parseTime("45", true), null, "a bare number is not a time");
  assert.equal(parseTime("13:00 PM", true), null);
});

test("dates in common formats and weekdays", () => {
  assert.equal(parseDate("2026-11-03", "2026-10-14"), "2026-11-03");
  assert.equal(parseDate("11/3/26", "2026-10-14"), "2026-11-03");
  assert.equal(parseDate("11/3", "2026-10-14"), "2026-11-03");
  assert.equal(parseDate("Nov 3rd", "2026-10-14"), "2026-11-03");
  assert.equal(parseDate("Tue, November 3, 2026", "2026-10-14"), "2026-11-03");
  assert.equal(parseDate("3 Nov 2026", "2026-10-14"), "2026-11-03");
  assert.equal(parseDate("Friday", "2026-10-14"), "2026-10-16", "the Friday on or after the import date");
  assert.equal(parseDate("wed", "2026-10-14"), "2026-10-14");
  assert.equal(parseDate("2/30/2026", "2026-10-14"), null);
  assert.equal(parseDate("Ellie", "2026-10-14"), null);
});

test("name cleaning, and keeping hyphens when asked", () => {
  assert.equal(cleanName("  Ellie-foxtrot ", true), "Ellie");
  assert.equal(cleanName("Ellie – foxtrot", true), "Ellie");
  assert.equal(cleanName("Ellie / rink 2", true), "Ellie");
  assert.equal(cleanName("Ellie: foxtrot", true), "Ellie");
  assert.equal(cleanName("Ava Parker", true), "Ava Parker");
  assert.equal(cleanName("Mary-Jane Smith", false), "Mary-Jane Smith");
  assert.equal(cleanName('"Max"', true), "Max");
});

test("quoted CSV cells keep their commas", () => {
  assert.deepEqual(splitRows('9:00,"Parker, Ava"\n').map((r) => r.cells), [["9:00", "Parker, Ava"]]);
});

test("names match the coach's students by full name or a unique first name", () => {
  const students = [{ id: "1", name: "Ellie Parker" }, { id: "2", name: "Max Diaz" }, { id: "3", name: "Max Chen" }, { id: "4", name: "Sofia" }];
  assert.equal(matchStudent("ellie", students)?.id, "1");
  assert.equal(matchStudent("ELLIE PARKER", students)?.id, "1");
  assert.equal(matchStudent("Max", students), null, "two Maxes: a new student rather than a guess");
  assert.equal(matchStudent("Sofia", students)?.id, "4");
  assert.equal(matchStudent("Ellie Smith", students), null);
});

// Shaped like a real coach's weekly sheet: days across, 15-minute slots down,
// an unlabelled totals column, a stray "]" and blank separator rows.
const WEEK = [
  ",Sunday,Monday,Tuesday,Wednesday,Thursday,Friday,",
  ",,,,,,,",
  "5:30am,,],,,,Zoe - QS,",
  "5:45,,Ana - Paso & Starlight,,Ana - Paso & Starlight,,Kim - 14,",
  "6:00,,Ana - Paso & Starlight,,Ida - West,,,",
  "6:15,,Zoe - QS,Eli - Rocker,,,,40",
  ",,,,,,,",
  "3:15 PM,,Finn - Can & RB,,,Vi - RB,,",
  "4:00,,,Lou Park ,,,,27",
  "4:45,,Mae Fox- Tango,,,,,",
  "5:00,,Mae Fox - Tango,,,,,",
  "7:30pm,,,,,,,",
  "7:45,,,,Gia - Paso,,,3",
].join("\n");

test("a weekly grid: one lesson per filled cell, on its day's date", () => {
  const { rows, week } = parseLessons(WEEK, { ...opts, baseDate: "2026-12-06" });
  assert.deepEqual(week, { start: "2026-12-06", end: "2026-12-11" });
  const got = rows.map((r) => `${r.date} ${r.time} ${r.name} ${r.duration}`);
  assert.deepEqual(got, [
    "2026-12-07 05:45 Ana 30",
    "2026-12-07 06:15 Zoe 15",
    "2026-12-07 15:15 Finn 15",
    "2026-12-07 16:45 Mae Fox 30",
    "2026-12-08 06:15 Eli 15",
    "2026-12-08 16:00 Lou Park 15",
    "2026-12-09 05:45 Ana 15",
    "2026-12-09 06:00 Ida 15",
    "2026-12-09 19:45 Gia 15",
    "2026-12-10 15:15 Vi 15",
    "2026-12-11 05:30 Zoe 15",
    "2026-12-11 05:45 Kim 15",
  ]);
  assert.ok(!rows.some((r) => /monday|sunday|\]/i.test(r.name)), "headings and stray marks aren't students");
  assert.ok(!rows.some((r) => r.ambiguousTime), "every time follows the AM/PM written above it");
});

test("a weekly grid's weekdays land in the week of the chosen date, or on the dates in its headings", () => {
  const fromWednesday = parseLessons(WEEK, { ...opts, baseDate: "2026-12-02" });
  assert.deepEqual(fromWednesday.week, { start: "2026-12-06", end: "2026-12-11" }, "the next Sunday on or after");
  const dated = parseLessons("Time,Mon 12/14,Tue 12/15\n4:00 PM,Ana,Eli", opts);
  assert.deepEqual(dated.rows.map((r) => `${r.date} ${r.time} ${r.name}`), ["2026-12-14 16:00 Ana", "2026-12-15 16:00 Eli"]);
});

test("times without AM/PM follow the row above", () => {
  assert.deepEqual(parseTime("5:45", true, 5 * 60 + 30), { minutes: 5 * 60 + 45, ambiguous: false });
  assert.deepEqual(parseTime("7:45", true, 19 * 60 + 30), { minutes: 19 * 60 + 45, ambiguous: false });
  assert.deepEqual(parseTime("1:00", true, 12 * 60 + 45), { minutes: 13 * 60, ambiguous: false });
  // Too far from the row above: back to the usual rule.
  assert.deepEqual(parseTime("3:00", true, 7 * 60), { minutes: 15 * 60, ambiguous: true });
});
