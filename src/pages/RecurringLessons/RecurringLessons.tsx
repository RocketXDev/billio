import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  FaArrowLeft, FaPlus, FaEdit, FaTrash, FaRedoAlt,
  FaHome, FaCalendarAlt, FaUsers, FaFileInvoiceDollar, FaEllipsisH,
} from "react-icons/fa";
import { supabase } from "../../lib/supabaseClient";
import { showError, showWarning } from "../../lib/notify";
import { findOrCreateStudentId } from "../../lib/students";
import { useCoachIdentity } from "../../hooks/useCoachIdentity";
import { useLessonTerm } from "../../hooks/useLessonTerm";
import {
  SERIES_DAYS, SERIES_DAY_LABELS, pushLessonsToGoogle, seriesOccurrences, stopSeries, todayString, writeSeriesLessons,
} from "../../lib/recurringSeries";
import "./RecurringLessons.css";

const DAYS = SERIES_DAYS;
const DAY_LABELS = SERIES_DAY_LABELS;

export default function RecurringLessons() {
  const navigate = useNavigate();
  const { coachId, identityLoading } = useCoachIdentity();
  const term = useLessonTerm();
  const queryClient = useQueryClient();

  // Form state
  const [showForm, setShowForm] = useState(false);
  const [editingSeries, setEditingSeries] = useState<any>(null);

  // Student search — same as Lessons.tsx / Dashboard.tsx
  const [studentName, setStudentName] = useState("");
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);

  const [formTitle, setFormTitle] = useState("");
  const [formStartTime, setFormStartTime] = useState("09:00");
  const [formDuration, setFormDuration] = useState("60");
  const [formHourlyRate, setFormHourlyRate] = useState("");
  const [formFrequency, setFormFrequency] = useState<"weekly"|"biweekly">("weekly");
  const [formDays, setFormDays] = useState<string[]>([]);
  const [formNotes, setFormNotes] = useState("");
  // Dates the coach deleted one lesson of this series on (restorable below).
  const [formSkipped, setFormSkipped] = useState<string[]>([]);
  const [isSaving, setIsSaving] = useState(false);

  // Calendar — same as Invoices.tsx
  const [calendarMonth, setCalendarMonth] = useState(new Date());
  const [rangeStart, setRangeStart] = useState("");
  const [rangeEnd, setRangeEnd] = useState("");
  const [showDateRangePicker, setShowDateRangePicker] = useState(false);
  const [isClosingCalendar, setIsClosingCalendar] = useState(false);

  // Delete confirm
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Editing only rebuilds from today on (keeping lessons you moved or
  // invoiced), so the preview counts from today too.
  const previewCount =
    rangeStart && rangeEnd && formDays.length > 0
      ? seriesOccurrences(
          { frequency: formFrequency, days_of_week: formDays, start_date: rangeStart, end_date: rangeEnd },
          editingSeries ? todayString() : undefined
        ).filter((d) => !formSkipped.includes(d)).length
      : 0;

  const { data: coachRatesData } = useQuery({
    queryKey: ["coach-rates", coachId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("coaches")
        .select("default_hourly_rate, custom_rates")
        .eq("id", coachId)
        .single();
      if (error) throw error;
      return data;
    },
    enabled: !!coachId,
  });

  const { data: coachStudentsData, isLoading: studentsLoading } = useQuery({
    queryKey: ["coach-students", coachId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("coach_students")
        .select("student_id, students(id, student_name)")
        .eq("coach_id", coachId);
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!coachId,
  });
  const coachStudents = coachStudentsData ?? [];

  const { data: seriesData, isLoading: seriesLoading } = useQuery({
    queryKey: ["recurring-lessons", coachId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("recurring_lessons")
        .select("*, students(student_name)")
        .eq("coach_id", coachId)
        .eq("active", true)
        .order("start_date", { ascending: false });
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!coachId,
  });
  const series = seriesData ?? [];

  const rateOptions: any[] = [];
  if (coachRatesData?.default_hourly_rate) {
    rateOptions.push({ name: "Default", amount: Number(coachRatesData.default_hourly_rate) });
  }
  if (Array.isArray(coachRatesData?.custom_rates)) {
    rateOptions.push(...coachRatesData.custom_rates);
  }

  useEffect(() => {
    if (!coachId && !identityLoading) navigate("/login");
  }, [coachId, identityLoading]);

  useEffect(() => {
    if (coachRatesData?.default_hourly_rate && !formHourlyRate) {
      setFormHourlyRate(String(coachRatesData.default_hourly_rate));
    }
  }, [coachRatesData]);

  // Gate on the data actually being present, not just `isLoading` — react-query
  // reports `isLoading: false` while a query is still `enabled: false` (i.e.
  // before coachId resolves), which would otherwise let the list render empty
  // before the series actually arrive.
  const loading =
    identityLoading || !coachId || studentsLoading || seriesLoading || seriesData === undefined;

  // Student autocomplete — same as Dashboard.tsx
  const studentMatches =
    studentName.trim().length > 0
      ? coachStudents.filter((link: any) =>
          link.students?.student_name
            ?.toLowerCase()
            .includes(studentName.trim().toLowerCase())
        )
      : [];

  function openNewForm() {
    setEditingSeries(null);
    setStudentName("");
    setSelectedStudentId(null);
    setFormTitle("");
    setFormStartTime("09:00");
    setFormDuration("60");
    setFormHourlyRate(rateOptions[0] ? String(rateOptions[0].amount) : "");
    setFormFrequency("weekly");
    setFormDays([]);
    setFormNotes("");
    setFormSkipped([]);
    // Default range: today → 1 months
    const today = new Date();
    const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1).toLocaleDateString("en-CA");
    const lastOfMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).toLocaleDateString("en-CA");
    setRangeStart(firstOfMonth);
    setRangeEnd(lastOfMonth);
    setCalendarMonth(new Date());
    setShowDateRangePicker(false);
    setShowForm(true);
  }

  function openEditForm(s: any) {
    setEditingSeries(s);
    setStudentName(s.students?.student_name || "");
    setSelectedStudentId(s.student_id);
    setFormTitle(s.title || "");
    setFormStartTime(s.start_time?.slice(0, 5) || "09:00");
    setFormDuration(String(s.duration_minutes));
    setFormHourlyRate(String(s.hourly_rate || ""));
    setFormFrequency(s.frequency);
    setFormDays(s.days_of_week || []);
    setRangeStart(s.start_date);
    setRangeEnd(s.end_date || "");
    setFormNotes(s.notes || "");
    setFormSkipped(Array.isArray(s.skipped_dates) ? s.skipped_dates : []);
    setCalendarMonth(new Date(s.start_date + "T00:00:00"));
    setShowDateRangePicker(false);
    setShowForm(true);
  }

  function toggleDay(day: string) {
    setFormDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]
    );
  }

  // Calendar logic — exact same as Invoices.tsx
  function getCalendarDays() {
    const year = calendarMonth.getFullYear();
    const month = calendarMonth.getMonth();
    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);
    const days: (string | null)[] = [];
    for (let i = 0; i < firstDay.getDay(); i++) days.push(null);
    for (let day = 1; day <= lastDay.getDate(); day++) {
      days.push(new Date(year, month, day).toLocaleDateString("en-CA"));
    }
    return days;
  }

  function formatDateRangeLabel() {
    if (!rangeStart && !rangeEnd) return "Select date range";
    if (rangeStart && !rangeEnd) return `${rangeStart} → End date`;
    return `${rangeStart} → ${rangeEnd}`;
  }

  async function handleDateRangeSelect(dateValue: string) {
    if (!rangeStart || (rangeStart && rangeEnd)) {
      setRangeStart(dateValue);
      setRangeEnd("");
      return;
    }
    if (dateValue < rangeStart) {
      setRangeEnd(rangeStart);
      setRangeStart(dateValue);
    } else {
      setRangeEnd(dateValue);
    }
    setIsClosingCalendar(true);
    setTimeout(() => {
      setShowDateRangePicker(false);
      setIsClosingCalendar(false);
    }, 220);
  }

  async function handleSave() {
    if (isSaving) return;
    if (!studentName.trim() && !selectedStudentId) { showWarning("Please enter or select a student."); return; }
    if (formDays.length === 0) { showWarning("Please select at least one day."); return; }
    if (!rangeStart || !rangeEnd) { showWarning("Please select a date range."); return; }
    if (rangeEnd <= rangeStart) { showWarning("End date must be after start date."); return; }

    setIsSaving(true);
    try {
      if (!coachId) return;
      const { id: studentId, created, error: studentError } =
        await findOrCreateStudentId(coachId, studentName, selectedStudentId);
      if (studentError || !studentId) { showError("set up the student", studentError); return; }
      if (created) {
        queryClient.invalidateQueries({ queryKey: ["coach-students", coachId] });
        queryClient.invalidateQueries({ queryKey: ["students", coachId] });
      }

      const seriesPayload = {
        coach_id: coachId,
        student_id: studentId,
        title: formTitle.trim() || null,
        start_time: formStartTime,
        duration_minutes: Number(formDuration),
        hourly_rate: formHourlyRate ? Number(formHourlyRate) : null,
        frequency: formFrequency,
        days_of_week: formDays,
        start_date: rangeStart,
        end_date: rangeEnd,
        notes: formNotes || null,
        active: true,
        updated_at: new Date().toISOString(),
        // Only once supabase/sql/recurring_skipped_dates.sql has added the
        // column (the loaded series then has it).
        ...(editingSeries && "skipped_dates" in editingSeries ? { skipped_dates: formSkipped } : {}),
      };

      let seriesId = editingSeries?.id as string | undefined;
      if (editingSeries) {
        const { error } = await supabase.from("recurring_lessons").update(seriesPayload).eq("id", seriesId).eq("coach_id", coachId);
        if (error) { showError("update the series", error); return; }
      } else {
        const { data: newSeries, error } = await supabase
          .from("recurring_lessons").insert(seriesPayload).select().single();
        if (error || !newSeries) { showError("create the series", error); return; }
        seriesId = newSeries.id;
      }

      // The same rebuild the Lessons page's "Entire series" edit uses: only
      // the series' own upcoming unbilled lessons are replaced.
      const { error: lessonsError, changedIds } = await writeSeriesLessons({
        coachId,
        seriesId: seriesId!,
        series: {
          ...seriesPayload,
          skipped_dates: formSkipped,
          // A video series keeps its room for the rebuilt lessons.
          ...(editingSeries && "virtual_room_id" in editingSeries ? { virtual_room_id: editingSeries.virtual_room_id } : {}),
        },
        before: editingSeries,
        from: editingSeries ? todayString() : rangeStart,
      });
      pushLessonsToGoogle(changedIds);
      queryClient.invalidateQueries({ queryKey: ["recurring-lessons", coachId] });
      queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
      if (lessonsError) { showError(editingSeries ? "update the series lessons" : "create the series lessons", lessonsError); return; }
      setShowForm(false);
    } finally {
      setIsSaving(false);
    }
  }

  async function handleDelete() {
    if (!deletingId || isDeleting || !coachId) return;
    setIsDeleting(true);
    try {
      const { error, changedIds } = await stopSeries(coachId, deletingId);
      pushLessonsToGoogle(changedIds);
      queryClient.invalidateQueries({ queryKey: ["recurring-lessons", coachId] });
      queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
      if (error) { showError("stop the series", error); return; }
      setShowDeleteModal(false);
      setDeletingId(null);
    } finally {
      setIsDeleting(false);
    }
  }

  function formatDays(days: string[]) {
    return days.map((d) => d.charAt(0).toUpperCase() + d.slice(1, 3)).join(", ");
  }

  function formatDate(date: string) {
    if (!date) return "";
    return new Date(date + "T00:00:00").toLocaleDateString("en-US", {
      month: "long", day: "numeric", year: "numeric",
    });
  }

  if (loading) {
    return (
      <div className="loading-screen">
        <div className="billio-loader">
          <div className="billio-loader-glow" />
          <img className="billio-loader-logo" src="/logo.png" alt="Billio" />
        </div>
      </div>
    );
  }

  return (
    <div className="rl-page">
      {/* Header */}
      <div className="rl-header">
        <div className="rl-header-top">
          <button type="button" className="up-back-btn" onClick={() => navigate(-1)}>
            <FaArrowLeft />
          </button>
          <img src="/logo.png" alt="Billio" className="about-logo" />
          <button type="button" className="rl-add-btn" onClick={openNewForm}>
            <FaPlus />
          </button>
        </div>
        <div className="rl-title-row">
          <h1 className="rl-title">Recurring {term.plural}</h1>
          <button type="button" className="rl-add-btn rl-add-btn-desktop" onClick={openNewForm}>
            <FaPlus />
          </button>
        </div>
        <p className="rl-subtitle">Schedule repeating {term.lowerPlural} for your students.</p>
      </div>

      {/* Series list */}
      <div className="rl-body">
        {series.length === 0 ? (
          <div className="rl-empty">
            <FaRedoAlt className="rl-empty-icon" />
            <p>No recurring {term.lowerPlural} yet.</p>
            <button type="button" className="rl-empty-btn" onClick={openNewForm}>
              Create your first recurring {term.lower}
            </button>
          </div>
        ) : (
          <div className="rl-list">
            {series.map((s) => (
              <div key={s.id} className="rl-card">
                <div className="rl-card-top">
                  <div className="rl-card-avatar">
                    {s.students?.student_name?.charAt(0).toUpperCase() || "S"}
                  </div>
                  <div className="rl-card-info">
                    <strong>{s.students?.student_name || "Student"}</strong>
                    {s.title && <span className="rl-card-title">{s.title}</span>}
                    <span>{s.frequency === "biweekly" ? "Every 2 weeks" : "Weekly"} • {formatDays(s.days_of_week || [])}</span>
                    <span>{s.start_time?.slice(0,5)} • {s.duration_minutes} min</span>
                  </div>
                  <div className="rl-card-actions">
                    <button type="button" className="rl-edit-btn" onClick={() => openEditForm(s)}><FaEdit /></button>
                    <button type="button" className="rl-delete-btn" onClick={() => { setDeletingId(s.id); setShowDeleteModal(true); }}><FaTrash /></button>
                  </div>
                </div>
                <div className="rl-card-dates">
                  <span>{formatDate(s.start_date)} → {formatDate(s.end_date)}</span>
                  {s.hourly_rate && <span>${Number(s.hourly_rate).toFixed(0)}/hr</span>}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <nav className="bottom-nav">
        <div className="nav-item" onClick={() => navigate("/dashboard")}><FaHome /><span>Dashboard</span></div>
        <div className="nav-item" onClick={() => navigate("/lessons")}><FaCalendarAlt /><span>{term.plural}</span></div>
        <div className="nav-item" onClick={() => navigate("/students")}><FaUsers /><span>Students</span></div>
        <div className="nav-item" onClick={() => navigate("/invoices")}><FaFileInvoiceDollar /><span>Invoices</span></div>
        <div className="nav-item" onClick={() => navigate("/more")}><FaEllipsisH /><span>More</span></div>
      </nav>

      {/* ── Form Sheet ── */}
      {showForm && (
        <div className="invoices-add-overlay" onClick={() => setShowForm(false)}>
          <div className="invoices-add-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="invoices-add-header">
              <h2>{editingSeries ? "Edit Series" : `New Recurring ${term.singular}`}</h2>
              <button type="button" onClick={() => setShowForm(false)}>×</button>
            </div>

            <form className="invoices-add-form" onSubmit={(e) => { e.preventDefault(); handleSave(); }}>

              {/* Student — same as Dashboard add lesson */}
              <div className="input-block student-search-block">
                <label>Student Name</label>
                <input
                  type="text"
                  value={studentName}
                  onChange={(e) => { setStudentName(e.target.value); setSelectedStudentId(null); }}
                  placeholder="Enter or search student"
                  autoComplete="new-password"
                  autoCorrect="off"
                  autoCapitalize="words"
                  spellCheck={false}
                />
                {studentMatches.length > 0 && !selectedStudentId && (
                  <div className="student-suggestions invoice-student-dropdown">
                    {studentMatches.map((link: any) => (
                      <button
                        key={link.student_id}
                        type="button"
                        className="student-suggestion"
                        onClick={() => {
                          setStudentName(link.students.student_name);
                          setSelectedStudentId(link.student_id);
                        }}
                      >
                        {link.students.student_name}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Lesson type: the same field as "Lesson Type" on the Lessons page */}
              <div className="input-block">
                <label>{term.singular} Type (optional)</label>
                <input type="text" value={formTitle} onChange={(e) => setFormTitle(e.target.value)} placeholder={`e.g. Piano ${term.lower}`} />
              </div>

              {/* Start time + Duration */}
              <div className="rl-form-row">
                <div className="input-block">
                  <label>Start Time</label>
                  <input type="time" value={formStartTime} onChange={(e) => setFormStartTime(e.target.value)} />
                </div>
                <div className="input-block">
                  <label>Duration (min)</label>
                  <input type="text" inputMode="numeric" value={formDuration}
                    onChange={(e) => setFormDuration(e.target.value.replace(/\D/g, ""))} placeholder="60" />
                </div>
              </div>

              {/* Rate */}
              <div className="input-block">
                <label>Hourly Rate</label>
                {rateOptions.length > 0 && (
                  <div className="rate-options-row">
                    {rateOptions.slice(0, 3).map((r, i) => (
                      <button key={i} type="button"
                        className={`rate-option-chip ${Number(formHourlyRate) === Number(r.amount) ? "active" : ""}`}
                        onClick={() => setFormHourlyRate(String(r.amount))}>
                        {r.name} ${Number(r.amount).toFixed(0)}
                      </button>
                    ))}
                  </div>
                )}
                <input type="text" inputMode="decimal"
                  value={formHourlyRate ? `$${formHourlyRate}` : ""}
                  onChange={(e) => setFormHourlyRate(e.target.value.replace(/[^0-9.]/g, ""))}
                  placeholder="$60" />
              </div>

              {/* Frequency */}
              <div className="input-block">
                <label>Frequency</label>
                <div className="rl-chip-group">
                  {(["weekly","biweekly"] as const).map((f) => (
                    <button key={f} type="button"
                      className={`rl-chip${formFrequency === f ? " active" : ""}`}
                      onClick={() => setFormFrequency(f)}>
                      {f === "weekly" ? "Weekly" : "Every 2 weeks"}
                    </button>
                  ))}
                </div>
              </div>

              {/* Days */}
              <div className="input-block">
                <label>Repeat on</label>
                <div className="rl-days-row">
                  {DAYS.map((day, i) => (
                    <button key={day} type="button"
                      className={`rl-day-btn${formDays.includes(day) ? " active" : ""}`}
                      onClick={() => toggleDay(day)}>
                      {DAY_LABELS[i]}
                    </button>
                  ))}
                </div>
              </div>

              {/* Date range — exact same calendar as Invoices.tsx */}
              <div className="input-block invoice-date-range-wrapper">
                <label>Date Range</label>
                <button
                  type="button"
                  className="invoice-date-range-btn"
                  onClick={() => setShowDateRangePicker(true)}
                >
                  {formatDateRangeLabel()}
                </button>

                {showDateRangePicker && (
                  <div className={`invoice-calendar-floating ${isClosingCalendar ? "closing" : ""}`}>
                    <div className="invoice-calendar-header">
                      <button type="button" onClick={() => setCalendarMonth(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() - 1, 1))}>‹</button>
                      <strong>{calendarMonth.toLocaleDateString("en-US", { month: "long", year: "numeric" })}</strong>
                      <button type="button" onClick={() => setCalendarMonth(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 1))}>›</button>
                    </div>
                    <div className="invoice-calendar-weekdays">
                      {["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].map((d) => (
                        <span key={d}>{d.charAt(0)}</span>
                      ))}
                    </div>
                    <div className="invoice-calendar-grid">
                      {getCalendarDays().map((dateValue, index) => {
                        const isSelected = dateValue === rangeStart || dateValue === rangeEnd;
                        const isInRange = dateValue && rangeStart && rangeEnd && dateValue > rangeStart && dateValue < rangeEnd;
                        return (
                          <button
                            key={index}
                            type="button"
                            className={`invoice-calendar-day${isSelected ? " selected" : ""}${isInRange ? " in-range" : ""}`}
                            disabled={!dateValue}
                            onClick={() => dateValue && handleDateRangeSelect(dateValue)}
                          >
                            {dateValue ? Number(dateValue.split("-")[2]) : ""}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Lessons deleted one at a time stay off; each can be restored. */}
              {editingSeries && formSkipped.some((d) => d >= todayString()) && (
                <div className="input-block">
                  <label>Skipped dates</label>
                  <div className="rl-skipped">
                    {formSkipped.filter((d) => d >= todayString()).map((d) => (
                      <span key={d} className="rl-skipped-chip">
                        {new Date(`${d}T00:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}
                        <button
                          type="button"
                          aria-label={`Add back ${d}`}
                          onClick={() => setFormSkipped((prev) => prev.filter((x) => x !== d))}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                  <p className="rl-skipped-note">
                    {term.plural} you deleted on these days stay off when you update the series. Tap × to add one back.
                  </p>
                </div>
              )}

              {/* Preview */}
              {previewCount > 0 && (
                <div className="rl-preview">
                  <FaRedoAlt style={{ fontSize: 12, marginRight: 8 }} />
                  <>
                    This will create{" "}
                    <strong>&nbsp;{previewCount} {term.lowerPlural}&nbsp;</strong>
                    {editingSeries && " going forward"}.
                  </>
                </div>
              )}

              {/* Notes */}
              <div className="input-block">
                <label>Notes (optional)</label>
                <textarea value={formNotes} onChange={(e) => setFormNotes(e.target.value)} placeholder={`Notes for all ${term.lowerPlural} in this series...`} />
              </div>

              <button type="submit" className="invoices-save-btn" disabled={isSaving}>
                {isSaving ? "Saving..." : editingSeries ? "Update Series" : `Create Recurring ${term.singular}`}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Delete confirm */}
      {showDeleteModal && (
        <div className="billio-confirm-overlay" onClick={() => setShowDeleteModal(false)}>
          <div className="billio-confirm-card" onClick={(e) => e.stopPropagation()}>
            <div className="billio-confirm-icon" style={{ background: "#fee2e2", color: "#dc2626" }}>
              <FaTrash />
            </div>
            <h2>Stop Recurring {term.singular}?</h2>
            <p>
              This will deactivate the series and delete all <strong>upcoming unbilled</strong> occurrences.
              Past, billed, and paid {term.lowerPlural} are not affected.
            </p>
            <div className="billio-confirm-actions">
              <button type="button" className="billio-cancel-btn" onClick={() => setShowDeleteModal(false)}>Cancel</button>
              <button type="button" className="billio-danger-btn" disabled={isDeleting} onClick={handleDelete}>
                {isDeleting ? "Deleting..." : "Stop Series"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}