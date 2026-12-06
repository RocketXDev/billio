import { test } from "node:test";
import assert from "node:assert/strict";
import { groupInvoiceArchive, invoiceArchiveDate } from "../../src/lib/invoiceArchive.ts";

const inv = (id: string, lessonDates: string[], extra: Record<string, unknown> = {}) => ({
  id,
  created_at: "2026-12-01T10:00:00Z",
  invoice_lessons: lessonDates.map((lesson_date) => ({ lessons: { lesson_date } })),
  ...extra,
});

test("invoices are filed by year, then January to December, oldest first", () => {
  const archive = groupInvoiceArchive([
    inv("jan27", ["2027-01-12"]),
    inv("mar26", ["2026-03-20"]),
    inv("jan26", ["2026-01-05"]),
    inv("dec26", ["2026-12-02"]),
    inv("mar26b", ["2026-03-02"]),
  ]);

  assert.deepEqual(archive.map((y) => [y.year, y.count]), [["2026", 4], ["2027", 1]]);
  assert.deepEqual(archive[0].months.map((m) => m.label), ["January", "March", "December"], "empty months skipped, order kept");
  assert.deepEqual(archive[1].months.map((m) => m.label), ["January"]);
  assert.deepEqual(archive[1].months[0].weeks[0].invoices.map((i) => i.id), ["jan27"], "January 2027 isn't mixed with January 2026");

  const march = archive[0].months[1];
  assert.equal(march.count, 2);
  assert.deepEqual(march.weeks.map((w) => w.label), ["Mar 1 – Mar 7", "Mar 15 – Mar 21"]);
  assert.deepEqual(march.weeks.map((w) => w.invoices[0].id), ["mar26b", "mar26"]);
});

test("an invoice is filed under its first lesson, else its period, issue or creation date", () => {
  assert.equal(invoiceArchiveDate(inv("a", ["2026-05-20", "2026-05-03"])), "2026-05-03");
  assert.equal(invoiceArchiveDate(inv("b", [], { period_start: "2026-04-01" })), "2026-04-01");
  assert.equal(invoiceArchiveDate(inv("c", [], { issue_date: "2026-02-10" })), "2026-02-10");
  assert.equal(invoiceArchiveDate(inv("d", [])), "2026-12-01");
  assert.equal(invoiceArchiveDate({ invoice_lessons: [] }), null);
});

test("the last week of a month runs to the month's end", () => {
  const archive = groupInvoiceArchive([inv("feb", ["2026-02-27"])]);
  assert.equal(archive[0].months[0].weeks[0].label, "Feb 22 – Feb 28");
});
