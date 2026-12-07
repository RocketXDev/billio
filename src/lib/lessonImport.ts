// Reading lessons out of a spreadsheet (Lessons → Add → Import from a
// spreadsheet). Built to be forgiving, because every coach's sheet looks
// different:
//
// - a CSV file, or rows copied straight out of Excel / Google Sheets (tabs),
//   or semicolon-separated files from European Excel
// - a header row is optional; when there is one ("Time", "Name", "Date",
//   "Duration"…) it's used, otherwise each cell is recognised by what it looks
//   like: a time, a time range, a date, a weekday, a number of minutes, a name
// - a row with only a date or weekday ("Monday") dates the rows below it
// - weekly grids: days across the top ("Sunday", "Mon", "12/7"), times down
//   the side, names in the cells; one name over back-to-back slots is one
//   longer lesson, and columns that aren't days (totals…) are ignored
// - a time without AM/PM follows the times above it ("5:30am", "5:45")
// - "9:00", "09:00", "9am", "9:00 AM", "9.30", "14:30", "9:00-9:30"
// - time and name in one cell: "9:00 Ellie-foxtrot"
// - names cleaned of extra notes: "Ellie-foxtrot", "Ellie (foxtrot)",
//   "Ellie / foxtrot" → "Ellie" (can be switched off for hyphenated names)
//
// Pure functions, no Supabase, so tests/unit can run them directly.

export type ImportedRow = {
  // Unique per lesson ("line" or "line:column" in a weekly grid).
  id: string;
  // Line in the original text (1-based), for messages.
  line: number;
  // Name exactly as found, and after cleaning.
  rawName: string;
  name: string;
  // "HH:MM" 24-hour, or null when the row has no time.
  time: string | null;
  // True when the time had no AM/PM and was read using the 1–6 o'clock rule.
  ambiguousTime: boolean;
  // "YYYY-MM-DD" from the row, or null (the import's chosen date is used).
  date: string | null;
  // Minutes from the row (a duration column, a range, an end time), or null.
  duration: number | null;
};

export type ParseOptions = {
  // Cut "-foxtrot", "(foxtrot)", "/ foxtrot"… off names.
  stripNotes: boolean;
  // Times without AM/PM from 1:00 to 6:59: afternoon (true) or morning.
  shortHoursArePm: boolean;
  // The import's date, for weekday cells ("Monday" → that week's Monday on or
  // after it) and dates without a year.
  baseDate: string;
};

const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

// ── Splitting the text into cells ──────────────────────────────────────────

function detectDelimiter(text: string) {
  const firstLines = text.split(/\r?\n/).filter((line) => line.trim()).slice(0, 5).join("\n");
  if (firstLines.includes("\t")) return "\t";
  const count = (c: string) => firstLines.split(c).length - 1;
  return count(";") > count(",") ? ";" : ",";
}

/** Rows of trimmed cells, quotes understood, empty rows dropped. */
export function splitRows(text: string): { line: number; cells: string[] }[] {
  const delimiter = detectDelimiter(text);
  const rows: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let field = "";
  let inQuotes = false;
  let line = 1;
  let rowLine = 1;

  const endRow = () => {
    cells.push(field);
    const trimmed = cells.map((c) => c.replace(/\u00a0/g, " ").trim());
    if (trimmed.some(Boolean)) rows.push({ line: rowLine, cells: trimmed });
    cells = [];
    field = "";
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') inQuotes = false;
      else { if (char === "\n") line++; field += char; }
      continue;
    }
    if (char === '"' && field.trim() === "") { inQuotes = true; field = ""; continue; }
    if (char === delimiter) { cells.push(field); field = ""; continue; }
    if (char === "\r") continue;
    if (char === "\n") { endRow(); line++; rowLine = line; continue; }
    field += char;
  }
  endRow();
  return rows;
}

// ── Recognising cells ──────────────────────────────────────────────────────

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * "9:00", "09:00:00", "9am", "9 AM", "9:30 p.m.", "9.30", "14:30", "9h30".
 * Returns minutes since midnight and whether AM/PM had to be guessed.
 *
 * `previous` is the time just above it in the sheet: a time without AM/PM
 * continues from it ("5:30am", then "5:45" is morning; "7:30pm", then "7:45"
 * is evening) when that reading moves forward by at most 4 hours.
 */
