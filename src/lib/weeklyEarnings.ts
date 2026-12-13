// Earnings dashboard: the weeks of one month (Monday–Sunday, cut at the
// month's edges so the weeks add up to the month), from that month's lessons.
//   taught    lessons up to today (what the coach has earned that week)
//   paid      the part of `taught` that's been paid
//   scheduled lessons later this week / in later weeks (not earned yet)

export type WeekEarnings = {
  from: string; // YYYY-MM-DD, first day of the week inside the month
  to: string; // YYYY-MM-DD, last day inside the month
  label: string; // "Dec 7 – 13"
  taught: number;
  taughtCount: number;
  paid: number;
  scheduled: number;
  scheduledCount: number;
  isCurrent: boolean;
  isFuture: boolean; // starts after today
};

type LessonLike = { lesson_date?: string | null; rate?: number | string | null; billing_status?: string | null };

function dateString(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function shortLabel(from: string, to: string) {
  const start = new Date(`${from}T00:00:00`);
  const end = new Date(`${to}T00:00:00`);
  const month = start.toLocaleDateString("en-US", { month: "short" });
  return from === to ? `${month} ${start.getDate()}` : `${month} ${start.getDate()} – ${end.getDate()}`;
}

/** month "YYYY-MM", today "YYYY-MM-DD" (the coach's local date). */
export function weeklyEarnings(month: string, lessons: LessonLike[], today: string): WeekEarnings[] {
  const [year, monthNumber] = month.split("-").map(Number);
  const lastDay = new Date(year, monthNumber, 0).getDate();
  const weeks: WeekEarnings[] = [];

  let day = 1;
  while (day <= lastDay) {
    const start = new Date(year, monthNumber - 1, day);
    // Days until Sunday (getDay: 0 = Sunday).
    const toSunday = (7 - start.getDay()) % 7;
    const endDay = Math.min(day + toSunday, lastDay);
    const from = dateString(start);
    const to = dateString(new Date(year, monthNumber - 1, endDay));
    weeks.push({
      from,
      to,
      label: shortLabel(from, to),
      taught: 0,
      taughtCount: 0,
      paid: 0,
      scheduled: 0,
      scheduledCount: 0,
      isCurrent: from <= today && today <= to,
      isFuture: from > today,
    });
    day = endDay + 1;
  }

  for (const lesson of lessons) {
    const date = lesson.lesson_date || "";
    const week = weeks.find((w) => w.from <= date && date <= w.to);
    if (!week) continue;
    const amount = Number(lesson.rate) || 0;
    if (date <= today) {
      week.taught += amount;
      week.taughtCount += 1;
      if (lesson.billing_status === "paid") week.paid += amount;
    } else {
      week.scheduled += amount;
      week.scheduledCount += 1;
    }
  }

  // Cents, not float noise (0.1 + 0.2).
  for (const week of weeks) {
    week.taught = Math.round(week.taught * 100) / 100;
    week.paid = Math.round(week.paid * 100) / 100;
    week.scheduled = Math.round(week.scheduled * 100) / 100;
  }
  return weeks;
}
