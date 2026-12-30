import { useState } from "react";
import { FaCheck, FaTimes } from "react-icons/fa";
import { haptic } from "../../lib/native";
import { showError, showWarning } from "../../lib/notify";
import { supabase } from "../../lib/supabaseClient";
import {
  callMinutes,
  callStart,
  formatRoomCode,
  matchStudents,
  type PendingCall,
  type StudentOption,
} from "../../lib/virtualLessons";

// "Add this lesson to your history?" after a virtual lesson. Pre-filled from
// the call: the room's students plus anyone who joined under a name matching
// one of the coach's students, the date and start time, the time actually
// spent together (rounded to 5 minutes) and the coach's default rate. Saves
// one lesson per student, the same rows the Lessons page makes, so invoices
// treat it like any other lesson. With more than one student the coach picks,
// as on the Lessons page, whether each student pays the full rate or the
// lesson's total (hourly rate x length) is split between them.

type Props = {
  coachId: string;
  call: PendingCall;
  students: StudentOption[];
  defaultRate: number;
  lessonWord: string;
  lessonPlural: string;
  onClose: () => void;
  /** Saved or declined: the prompt shouldn't come back. */
  onDone: (callId: string) => Promise<void>;
};

export default function CallLessonPrompt({ coachId, call, students, defaultRate, lessonWord, lessonPlural, onClose, onDone }: Props) {
  const start = callStart(call.started_at);
  const [picked, setPicked] = useState<string[]>(() => matchStudents(call, students));
  const [date, setDate] = useState(start.date);
  const [time, setTime] = useState(start.time);
  const [minutes, setMinutes] = useState(String(callMinutes(call.billable_seconds)));
  const [rate, setRate] = useState(defaultRate ? String(defaultRate) : "");
  const [lessonType, setLessonType] = useState(`Virtual ${lessonWord}`);
  const [billingMode, setBillingMode] = useState<"per_student" | "split_total">("per_student");
  const [saving, setSaving] = useState(false);

  const unmatched = call.guestNames.filter(
    (name) => !students.some((s) => picked.includes(s.id) && s.name.trim().toLowerCase().split(/\s+/)[0] === name.trim().toLowerCase().split(/\s+/)[0]),
  );

  async function save() {
    const duration = Number(minutes);
    const hourly = Number(rate);
    if (picked.length === 0) return showWarning(`Pick at least one student for this ${lessonWord}.`);
    if (!date || !time) return showWarning("Enter the date and start time.");
    if (!Number.isFinite(duration) || duration <= 0) return showWarning("Enter how many minutes it lasted.");
    if (!Number.isFinite(hourly) || hourly < 0) return showWarning("Enter your hourly rate.");
    setSaving(true);
    try {
      const lessonTotal = hourly * (duration / 60);
      const split = billingMode === "split_total" && picked.length > 1;
      const rows = picked.map((studentId) => ({
        coach_id: coachId,
        student_id: studentId,
        lesson_date: date,
        start_time: time,
        duration_minutes: duration,
        lesson_type: lessonType.trim() || null,
        // Same as the Lessons page: a split lesson keeps only its share.
        hourly_rate: split ? null : hourly,
        rate: Number((split ? lessonTotal / picked.length : lessonTotal).toFixed(2)),
        notes: null,
        billing_status: "unbilled",
      }));
      const { error } = await supabase.from("lessons").insert(rows);
      if (error) throw error;
      haptic("success");
      await onDone(call.id);
    } catch (error) {
      showError(`add the ${lessonWord}`, error);
    } finally {
      setSaving(false);
    }
  }

  async function skip() {
    setSaving(true);
    try {
      await onDone(call.id);
    } catch (error) {
      showError("dismiss this", error);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="vl-sheet-overlay" onClick={() => !saving && onClose()}>
      <div className="vl-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="vl-prompt-title">
        <div className="vl-sheet-head">
          <h2 id="vl-prompt-title">Add this {lessonWord} to your history?</h2>
          <button type="button" className="vl-icon-btn" onClick={onClose} aria-label="Close">
            <FaTimes />
          </button>
        </div>
        <p className="vl-note vl-note-top">
          {call.roomKind === "personal" ? "Your room" : call.roomTitle || `Virtual ${lessonWord}`} · {formatRoomCode(call.roomCode)}
          {call.guestNames.length > 0 && ` · Joined: ${call.guestNames.join(", ")}`}
        </p>

        <label className="vl-label">Students</label>
        <div className="vl-student-list">
          {students.length === 0 && <p className="vl-note">You haven't added any students yet.</p>}
          {students.map((s) => {
            const on = picked.includes(s.id);
            return (
              <button
                key={s.id}
                type="button"
                className={`vl-student${on ? " on" : ""}`}
                aria-pressed={on}
                onClick={() => setPicked((list) => (on ? list.filter((id) => id !== s.id) : [...list, s.id]))}
              >
                <span className="vl-check">{on && <FaCheck />}</span>
                {s.name}
              </button>
            );
          })}
        </div>
        {unmatched.length > 0 && picked.length === 0 && (
          <p className="vl-note">
            We couldn't match {unmatched.join(", ")} to your students. Pick who it was, or add them on Students first.
          </p>
        )}

        <div className="vl-field-row">
          <div>
            <label className="vl-label" htmlFor="vl-prompt-date">Date</label>
            <input id="vl-prompt-date" type="date" className="vl-input" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div>
            <label className="vl-label" htmlFor="vl-prompt-time">Start</label>
            <input id="vl-prompt-time" type="time" className="vl-input" value={time} onChange={(e) => setTime(e.target.value)} />
          </div>
        </div>
        <div className="vl-field-row">
          <div>
            <label className="vl-label" htmlFor="vl-prompt-minutes">Minutes</label>
            <input id="vl-prompt-minutes" type="number" inputMode="numeric" min={1} className="vl-input" value={minutes} onChange={(e) => setMinutes(e.target.value)} />
          </div>
          <div>
            <label className="vl-label" htmlFor="vl-prompt-rate">Hourly rate ($)</label>
            <input id="vl-prompt-rate" type="number" inputMode="decimal" min={0} className="vl-input" value={rate} onChange={(e) => setRate(e.target.value)} />
          </div>
        </div>
        <label className="vl-label" htmlFor="vl-prompt-type">Type</label>
        <input id="vl-prompt-type" className="vl-input" value={lessonType} maxLength={60} onChange={(e) => setLessonType(e.target.value)} />
        {picked.length > 1 && (
          <>
            <label className="vl-label">Billing</label>
            <div className="rl-chip-group">
              <button
                type="button"
                className={`rl-chip${billingMode === "per_student" ? " active" : ""}`}
                aria-pressed={billingMode === "per_student"}
                onClick={() => setBillingMode("per_student")}
              >
                Charge each student
              </button>
              <button
                type="button"
                className={`rl-chip${billingMode === "split_total" ? " active" : ""}`}
                aria-pressed={billingMode === "split_total"}
                onClick={() => setBillingMode("split_total")}
              >
                Split the rate
              </button>
            </div>
            <p className="vl-note">{billingNote(billingMode, picked.length, Number(rate), Number(minutes), lessonWord)}</p>
          </>
        )}

        <div className="vl-prompt-actions">
          <button type="button" className="vl-secondary-btn" disabled={saving} onClick={skip}>Don't add</button>
          <button type="button" className="vl-primary-btn" disabled={saving} onClick={save}>
            {saving ? "Saving…" : picked.length > 1 ? `Add ${picked.length} ${lessonPlural}` : `Add ${lessonWord}`}
          </button>
        </div>
      </div>
    </div>
  );
}

const money = (n: number) => `$${n.toFixed(2)}`;

/** What each student will be charged, in words. */
export function billingNote(mode: "per_student" | "split_total", count: number, hourly: number, minutes: number, lessonWord: string) {
  const total = Number.isFinite(hourly) && Number.isFinite(minutes) && minutes > 0 ? hourly * (minutes / 60) : NaN;
  if (mode === "per_student") {
    return Number.isFinite(total)
      ? `Each student gets their own ${lessonWord} at ${money(total)}.`
      : `Each student gets their own ${lessonWord} at this rate.`;
  }
  return Number.isFinite(total)
    ? `${money(total)} split between ${count} students: ${money(Number((total / count).toFixed(2)))} each.`
    : `The ${lessonWord}'s total is split between ${count} students.`;
}
