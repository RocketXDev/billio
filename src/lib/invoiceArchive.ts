// Past Invoices on the Invoices page: grouped by year, then month (January to
// December, months without invoices left out), then the week buckets of that
// month (1–7, 8–14, 15–21, 22–end). Everything is in date order, oldest
// first, so January 2027 never lands next to January 2026.
//
// An invoice is filed under its first lesson's date, else its period start,
// issue date or creation date.

type ArchiveInvoice = {
  created_at?: string | null;
  issue_date?: string | null;
  period_start?: string | null;
  invoice_lessons?: { lessons?: { lesson_date?: string | null } | null }[] | null;
};

export type ArchiveWeek<T> = { key: string; label: string; invoices: T[] };
export type ArchiveMonth<T> = { key: string; label: string; count: number; weeks: ArchiveWeek<T>[] };
export type ArchiveYear<T> = { year: string; count: number; months: ArchiveMonth<T>[] };

const VALID_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function invoiceArchiveDate(invoice: ArchiveInvoice): string | null {
  const lessonDates = (invoice.invoice_lessons || [])
    .map((link) => link?.lessons?.lesson_date)
    .filter((date): date is string => !!date && VALID_DATE.test(date.slice(0, 10)))
    .map((date) => date.slice(0, 10))
    .sort();
  if (lessonDates[0]) return lessonDates[0];
  for (const raw of [invoice.period_start, invoice.issue_date, invoice.created_at]) {
    const date = (raw || "").slice(0, 10);
    if (VALID_DATE.test(date)) return date;
  }
  return null;
}

function weekBucket(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  const start = day <= 7 ? 1 : day <= 14 ? 8 : day <= 21 ? 15 : 22;
  const end = start === 22 ? new Date(year, month, 0).getDate() : start + 6;
  const short = (d: number) => new Date(year, month - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return { key: `${date.slice(0, 8)}${String(start).padStart(2, "0")}`, label: `${short(start)} – ${short(end)}` };
}

export function groupInvoiceArchive<T extends ArchiveInvoice>(invoices: T[]): ArchiveYear<T>[] {
  const dated = invoices
    .map((invoice) => ({ invoice, date: invoiceArchiveDate(invoice) }))
    // Undated invoices (shouldn't happen: every invoice has created_at) go last.
    .sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999"));

  const years: ArchiveYear<T>[] = [];
  for (const { invoice, date } of dated) {
    const yearKey = date ? date.slice(0, 4) : "No date";
    let year = years[years.length - 1];
    if (!year || year.year !== yearKey) {
      year = { year: yearKey, count: 0, months: [] };
      years.push(year);
    }

    const monthKey = date ? date.slice(0, 7) : "undated";
    let month = year.months[year.months.length - 1];
    if (!month || month.key !== monthKey) {
      month = {
        key: monthKey,
        label: date ? new Date(`${monthKey}-01T00:00:00`).toLocaleDateString("en-US", { month: "long" }) : "No date",
        count: 0,
        weeks: [],
      };
      year.months.push(month);
    }

    const bucket = date ? weekBucket(date) : { key: "undated", label: "No date" };
    let week = month.weeks[month.weeks.length - 1];
    if (!week || week.key !== bucket.key) {
      week = { ...bucket, invoices: [] };
      month.weeks.push(week);
    }

    week.invoices.push(invoice);
    month.count++;
    year.count++;
  }
  return years;
}
