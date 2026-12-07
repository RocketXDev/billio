// Lessons → Add → "Import from a spreadsheet": a CSV file, or rows pasted
// straight from Excel / Google Sheets, turned into lessons after a preview
// the coach can fix row by row. The reading rules live in lib/lessonImport.
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FaCheckCircle, FaExclamationCircle, FaFileImport, FaLock, FaSpinner } from "react-icons/fa";
import { supabase } from "../../lib/supabaseClient";
import { showError } from "../../lib/notify";
import { resolveStudentIds } from "../../lib/students";
import {
  cleanName, matchStudent, parseLessons, type ParsedSheet, type StudentRef,
} from "../../lib/lessonImport";

type Props = {
  coachId: string;
  isPro: boolean;
  // The day selected on the calendar: used for rows without a date.
  defaultDate: string;
  defaultDuration: number;
  lessonTerm: { singular: string; lower: string; lowerPlural: string };
  onClose: () => void;
  // Ids of the new lessons and the first lesson's date.
  onImported: (lessonIds: string[], firstDate: string) => void;
};

type StudentRow = { id: string; student_name: string | null; active: boolean | null };
type LinkRow = { student_id: string; students: StudentRow | StudentRow[] | null };
type ExistingLesson = { student_id: string; lesson_date: string; start_time: string | null };

type Status = "ok" | "new" | "duplicate" | "limit" | "no_time" | "no_name";
type Edit = { name?: string; time?: string; include?: boolean };

const FREE_STUDENT_LIMIT = 5;

function statusText(status: Status, studentName?: string) {
  switch (status) {
    case "ok": return studentName ?? "Student";
    case "new": return "New student";
    case "duplicate": return "Already in Billio";
    case "limit": return `Free plan: up to ${FREE_STUDENT_LIMIT} students`;
    case "no_time": return "Add a time";
    case "no_name": return "Add a name";
  }
}
const EXAMPLE = "9:00\tEllie-foxtrot\n9:30\tMax\n10:15\tSofia (tango)";