export function parseTime(
  value: string,
  shortHoursArePm: boolean,
  previous: number | null = null,
): { minutes: number; ambiguous: boolean } | null {
  const match = value
    .trim()
    .toLowerCase()
    .match(/^(\d{1,2})(?:[:.h](\d{2}))?(?::\d{2})?\s*(a\.?m\.?|p\.?m\.?|a|p)?$/);
  if (!match) return null;
  const [, h, m, meridiem] = match;
  // A bare number ("9", "45") is not a time unless it says am/pm.
  if (m === undefined && !meridiem) return null;
  let hour = Number(h);
  const minute = m === undefined ? 0 : Number(m);
  if (minute > 59) return null;

  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    const pm = meridiem.startsWith("p");
    if (hour === 12) hour = pm ? 12 : 0;
    else if (pm) hour += 12;
    return { minutes: hour * 60 + minute, ambiguous: false };
  }
  if (hour > 23) return null;
  if (previous !== null && hour >= 1 && hour <= 12) {
    const morning = (hour % 12) * 60 + minute;
    const fits = [morning, morning + 12 * 60]
      .filter((t) => t >= previous && t - previous <= 4 * 60)
      .sort((a, b) => a - b)[0];
    if (fits !== undefined) return { minutes: fits, ambiguous: false };
  }
  // No AM/PM: 13–23 and 0 are clear; 7–11 read as morning, 12 as noon;
  // 1–6 depend on the coach's answer (afternoon lessons vs early ice time).
  if (hour >= 1 && hour <= 6) {
    return { minutes: (shortHoursArePm ? hour + 12 : hour) * 60 + minute, ambiguous: true };
  }
  return { minutes: hour * 60 + minute, ambiguous: false };
}

/** "9:00-9:30", "9 - 9:45am", "3:00–4:00 PM". */
function parseTimeRange(value: string, shortHoursArePm: boolean) {
  const parts = value.split(/\s*(?:-|–|—|to)\s*/i);
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const endMeridiem = parts[1].trim().toLowerCase().match(/(a\.?m\.?|p\.?m\.?|a|p)$/)?.[1];
  // "9 - 9:45am": the start borrows the end's AM/PM, and a bare hour is fine.
  const startText = /[ap]/i.test(parts[0]) || !endMeridiem ? parts[0] : `${parts[0]} ${endMeridiem}`;
  const start = parseTime(startText, shortHoursArePm) ?? (endMeridiem ? null : parseTime(`${parts[0]}:00`, shortHoursArePm));
  const end = parseTime(parts[1], shortHoursArePm);
  if (!start || !end) return null;
  let duration = end.minutes - start.minutes;
  if (duration <= 0 && start.ambiguous && !end.ambiguous) duration += 12 * 60;
  if (duration <= 0 || duration > 6 * 60) return null;
  return { start, duration };
}

function isoDate(year: number, month: number, day: number) {
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

/**
 * "2026-10-14", "10/14/2026", "10/14/26", "10/14", "Oct 14", "October 14, 2026",
 * "14 Oct 2026", and weekdays ("Monday", "Mon") → the first such day on or
 * after the base date. Month/day order is US (10/14).
 */
export function parseDate(value: string, baseDate: string): string | null {
  const text = value.trim().toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, "$1").replace(/,/g, " ").replace(/\s+/g, " ");
  const baseYear = Number(baseDate.slice(0, 4));

  let m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));

  m = text.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/);
  if (m) {
    const year = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : baseYear;
    return isoDate(year, Number(m[1]), Number(m[2]));
  }

  const monthIndex = (word: string) => MONTHS.indexOf(word.slice(0, 3)) + 1;
  // Optional weekday in front: "Mon Oct 14".
  const withoutWeekday = text.replace(/^(sun|mon|tue|wed|thu|fri|sat)[a-z]*\.?\s+(?=[a-z])/, "");
  m = withoutWeekday.match(/^([a-z]{3,9})\.? (\d{1,2})(?: (\d{4}))?$/);
  if (m && monthIndex(m[1]) > 0) return isoDate(m[3] ? Number(m[3]) : baseYear, monthIndex(m[1]), Number(m[2]));
  m = withoutWeekday.match(/^(\d{1,2}) ([a-z]{3,9})\.?(?: (\d{4}))?$/);
  if (m && monthIndex(m[2]) > 0) return isoDate(m[3] ? Number(m[3]) : baseYear, monthIndex(m[2]), Number(m[1]));

  const weekday = DAY_NAMES.findIndex((day) => text === day || (text.length >= 3 && day.startsWith(text.replace(/\.$/, ""))));
  if (weekday >= 0) {
    const base = new Date(`${baseDate}T00:00:00`);
    base.setDate(base.getDate() + ((weekday - base.getDay() + 7) % 7));
    return `${base.getFullYear()}-${pad(base.getMonth() + 1)}-${pad(base.getDate())}`;
  }
  return null;
}

