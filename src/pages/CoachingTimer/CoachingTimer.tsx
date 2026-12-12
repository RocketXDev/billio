import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "../../lib/supabaseClient";
import { findOrCreateStudentId } from "../../lib/students";
import "./CoachingTimer.css";
import {
  FaArrowLeft
} from "react-icons/fa";
import { useNavigate, useSearchParams } from "react-router-dom";
import { formatLessonTime } from "../../lib/lessonTime";
import { pushLessonsToGoogle } from "../../lib/recurringSeries";
import { useCoachIdentity } from "../../hooks/useCoachIdentity";
import { useLessonTerm } from "../../hooks/useLessonTerm";

const MAX_TIMER_HOURS = 4;
const MAX_TIMER_MS = MAX_TIMER_HOURS * 60 * 60 * 1000;

export default function CoachingTimer() {
  const { coachId, identityLoading } = useCoachIdentity();
  const term = useLessonTerm();
  const queryClient = useQueryClient();

  const [hourlyRate, setHourlyRate] = useState<string>("");
  const [showRateSheet, setShowRateSheet] = useState(false);

  const [studentName, setStudentName] = useState("");
  const [selectedStudentId, setSelectedStudentId] = useState<string | null>(null);

  const [timerRunning, setTimerRunning] = useState(false);
  const [startTime, setStartTime] = useState<number | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [message, setMessage] = useState("");
  const [showSavePrompt, setShowSavePrompt] = useState(false);
  const [saving, setSaving] = useState(false);
  const [timerRestored, setTimerRestored] = useState(false);

  const navigate = useNavigate();

  const today = new Date().toLocaleDateString("en-CA");

  // Opened from a lesson's details ("Start timer", /timer?lesson=<id>): the
  // timer fills in that lesson's real start time and length when saved,
  // instead of adding a new lesson. Only today's unbilled one-off lessons.
  const [searchParams] = useSearchParams();
  const [linkedLesson, setLinkedLesson] = useState<LinkedLesson | null>(null);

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

  const { data: coachStudents = [] } = useQuery({
    queryKey: ["coach-students", coachId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("coach_students")
        .select(`student_id, students(id, student_name)`)
        .eq("coach_id", coachId);
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!coachId,
  });

  const rateOptions: any[] = [];
  if (coachRatesData?.default_hourly_rate) {
    rateOptions.push({ name: "Default", amount: Number(coachRatesData.default_hourly_rate) });
  }
  if (Array.isArray(coachRatesData?.custom_rates)) {
    rateOptions.push(...coachRatesData.custom_rates);
  }

  const defaultRate = coachRatesData?.default_hourly_rate ?? null;

  useEffect(() => {
    if (coachRatesData && !hourlyRate && coachRatesData.default_hourly_rate) {
      setHourlyRate(String(coachRatesData.default_hourly_rate));
    }
  }, [coachRatesData]);

  async function loadLinkableLesson(lessonId: string | null): Promise<LinkedLesson | null> {
    if (!lessonId || !coachId) return null;
    const { data, error } = await supabase
      .from("lessons")
      .select("id, student_id, lesson_date, start_time, hourly_rate, billing_status, group_lesson_id, students(student_name)")
      .eq("id", lessonId)
      .eq("coach_id", coachId)
      .maybeSingle();
    if (error || !data) return null;
    const row = data as unknown as {
      id: string; student_id: string; lesson_date: string; start_time: string | null; hourly_rate: number | null;
      billing_status: string | null; group_lesson_id: string | null; students: { student_name: string } | null;
    };
    if (row.lesson_date !== today || (row.billing_status || "unbilled") !== "unbilled" || row.group_lesson_id) return null;
    return {
      id: row.id,
      studentId: row.student_id,
      studentName: row.students?.student_name || "",
      startTime: row.start_time,
      hourlyRate: row.hourly_rate,
    };
  }

  async function linkLesson(lessonId: string | null) {
    if (!lessonId) return;
    const lesson = await loadLinkableLesson(lessonId);
    if (!lesson) {
      setMessage(`That ${term.lower} can't be timed: only today's ${term.lowerPlural} that aren't invoiced yet. You can still time a new one here.`);
      return;
    }
    setLinkedLesson(lesson);
    setStudentName(lesson.studentName);
    setSelectedStudentId(lesson.studentId);
    if (lesson.hourlyRate) setHourlyRate(String(lesson.hourlyRate));
  }

  useEffect(() => {
    if (!coachId && !identityLoading) navigate("/login");
  }, [coachId, identityLoading]);

  const timerRestoring = identityLoading || (!!coachId && !timerRestored);

  useEffect(() => {
    let interval: any;
    if (timerRunning && startTime) {
      interval = setInterval(() => {
        const elapsed = Date.now() - startTime;
        setElapsedMs(elapsed);
        if (elapsed >= MAX_TIMER_MS) {
          setTimerRunning(false);
          setElapsedMs(MAX_TIMER_MS);
          setMessage(`Timer auto-stopped. Save or discard the ${term.lower}.`);
        }
      }, 1000);
    }
    return () => clearInterval(interval);
  }, [timerRunning, startTime]);

  async function restoreTimer(): Promise<boolean> {
    const saved = localStorage.getItem("billio_active_timer");
    if (!saved) return false;
    try {
      const timer = JSON.parse(saved);
      if (!timer.startTime) return false;
      if (timer.lessonId) setLinkedLesson(await loadLinkableLesson(timer.lessonId));
      const elapsed = Date.now() - timer.startTime;
      setStudentName(timer.studentName || "");
      setSelectedStudentId(timer.studentId || null);
      setStartTime(timer.startTime);
      setElapsedMs(Math.min(elapsed, MAX_TIMER_MS));
      if (timer.hourlyRate) setHourlyRate(timer.hourlyRate);
      if (elapsed < MAX_TIMER_MS) {
        setTimerRunning(true);
      } else {
        setMessage(`Timer auto-stopped. Save or discard the ${term.lower}.`);
      }
      return true;
    } catch {
      localStorage.removeItem("billio_active_timer");
      return false;
    }
  }

  useEffect(() => {
    if (coachId && !timerRestored) {
      void (async () => {
        // A timer already running (saved on this device) always wins.
        const restored = await restoreTimer();
        if (!restored) await linkLesson(searchParams.get("lesson"));
        setTimerRestored(true);
      })();
    }
  }, [coachId]);

  function startTimer() {
    if (!studentName.trim()) {
      setMessage("Please select or enter a student name.");
      return;
    }
    const now = Date.now();
    setStartTime(now);
    setElapsedMs(0);
    setTimerRunning(true);
    setMessage("");
    localStorage.setItem("billio_active_timer", JSON.stringify({
      studentName: studentName.trim(),
      studentId: selectedStudentId,
      startTime: now,
      date: today,
      hourlyRate: hourlyRate,
      lessonId: linkedLesson?.id ?? null,
    }));
  }

  function stopTimer() {
    setTimerRunning(false);
    setShowSavePrompt(true);
  }

  function clearTimer() {
    setTimerRunning(false);
    setStartTime(null);
    setElapsedMs(0);
    setMessage("");
    setShowSavePrompt(false);
    setLinkedLesson(null);
    localStorage.removeItem("billio_active_timer");
  }

  async function getOrCreateStudent(): Promise<string | null> {
    if (!coachId) return null;
    const { id, created, error } = await findOrCreateStudentId(coachId, studentName, selectedStudentId);
    if (error || !id) {
      setMessage(`Could not save the student: ${(error as { message?: string } | null)?.message ?? "unknown error"}`);
      return null;
    }
    if (created) queryClient.invalidateQueries({ queryKey: ["coach-students", coachId] });
    return id;
  }

  // Timed from a lesson: its start time, length and price become what the
  // timer measured. Only while it's still unbilled (never changes an invoice).
  async function saveToLinkedLesson(lesson: LinkedLesson) {
    if (!coachId || !startTime || saving) return;
    setSaving(true);
    const durationMinutes = Math.max(1, Math.round(elapsedMs / 60000));
    const timeString = new Date(startTime).toTimeString().slice(0, 5);
    const parsedRate = hourlyRate ? Number(hourlyRate) : (defaultRate ?? 0);
    const rate = parseFloat(((parsedRate * durationMinutes) / 60).toFixed(2));

    const { data, error } = await supabase
      .from("lessons")
      .update({ start_time: timeString, duration_minutes: durationMinutes, hourly_rate: parsedRate, rate })
      .eq("id", lesson.id)
      .eq("coach_id", coachId)
      .eq("billing_status", "unbilled")
      .select("id");
    setSaving(false);

    if (error) {
      setMessage(`Could not save the ${term.lower}: ${error.message}`);
      return;
    }
    if (!data?.length) {
      setMessage(`This ${term.lower} was invoiced or deleted meanwhile, so it wasn't changed.`);
      return;
    }
    pushLessonsToGoogle([lesson.id]);
    queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
    clearTimer();
    setMessage(`Saved to ${lesson.studentName ? `${lesson.studentName}'s` : "the"} ${term.lower}: ${formatLessonTime(timeString)}, ${durationMinutes} min.`);
  }

  async function saveLesson() {
    if (linkedLesson) return saveToLinkedLesson(linkedLesson);
    if (!coachId || !startTime || saving) return;
    setSaving(true);

    const studentId = await getOrCreateStudent();
    if (!studentId) { setSaving(false); return; }

    const durationMinutes = Math.max(1, Math.round(elapsedMs / 60000));
    const startedAt = new Date(startTime);
    const timeString = startedAt.toTimeString().slice(0, 5);
    const parsedRate = hourlyRate ? Number(hourlyRate) : (defaultRate ?? 0);
    const rate = parseFloat(((parsedRate * durationMinutes) / 60).toFixed(2));

    const { error } = await supabase.from("lessons").insert({
      coach_id: coachId,
      student_id: studentId,
      lesson_date: today,
      start_time: timeString,
      duration_minutes: durationMinutes,
      billing_status: "unbilled",
      hourly_rate: parsedRate,
      rate,
      notes: "Created from lesson timer",
    });

    setSaving(false);

    if (error) {
      setMessage(`Could not save ${term.lower}: ${error.message}`);
      return;
    }

    queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
    // After clearTimer, which empties the message.
    clearTimer();
    setMessage(`${term.singular} saved successfully.`);
  }

  function formatTime(ms: number) {
    const s = Math.floor(ms / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  }

  const studentMatches =
    studentName.trim().length > 0
      ? coachStudents.filter((link: any) =>
          link.students?.student_name
            ?.toLowerCase()
            .includes(studentName.trim().toLowerCase())
        )
      : [];

  const progress = Math.min(elapsedMs / MAX_TIMER_MS, 1);

  // Gate on the rate/student data actually being present so the rate chips
  // and student picker don't render empty before they load in.
  const pageLoading = identityLoading || !coachId || coachRatesData === undefined;

  if (pageLoading) {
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
    <div className="timer-page">
      <div className="timer-header">
        <div className="timer-header logo-wrapper">
          <button type="button" className="up-back-btn" onClick={() => navigate(-1)}>
            <FaArrowLeft />
          </button>
          <img src="/logo.png" alt="Billio" />
        </div>
        <h1>{term.singular} Timer</h1>
        <p>Track a {term.lower} live and save it when finished.</p>
      </div>

      <div className="timer-card">

        {linkedLesson && (
          <div className="timer-linked">
            <span>
              Timing today's {term.lower} with <strong>{linkedLesson.studentName || "this student"}</strong>
              {" "}({formatLessonTime(linkedLesson.startTime)}). Saving fills in its real start time and length.
            </span>
            {!timerRunning && !showSavePrompt && (
              <button type="button" onClick={() => { setLinkedLesson(null); setMessage(""); }}>
                Time a new {term.lower} instead
              </button>
            )}
          </div>
        )}

        <div className="input-block student-search-block">
          <label htmlFor="timerStudentName">Student Name</label>
          <input
            id="timerStudentName"
            type="text"
            value={studentName}
            disabled={timerRunning || !!linkedLesson}
            placeholder="Enter student name"
            autoComplete="new-password"
            autoCorrect="off"
            autoCapitalize="words"
            spellCheck={false}
            onChange={(e) => {
              setStudentName(e.target.value);
              setSelectedStudentId(null);
            }}
          />
          {studentMatches.length > 0 && !selectedStudentId && !timerRunning && !linkedLesson && (
            <div className="student-suggestions">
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

        <div className="input-block">
          <label>Date</label>
          <input value={today} disabled />
        </div>

        <div className="input-block">
          <label>Hourly Rate</label>
          {rateOptions.length > 0 && !timerRunning && (
            <div className="rate-options-row">
              {rateOptions.slice(0, 3).map((rate, index) => (
                <button
                  key={`${rate.name}-${index}`}
                  type="button"
                  className={`rate-option-chip ${Number(hourlyRate) === Number(rate.amount) ? "active" : ""}`}
                  onClick={() => setHourlyRate(String(rate.amount))}
                >
                  {rate.name} ${Number(rate.amount).toFixed(0)}
                </button>
              ))}
              {rateOptions.length > 3 && (
                <button
                  type="button"
                  className="rate-option-chip more-rate-chip"
                  onClick={() => setShowRateSheet(true)}
                >
                  More +{rateOptions.length - 3}
                </button>
              )}
            </div>
          )}
          <input
            type="text"
            inputMode="decimal"
            value={hourlyRate ? `$${hourlyRate}` : ""}
            disabled={timerRunning}
            placeholder="$60"
            onChange={(e) => setHourlyRate(e.target.value.replace(/[^0-9.]/g, ""))}
          />
        </div>

        <div className="timer-display">
          {timerRestoring ? (
            <div className="billio-mini-spinner" style={{ margin: "0 auto" }} />
          ) : (
            formatTime(elapsedMs)
          )}
        </div>

        <div className="timer-progress-track">
          <div
            className="timer-progress-fill"
            style={{ width: `${progress * 100}%` }}
          />
        </div>

        {message && <p className="timer-message">{message}</p>}

        {!timerRunning ? (
          <button
            type="button"
            className="timer-start-btn"
            onClick={startTimer}
            disabled={identityLoading || !coachId}
          >
            {identityLoading || !coachId ? "Loading..." : `Start ${term.singular}`}
          </button>
        ) : (
          <button type="button" className="timer-stop-btn" onClick={stopTimer}>
            Stop {term.singular}
          </button>
        )}

        {showSavePrompt && (
          <div className="timer-modal-overlay">
            <div className="timer-modal">
              <h2>{linkedLesson ? `Update ${linkedLesson.studentName ? `${linkedLesson.studentName}'s` : "the"} ${term.lower}?` : `Save ${term.lower}?`}</h2>
              <p>
                {formatTime(elapsedMs)} with{" "}
                <strong>{studentName || "this student"}</strong>
              </p>
              {hourlyRate && (
                <p style={{ fontSize: 14, color: "var(--secondary-text)", marginTop: 4 }}>
                  Rate: <strong>${hourlyRate}/hr</strong>
                </p>
              )}
              <div className="timer-modal-actions">
                <button
                  type="button"
                  className="timer-modal-cancel"
                  onClick={clearTimer}
                >
                  Discard
                </button>
                <button
                  type="button"
                  className="timer-modal-save"
                  disabled={saving}
                  onClick={() => {
                    setShowSavePrompt(false);
                    saveLesson();
                  }}
                >
                  {saving ? "Saving..." : linkedLesson ? `Update ${term.singular}` : `Save ${term.singular}`}
                </button>
              </div>
            </div>
          </div>
        )}

      </div>

      {showRateSheet && (
        <div className="rate-sheet-overlay" onClick={() => setShowRateSheet(false)}>
          <div className="rate-sheet" onClick={(e) => e.stopPropagation()}>
            <h3>Select Rate</h3>
            {rateOptions.map((rate, index) => (
              <button
                key={`${rate.name}-${index}`}
                type="button"
                className="rate-sheet-item"
                onClick={() => { setHourlyRate(String(rate.amount)); setShowRateSheet(false); }}
              >
                {rate.name} ${Number(rate.amount).toFixed(0)}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

type LinkedLesson = {
  id: string;
  studentId: string;
  studentName: string;
  startTime: string | null;
  hourlyRate: number | null;
};
