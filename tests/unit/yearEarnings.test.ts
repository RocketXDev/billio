// Earnings dashboard: totals for an earlier year (Year to Date arrows).
import { test } from "node:test";
import assert from "node:assert/strict";
import { yearRange, yearTotals } from "../../src/lib/yearEarnings.ts";

test("year totals: paid revenue, every lesson counted, average over months with revenue", () => {
  const t = yearTotals([
    { lesson_date: "2026-01-05", rate: 60, billing_status: "paid" },
    { lesson_date: "2026-01-12", rate: "40.5", billing_status: "paid" },
    { lesson_date: "2026-03-02", rate: 80, billing_status: "paid" },
    { lesson_date: "2026-03-09", rate: 80, billing_status: "billed" },
    { lesson_date: "2026-11-30", rate: 50, billing_status: "unbilled" },
    { lesson_date: "2026-12-01", rate: null, billing_status: "paid" },
  ]);
  assert.equal(t.revenue, 180.5);
  assert.equal(t.count, 6);
  assert.equal(t.monthsWithRevenue, 3); // Jan, Mar, Dec (a paid lesson with no rate still counts its month, as in SQL)
  assert.ok(Math.abs(t.avgMonthly - 180.5 / 3) < 1e-9);
});

test("year totals: a year with no lessons is all zeros", () => {
  assert.deepEqual(yearTotals([]), { revenue: 0, count: 0, monthsWithRevenue: 0, avgMonthly: 0 });
});

test("year range: from the first lesson's year to this year", () => {
  assert.deepEqual(yearRange("2025-09-14", 2027), { first: 2025, last: 2027 });
  assert.deepEqual(yearRange(null, 2027), { first: 2027, last: 2027 });
  assert.deepEqual(yearRange("2028-01-01", 2027), { first: 2027, last: 2027 }, "future-only lessons don't open future years");
});