/** "30", "30 min", "45m", "1h", "1 hr", "1.5 hours", "90 minutes". */
function parseDuration(value: string): number | null {
  const m = value.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?)?$/);
  if (!m) return null;
  const amount = Number(m[1]);
  const minutes = m[2]?.startsWith("h") ? amount * 60 : amount;
  return minutes >= 5 && minutes <= 360 ? Math.round(minutes) : null;
}

/**
 * "Ellie-foxtrot", "Ellie - foxtrot", "Ellie (foxtrot)", "Ellie / foxtrot",
 * "Ellie: foxtrot", "Ellie | foxtrot" → "Ellie". Spaces tidied either way.
 */
export function cleanName(raw: string, stripNotes: boolean) {
  let name = raw.replace(/\s+/g, " ").trim().replace(/^["']|["']$/g, "");
  if (stripNotes) name = name.split(/\s*(?:[-–—(/:|\\[]|\s\+\s)/)[0];
  return name.replace(/[\s.,;:*#]+$/g, "").trim();
}

// ── Rows ───────────────────────────────────────────────────────────────────

type Column = "time" | "name" | "date" | "duration" | "end";

const HEADER_WORDS: [Column, RegExp][] = [
  ["end", /^(end|end time|finish|until|to)$/],
  ["time", /^(time|start|start time|lesson time|from|slot|hour)$/],
  ["date", /^(date|day|lesson date|weekday)$/],
  ["duration", /^(duration|length|minutes|mins|min|lesson length)$/],
  ["name", /^(name|student|student name|skater|swimmer|client|who|full name|first name)$/],
];

function headerColumns(cells: string[]): Map<number, Column> | null {
  const map = new Map<number, Column>();
  cells.forEach((cell, i) => {
    const key = cell.toLowerCase().replace(/[^a-z ]/g, "").trim();
    const hit = HEADER_WORDS.find(([, re]) => re.test(key));
    if (hit && ![...map.values()].includes(hit[0])) map.set(i, hit[0]);
  });
  // A real header names at least the name or the time.
  return [...map.values()].some((c) => c === "name" || c === "time") ? map : null;
}

function looksLikeName(cell: string) {
  return /[a-zA-ZÀ-ɏ]/.test(cell) && cell.length <= 80;
}

export type ParsedSheet = {
  rows: ImportedRow[];
  // Set for a weekly grid: the dates its first and last day columns landed on.
  week: { start: string; end: string } | null;
};

/** Reads a sheet, as a weekly grid or as one lesson per row. */
export function parseLessons(text: string, options: ParseOptions): ParsedSheet {
  const rows = splitRows(text);
  if (rows.length === 0) return { rows: [], week: null };
  const grid = findDayHeader(rows, options.baseDate);
  if (grid) return parseGrid(rows.slice(grid.index + 1), grid.days, options);
  return { rows: parseList(rows, options), week: null };
}

/** The lessons only (see parseLessons). */
export function parseLessonRows(text: string, options: ParseOptions): ImportedRow[] {
  return parseLessons(text, options).rows;
}

// One lesson per row. Rows with neither a time nor a name are dropped.
function parseList(rows: { line: number; cells: string[] }[], options: ParseOptions): ImportedRow[] {
  const header = headerColumns(rows[0].cells);
  const body = header ? rows.slice(1) : rows;
  const result: ImportedRow[] = [];
  // A row holding only a date or weekday ("Monday", "Oct 16") dates the rows
  // under it, for sheets laid out as one block per day.
  let sectionDate: string | null = null;
  // The last row's time, so "5:45" under "5:30am" stays in the morning.
  let previousTime: number | null = null;

  for (const { line, cells } of body) {
    let time: { minutes: number; ambiguous: boolean } | null = null;
    let duration: number | null = null;
    let endMinutes: number | null = null;
    let date: string | null = null;
    let rawName = "";

    const takeTimeCell = (cell: string) => {
      const range = parseTimeRange(cell, options.shortHoursArePm);
      if (range) { time = range.start; duration = range.duration; return true; }
      const t = parseTime(cell, options.shortHoursArePm, previousTime);
      if (t) { time = t; return true; }
      return false;
    };

    cells.forEach((cell, i) => {
      if (!cell) return;
      const column = header?.get(i);
      if (column === "name") { if (!rawName) rawName = cell; return; }
      if (column === "time") { if (!time) takeTimeCell(cell); return; }
      if (column === "end") { const t = parseTime(cell, options.shortHoursArePm); if (t) endMinutes = t.minutes; return; }
      if (column === "date") { date = date ?? parseDate(cell, options.baseDate); return; }
      if (column === "duration") { duration = duration ?? parseDuration(cell) ?? parseClockDuration(cell); return; }
      if (header && column === undefined && header.size > 0 && !headerHasGaps(header)) return;

      // No header for this column: recognise the cell by what it looks like.
      if (!time && takeTimeCell(cell)) return;
      if (time && endMinutes === null && duration === null) {
        const t = parseTime(cell, options.shortHoursArePm);
        if (t) { endMinutes = t.minutes; return; }
      }
      if (!date) { const d = parseDate(cell, options.baseDate); if (d) { date = d; return; } }
      if (time && duration === null) { const d = parseDuration(cell); if (d) { duration = d; return; } }

      // "9:00 Ellie-foxtrot" in one cell.
      const combined = cell.match(/^(\d{1,2}(?:[:.]\d{2})?\s*(?:[ap]\.?m\.?)?)\s+(.+)$/i);
      if (!time && combined) {
        const t = parseTime(combined[1], options.shortHoursArePm, previousTime);
        if (t) { time = t; if (!rawName && looksLikeName(combined[2])) rawName = combined[2]; return; }
      }
      if (!rawName && looksLikeName(cell)) rawName = cell;
    });

    const start = time as { minutes: number; ambiguous: boolean } | null;
    if (start && endMinutes !== null && duration === null) {
      let span = (endMinutes as number) - start.minutes;
      if (span <= 0 && start.ambiguous) span += 12 * 60;
      if (span > 0 && span <= 6 * 60) duration = span;
    }

    const name = cleanName(rawName, options.stripNotes);
    if (start) previousTime = start.minutes;
    if (!start && !name) {
      if (date) sectionDate = date;
      continue;
    }
    result.push({
      id: String(line),
      line,
      rawName,
      name,
      time: start ? `${pad(Math.floor(start.minutes / 60))}:${pad(start.minutes % 60)}` : null,
      ambiguousTime: !!start?.ambiguous,
      date: date ?? sectionDate,
      duration,
    });
  }
  return result;
}

// ── Weekly grids ───────────────────────────────────────────────────────────

type DayColumn = { weekday: number | null; date: string | null };

const WEEKDAY_PREFIX = /^(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)[a-z]*\.?,?\s+/i;

function weekdayOf(cell: string) {
  const key = cell.trim().toLowerCase().replace(/\.$/, "");
  if (key.length < 3) return -1;
  return DAY_NAMES.findIndex((day) => key === day || day.startsWith(key));
}

// A row (among the first three) naming at least two days heads a weekly grid.
function findDayHeader(rows: { cells: string[] }[], baseDate: string) {
  for (let index = 0; index < Math.min(3, rows.length); index++) {
    const days = new Map<number, DayColumn>();
    rows[index].cells.forEach((cell, col) => {
      if (!cell) return;
      const weekday = weekdayOf(cell);
      if (weekday >= 0) { days.set(col, { weekday, date: null }); return; }
      if (!/\d/.test(cell)) return;
      // "12/7", "Dec 7", "Mon 12/7", "Monday Dec 7".
      const date = parseDate(cell.replace(WEEKDAY_PREFIX, ""), baseDate);
      if (date) days.set(col, { weekday: null, date });
    });
    if (days.size >= 2) return { index, days };
  }
  return null;
}

function addDays(date: string, days: number) {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseGrid(rows: { line: number; cells: string[] }[], days: Map<number, DayColumn>, options: ParseOptions): ParsedSheet {
  // Weekday columns land in one week, starting with the first day column on
  // or after the chosen date ("Sunday" first → the next Sunday).
  const firstWeekday = [...days.values()].find((d) => d.weekday !== null)?.weekday ?? null;
  let weekStart: string | null = null;
  if (firstWeekday !== null) {
    const base = new Date(`${options.baseDate}T00:00:00`);
    weekStart = addDays(options.baseDate, (firstWeekday - base.getDay() + 7) % 7);
  }
  const dateOf = (day: DayColumn) =>
    day.date ?? addDays(weekStart!, ((day.weekday! - firstWeekday! + 7) % 7));

  // The time down the side of each row.
  const timeline: { line: number; minutes: number; ambiguous: boolean; cells: string[] }[] = [];
  let previous: number | null = null;
  for (const { line, cells } of rows) {
    const col = cells.findIndex((cell, i) => !days.has(i) && cell && parseTime(cell, options.shortHoursArePm, previous));
    if (col < 0) continue;
    const time = parseTime(cells[col], options.shortHoursArePm, previous)!;
    previous = time.minutes;
    timeline.push({ line, minutes: time.minutes, ambiguous: time.ambiguous, cells });
  }

  // The usual gap between rows (e.g. 15 minutes) is one slot.
  const gaps = timeline.slice(1).map((row, i) => row.minutes - timeline[i].minutes).filter((g) => g > 0 && g <= 60).sort((a, b) => a - b);
  const slot = gaps.length ? gaps[Math.floor(gaps.length / 2)] : null;

  const result: ImportedRow[] = [];
  for (const [col, day] of days) {
    const date = dateOf(day);
    let run: ImportedRow | null = null;
    let runLast = 0;
    for (const row of timeline) {
      const cell = row.cells[col] ?? "";
      const name = looksLikeName(cell) ? cleanName(cell, options.stripNotes) : "";
      const gap = row.minutes - runLast;
      // The same name in the next slot extends the lesson.
      if (run && name && name.toLowerCase() === run.name.toLowerCase() && gap > 0 && gap <= 60) {
        run.duration = (run.duration ?? 0) + gap;
        runLast = row.minutes;
        continue;
      }
      if (run) result.push(run);
      run = null;
      if (!name) continue;
      run = {
        id: `${row.line}:${col}`,
        line: row.line,
        rawName: cell,
        name,
        time: `${pad(Math.floor(row.minutes / 60))}:${pad(row.minutes % 60)}`,
        ambiguousTime: row.ambiguous,
        date,
        duration: slot,
      };
      runLast = row.minutes;
    }
    if (run) result.push(run);
  }

  result.sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  const dates = [...days.values()].map(dateOf).sort();
  return { rows: result, week: dates.length ? { start: dates[0], end: dates[dates.length - 1] } : null };
}

// A header row that only names some columns: unnamed columns are still read
// by what they look like (e.g. "Time" + an unlabelled name column).
function headerHasGaps(header: Map<number, Column>) {
  const columns = [...header.values()];
  return !(columns.includes("name") && columns.includes("time"));
}

// "0:45" or "1:00" in a Duration column.
function parseClockDuration(value: string) {
  const m = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const minutes = Number(m[1]) * 60 + Number(m[2]);
  return minutes >= 5 && minutes <= 360 ? minutes : null;
}

// ── Matching names to the coach's students ─────────────────────────────────

export type StudentRef = { id: string; name: string };

/**
 * The coach's student for an imported name: the same full name (any case),
 * else the only student whose first name it is ("Ellie" → "Ellie Parker").
 * null means a new student.
 */
export function matchStudent(name: string, students: StudentRef[]): StudentRef | null {
  const key = name.trim().toLowerCase();
  if (!key) return null;
  const exact = students.find((s) => s.name.trim().toLowerCase() === key);
  if (exact) return exact;
  if (key.includes(" ")) return null;
  const byFirstName = students.filter((s) => s.name.trim().toLowerCase().split(/\s+/)[0] === key);
  return byFirstName.length === 1 ? byFirstName[0] : null;
}

/** "14:30" → "2:30 PM". */
export function formatTime12(time: string) {
  const [h, m] = time.split(":").map(Number);
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${pad(m)} ${h < 12 ? "AM" : "PM"}`;
}
