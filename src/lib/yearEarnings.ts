// Earnings dashboard: totals for one calendar year, for the Year to Date
// section's back and forward arrows. The current year comes from the
// get_earnings_summary RPC; earlier years are added up here from that year's
// lessons, with the same rules the RPC uses:
//   revenue            = sum of rate for paid lessons
//   count              = every lesson dated in the year
//   monthsWithRevenue  = months that have at least one paid lesson
//   avgMonthly         = revenue / monthsWithRevenue (0 when none)

export type YearLesson = { lesson_date: string; rate: number | string | null; billing_status: string | null };

export type YearTotals = { revenue: number; count: number; monthsWithRevenue: number; avgMonthly: number };

export function yearTotals(lessons: YearLesson[]): YearTotals {
  let revenue = 0;
  const paidMonths = new Set<string>();
  for (const l of lessons) {
    if (l.billing_status !== "paid") continue;
    revenue += Number(l.rate) || 0;
    paidMonths.add(String(l.lesson_date).slice(0, 7));
  }
  const monthsWithRevenue = paidMonths.size;
  return {
    revenue: Math.round(revenue * 100) / 100,
    count: lessons.length,
    monthsWithRevenue,
    avgMonthly: monthsWithRevenue > 0 ? revenue / monthsWithRevenue : 0,
  };
}

/** The years the arrows can reach: from the first lesson's year to this year. */
export function yearRange(firstLessonDate: string | null | undefined, currentYear: number) {
  const first = firstLessonDate ? Number(String(firstLessonDate).slice(0, 4)) : currentYear;
  return { first: Number.isFinite(first) ? Math.min(first, currentYear) : currentYear, last: currentYear };
}