export default function ImportLessons({ coachId, isPro, defaultDate, defaultDuration, lessonTerm, onClose, onImported }: Props) {
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState("");
  const [pasting, setPasting] = useState(false);
  const [pasteDraft, setPasteDraft] = useState("");
  const [date, setDate] = useState(defaultDate);
  const [duration, setDuration] = useState(String(defaultDuration));
  // null until the coach types a rate: then the default rate is shown.
  const [rate, setRate] = useState<string | null>(null);
  const [stripNotes, setStripNotes] = useState(true);
  const [shortHoursArePm, setShortHoursArePm] = useState(true);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [importing, setImporting] = useState(false);

  const { data: students = [] } = useQuery({
    queryKey: ["import-lessons-students", coachId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("coach_students")
        .select("student_id, students(id, student_name, active)")
        .eq("coach_id", coachId);
      if (error) throw error;
      return ((data ?? []) as LinkRow[])
        .map((link) => (Array.isArray(link.students) ? link.students[0] : link.students))
        .filter((s): s is StudentRow => !!s?.id && !!s.student_name)
        .map((s) => ({ id: s.id, name: s.student_name as string, active: s.active !== false }));
    },
  });

  const { data: coachRate } = useQuery({
    queryKey: ["import-lessons-rate", coachId],
    queryFn: async () => {
      const { data } = await supabase.from("coaches").select("default_hourly_rate").eq("id", coachId).maybeSingle();
      return data?.default_hourly_rate != null ? String(data.default_hourly_rate) : "";
    },
  });
  const rateValue = rate ?? coachRate ?? "";

  const sheet: ParsedSheet = useMemo(
    () => (text ? parseLessons(text, { stripNotes, shortHoursArePm, baseDate: date || defaultDate }) : { rows: [], week: null }),
    [text, stripNotes, shortHoursArePm, date, defaultDate]
  );
  const parsed = sheet.rows;
  const hasAmbiguousTimes = parsed.some((r) => r.ambiguousTime);
  const someWithoutDate = parsed.some((r) => !r.date);
  const someWithoutLength = parsed.some((r) => !r.duration);
  const shortDate = (d: string) =>
    new Date(`${d}T00:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

  const studentRefs: StudentRef[] = students;
  const rows = useMemo(() => {
    const seen = new Set<string>();
    const newNames = new Set<string>();
    const activeCount = students.filter((s) => s.active).length;
    const slots = isPro ? Infinity : Math.max(0, FREE_STUDENT_LIMIT - activeCount);

    return parsed.map((row) => {
      const edit = edits[row.id] ?? {};
      const name = (edit.name ?? row.name).trim();
      const time = edit.time ?? row.time ?? "";
      const lessonDate = row.date ?? date;
      const minutes = row.duration ?? Number(duration);
      // "Mary-Jane" stays whole when that's one of the coach's students.
      const unstripped = stripNotes && edit.name === undefined ? cleanName(row.rawName, false) : "";
      const student =
        (unstripped && studentRefs.find((s) => s.name.toLowerCase() === unstripped.toLowerCase())) ||
        matchStudent(name, studentRefs);

      let status: Status = student ? "ok" : "new";
      if (!name) status = "no_name";
      else if (!time) status = "no_time";
      else {
        const key = `${(student?.id ?? name).toLowerCase()}|${lessonDate}|${time}`;
        if (seen.has(key)) status = "duplicate";
        seen.add(key);
        if (!student && status !== "duplicate") {
          const nameKey = name.toLowerCase();
          if (!newNames.has(nameKey)) {
            if (newNames.size >= slots) status = "limit";
            else newNames.add(nameKey);
          }
        }
      }
      return { row, name, time, lessonDate, minutes, student, status };
    });
  }, [parsed, edits, date, duration, stripNotes, studentRefs, students, isPro]);

  // Lessons already in Billio at the same time, to skip duplicates.
  const dates = [...new Set(rows.map((r) => r.lessonDate).filter(Boolean))].sort();
  const { data: existing = [], isFetching: checkingExisting } = useQuery({
    queryKey: ["import-lessons-existing", coachId, dates.join(",")],
    enabled: dates.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("lessons")
        .select("student_id, lesson_date, start_time")
        .eq("coach_id", coachId)
        .in("lesson_date", dates);
      if (error) throw error;
      return (data ?? []) as ExistingLesson[];
    },
  });
  const existingKeys = new Set(existing.map((l) => `${l.student_id}|${l.lesson_date}|${String(l.start_time).slice(0, 5)}`));

  const view = rows.map((r) => {
    const already = r.student && existingKeys.has(`${r.student.id}|${r.lessonDate}|${r.time}`);
    const status: Status = already && (r.status === "ok") ? "duplicate" : r.status;
    const edit = edits[r.row.id] ?? {};
    const canInclude = status === "ok" || status === "new" || status === "duplicate";
    const include = canInclude && (edit.include ?? status !== "duplicate");
    return { ...r, status, include, canInclude };
  });
  const chosen = view.filter((r) => r.include);
  // Wait for the duplicate check, so a quick tap can't add a lesson twice.
  const ready = rateValue !== "" && (!someWithoutLength || Number(duration) > 0) && (!someWithoutDate || !!date) && !checkingExisting;

  // Esc closes, like the other sheets.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !importing) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [importing, onClose]);

  function setEdit(id: string, change: Edit) {
    setEdits((prev) => ({ ...prev, [id]: { ...prev[id], ...change } }));
  }

  async function chooseFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (/\.xlsx?$/i.test(file.name)) {
      showError("read that file", new Error('Excel files can\'t be read directly. In Excel choose File → Save As → "CSV", or copy the rows and use "Paste rows" instead.'));
      return;
    }
    setFileName(file.name);
    setEdits({});
    setText(await file.text());
  }

  function readPasted() {
    setFileName("Pasted rows");
    setEdits({});
    setText(pasteDraft);
    setPasting(false);
  }

  async function importLessons() {
    if (importing || chosen.length === 0 || !ready) return;
    setImporting(true);
    try {
      const { ids: studentIds, error: studentError } = await resolveStudentIds(
        coachId,
        chosen.map((r) => ({ id: r.student?.id ?? null, name: r.name }))
      );
      if (studentError || !studentIds) {
        showError("add the students", studentError);
        return;
      }
      const hourly = Number(rateValue);
      const lessonRows = chosen.map((r, i) => ({
        coach_id: coachId,
        student_id: studentIds[i],
        lesson_date: r.lessonDate,
        start_time: r.time,
        duration_minutes: r.minutes,
        hourly_rate: hourly,
        rate: Number(((hourly * r.minutes) / 60).toFixed(2)),
        billing_status: "unbilled",
      }));
      const { data, error } = await supabase.from("lessons").insert(lessonRows).select("id");
      if (error) {
        showError(`add the ${lessonTerm.lowerPlural}`, error);
        return;
      }
      const firstDate = [...chosen.map((r) => r.lessonDate)].sort()[0];
      onImported(((data ?? []) as { id: string }[]).map((l) => l.id), firstDate);
    } finally {
      setImporting(false);
    }
  }

  const count = (status: Status) => view.filter((r) => r.status === status).length;

  return (
    <div className="add-lesson-overlay" onClick={() => !importing && onClose()}>
      <div className="add-lesson-sheet li-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`Import ${lessonTerm.lowerPlural}`}>
        <div className="add-lesson-header">
          <h2>Import {lessonTerm.lowerPlural}</h2>
          <button type="button" onClick={onClose} aria-label="Close">×</button>
        </div>

        {!text && !pasting && (
          <>
            <p className="students-import-intro">
              Use a spreadsheet with a time and a name on each row. Dates, end times and lengths are picked up
              when your sheet has them. You'll see every {lessonTerm.lower} before anything is added.
            </p>
            <label className="students-import-dropzone">
              <FaFileImport />
              <span>Choose a CSV file</span>
              <input type="file" accept=".csv,.tsv,.txt,.xls,.xlsx,text/csv,text/plain" hidden onChange={chooseFile} />
            </label>
            <button type="button" className="li-paste-btn" onClick={() => setPasting(true)}>
              Or paste rows copied from Excel or Google Sheets
            </button>
          </>
        )}

        {pasting && (
          <div className="input-block">
            <label htmlFor="liPaste">Paste rows</label>
            <textarea
              id="liPaste"
              className="li-paste-box"
              value={pasteDraft}
              onChange={(e) => setPasteDraft(e.target.value)}
              placeholder={EXAMPLE}
              autoFocus
            />
            <div className="li-paste-actions">
              <button type="button" className="li-link-btn" onClick={() => setPasting(false)}>Back</button>
              <button type="button" className="save-lesson-btn li-small-btn" disabled={!pasteDraft.trim()} onClick={readPasted}>
                Read rows
              </button>
            </div>
          </div>
        )}

        {text && (
          <>
            <div className="li-source">
              <span>{fileName}</span>
              <button type="button" className="li-link-btn" onClick={() => { setText(""); setFileName(""); setEdits({}); }}>
                Start over
              </button>
            </div>

            {parsed.length === 0 ? (
              <p className="error-message">
                No {lessonTerm.lowerPlural} found. Each row needs a time and a name, e.g. "9:00, Ellie".
              </p>
            ) : (
              <>
                <div className="li-options">
                  {(someWithoutDate || sheet.week) && (
                    <div className="input-block">
                      <label htmlFor="liDate">{sheet.week ? "Week of" : "Date"}</label>
                      <input
                        id="liDate"
                        type="date"
                        // A weekly grid shows the day its week starts on.
                        value={sheet.week?.start ?? date}
                        onChange={(e) => e.target.value && setDate(e.target.value)}
                      />
                    </div>
                  )}
                  {someWithoutLength && (
                    <div className="input-block">
                      <label htmlFor="liDuration">Length (min)</label>
                      <input id="liDuration" type="text" inputMode="numeric" value={duration}
                        onChange={(e) => setDuration(e.target.value.replace(/\D/g, ""))} />
                    </div>
                  )}
                  <div className="input-block">
                    <label htmlFor="liRate">Hourly rate</label>
                    <input id="liRate" type="text" inputMode="decimal" placeholder="$60"
                      value={rateValue ? `$${rateValue}` : ""}
                      onChange={(e) => setRate(e.target.value.replace(/[^0-9.]/g, ""))} />
                  </div>
                </div>

                {sheet.week && (
                  <p className="li-week">
                    Weekly schedule: {shortDate(sheet.week.start)} – {shortDate(sheet.week.end)}
                  </p>
                )}

                <label className="li-check">
                  <input type="checkbox" checked={stripNotes} onChange={(e) => { setStripNotes(e.target.checked); setEdits({}); }} />
                  <span>Keep only the name ("Ellie-foxtrot" → "Ellie")</span>
                </label>

                {hasAmbiguousTimes && (
                  <div className="li-ampm" role="radiogroup" aria-label="Times without AM or PM">
                    <span>Times like 3:00 without AM/PM are</span>
                    <div className="rl-chip-group">
                      <button type="button" className={`rl-chip${shortHoursArePm ? " active" : ""}`} onClick={() => setShortHoursArePm(true)}>Afternoon</button>
                      <button type="button" className={`rl-chip${!shortHoursArePm ? " active" : ""}`} onClick={() => setShortHoursArePm(false)}>Morning</button>
                    </div>
                  </div>
                )}

                <div className="students-import-summary">
                  <span className="students-import-summary-new"><FaCheckCircle /> {chosen.length} to add</span>
                  {count("duplicate") > 0 && <span className="students-import-summary-skip"><FaExclamationCircle /> {count("duplicate")} already in Billio</span>}
                  {count("no_time") + count("no_name") > 0 && <span className="students-import-summary-skip"><FaExclamationCircle /> {count("no_time") + count("no_name")} need a fix</span>}
                  {count("limit") > 0 && <span className="students-import-summary-skip"><FaLock /> {count("limit")} over the free plan's {FREE_STUDENT_LIMIT} students</span>}
                </div>

                <div className="li-rows">
                  {view.map((r) => (
                    <div key={r.row.id} className={`li-row${r.include ? "" : " li-row-off"}`}>
                      <input
                        type="checkbox"
                        aria-label={`Include ${r.name || "row " + r.row.line}`}
                        checked={r.include}
                        disabled={!r.canInclude}
                        onChange={(e) => setEdit(r.row.id, { include: e.target.checked })}
                      />
                      <input
                        type="time"
                        className="li-time"
                        aria-label="Time"
                        value={r.time}
                        onChange={(e) => setEdit(r.row.id, { time: e.target.value })}
                      />
                      <div className="li-name">
                        <input
                          type="text"
                          aria-label="Name"
                          value={edits[r.row.id]?.name ?? r.row.name}
                          onChange={(e) => setEdit(r.row.id, { name: e.target.value })}
                        />
                        <span className="li-meta">
                          {r.row.date && `${shortDate(r.lessonDate)} · `}
                          {r.row.duration ? `${r.minutes} min · ` : ""}
                          <span className={`li-status li-status-${r.status}`}>{statusText(r.status, r.student?.name)}</span>
                        </span>
                      </div>
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  className="save-lesson-btn"
                  disabled={importing || chosen.length === 0 || !ready}
                  onClick={importLessons}
                >
                  {importing ? <FaSpinner className="students-spin" /> : `Add ${chosen.length} ${chosen.length === 1 ? lessonTerm.lower : lessonTerm.lowerPlural}`}
                </button>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
