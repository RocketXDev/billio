// Earnings dashboard: weekly earnings within a month.
import { test } from "node:test";
import assert from "node:assert/strict";
import { weeklyEarnings } from "../../src/lib/weeklyEarnings.ts";

test("weeks run Monday to Sunday and are cut at the month's edges", () => {
  // December 2026 starts on a Tuesday and ends on a Thursday.
  const weeks = weeklyEarnings("2026-12", [], "2026-12-13");
  assert.deepEqual(weeks.map((w) => [w.from, w.to]), [
    ["2026-12-01", "2026-12-06"],
    ["2026-12-07", "2026-12-13"],
    ["2026-12-14", "2026-12-20"],
    ["2026-12-21", "2026-12-27"],
    ["2026-12-28", "2026-12-31"],
  ]);
  assert.deepEqual(weeks.map((w) => w.label), ["Dec 1 – 6", "Dec 7 – 13", "Dec 14 – 20", "Dec 21 – 27", "Dec 28 – 31"]);
  assert.deepEqual(weeks.map((w) => w.isCurrent), [false, true, false, false, false]);
  assert.deepEqual(weeks.map((w) => w.isFuture), [false, false, true, true, true]);
});

test("a month starting on a Sunday has a one-day first week", () => {
  const weeks = weeklyEarnings("2026-11", [], "2026-12-13");
  assert.deepEqual(weeks[0], { ...weeks[0], from: "2026-11-01", to: "2026-11-01", label: "Nov 1" });
  assert.equal(weeks.at(-1)!.to, "2026-11-30");
});

test("lessons up to today are earned (and paid ones counted), later ones are scheduled", () => {
  const lessons = [
    { lesson_date: "2026-12-02", rate: 60, billing_status: "paid" },
    { lesson_date: "2026-12-05", rate: "45.5", billing_status: "billed" },
    { lesson_date: "2026-12-13", rate: 0.1, billing_status: "paid" },
    { lesson_date: "2026-12-13", rate: 0.2, billing_status: "unbilled" },
    { lesson_date: "2026-12-14", rate: 70, billing_status: "unbilled" },
    { lesson_date: "2026-11-30", rate: 999, billing_status: "paid" }, // other month
  ];
  const [w1, w2, w3] = weeklyEarnings("2026-12", lessons, "2026-12-13");
  assert.deepEqual([w1.taught, w1.taughtCount, w1.paid, w1.scheduled], [105.5, 2, 60, 0]);
  assert.deepEqual([w2.taught, w2.taughtCount, w2.paid], [0.3, 2, 0.1]);
  assert.deepEqual([w3.taught, w3.scheduled, w3.scheduledCount], [0, 70, 1]);
});
