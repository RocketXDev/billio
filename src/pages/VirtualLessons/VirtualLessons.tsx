import { useEffect, useMemo, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FaArrowLeft,
  FaCalendarAlt,
  FaCheck,
  FaCopy,
  FaCrown,
  FaEllipsisH,
  FaFileInvoiceDollar,
  FaHome,
  FaPlus,
  FaShareAlt,
  FaTrashAlt,
  FaUsers,
  FaVideo,
  FaTimes,
} from "react-icons/fa";
import { useCoachIdentity } from "../../hooks/useCoachIdentity";
import { useLessonTerm } from "../../hooks/useLessonTerm";
import { isNativeApp, shareText } from "../../lib/native";
import { confirmDialog, showError, showWarning } from "../../lib/notify";
import { supabase } from "../../lib/supabaseClient";
import {
  createLessonRoom,
  deleteLessonRoom,
  fetchVirtualOverview,
  formatHours,
  formatRoomCode,
  joinLink,
  virtualLessonsEnabledFor,
  virtualLessonsKey,
  virtualRoom,
  callMinutes,
  callStart,
  type PendingCall,
  type StudentOption,
  type VirtualRoom,
} from "../../lib/virtualLessons";
import CallLessonPrompt from "./CallLessonPrompt";
import BuyHoursSheet from "./BuyHoursSheet";
import "./VirtualLessons.css";

type StudentRef = { id: string; student_name: string | null };
type CoachStudentRow = { student_id: string; students: StudentRef | StudentRef[] | null };

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // The clipboard API needs a secure context: fall back to a hidden field.
    const field = document.createElement("textarea");
    field.value = text;
    field.style.position = "fixed";
    field.style.opacity = "0";
    document.body.appendChild(field);
    field.select();
    document.execCommand("copy");
    document.body.removeChild(field);
  }
}

// iOS share sheet in the app, the browser's share menu where there is one,
// otherwise the link is copied. Returns what happened, for the button label.
async function shareRoom(room: VirtualRoom, coachName: string): Promise<"shared" | "copied" | "cancelled"> {
  const link = joinLink(room.code);
  const what = room.kind === "personal" ? "my virtual room" : `"${room.title || "Virtual lesson"}"`;
  const message = {
    title: "Join on Billio",
    text: `${coachName ? `${coachName} invited you to` : "Join"} ${what} on Billio. Open the link (no account needed), or enter code ${formatRoomCode(room.code)} at mybillioapp.com/join.`,
    url: link,
  };
  if (isNativeApp) {
    try {
      return (await shareText(message)) ? "shared" : "cancelled";
    } catch {
      // Fall through to copying.
    }
  } else if (navigator.share) {
    try {
      await navigator.share(message);
      return "shared";
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return "cancelled";
    }
  }
  await copyText(`${message.text} ${link}`);
  return "copied";
}

function StartButton({ room }: { room: VirtualRoom }) {
  const navigate = useNavigate();
  const live = room.status === "live";
  return (
    <button
      type="button"
      className={`vl-start-btn${live ? " live" : ""}`}
      onClick={() => {
        // The App Store app needs camera access added in its next version
        // (1.0.1) before it can host calls.
        if (isNativeApp) {
          showWarning(
            "For now, start calls from a computer or from Safari on your phone at mybillioapp.com. Calls in the iPhone app are coming in the next update.",
            "Start from a browser",
          );
          return;
        }
        navigate(`/virtual-lessons/call/${room.id}`);
      }}
    >
      <FaVideo /> {live ? "Rejoin call" : "Start call"}
    </button>
  );
}

function RoomLink({ room, coachName }: { room: VirtualRoom; coachName: string }) {
  const [copied, setCopied] = useState(false);
  const [shareNote, setShareNote] = useState("");
  const link = joinLink(room.code);

  async function copy() {
    await copyText(link);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  }

  async function share() {
    const result = await shareRoom(room, coachName);
    if (result === "copied") {
      setShareNote("Invite copied. Paste it into a text or email.");
      window.setTimeout(() => setShareNote(""), 3000);
    }
  }

  return (
    <>
      <div className="ref-link-row">
        <span className="ref-link">{link.replace(/^https?:\/\//, "")}</span>
        <button
          type="button"
          className={`ref-copy-btn${copied ? " copied" : ""}`}
          onClick={copy}
          aria-label={copied ? "Link copied" : "Copy link"}
        >
          {copied ? <FaCheck /> : <FaCopy />}
        </button>
      </div>
      <div className="vl-room-actions">
        <span className="vl-code">
          Code <strong>{formatRoomCode(room.code)}</strong>
        </span>
        <button type="button" className="vl-share-btn" onClick={share}>
          <FaShareAlt /> Share invite
        </button>
      </div>
      {shareNote && <p className="vl-note vl-note-center">{shareNote}</p>}
      <StartButton room={room} />
    </>
  );
}

export default function VirtualLessons() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const term = useLessonTerm();
  const { coachId, identityLoading } = useCoachIdentity();
  const enabled = virtualLessonsEnabledFor(coachId);

  // Just bought hours (back from Stripe, or after Apple's sheet): they arrive
  // once the payment is confirmed, so check every few seconds for a while.
  const location = useLocation();
  const [watching, setWatching] = useState(() => new URLSearchParams(location.search).get("hours") === "bought");
  useEffect(() => {
    if (!watching) return;
    const timer = window.setTimeout(() => setWatching(false), 30000);
    return () => window.clearTimeout(timer);
  }, [watching]);
  useEffect(() => {
    // Drop ?hours=bought so a refresh doesn't show the thank-you again.
    if (location.search.includes("hours=")) navigate(location.pathname, { replace: true, state: location.state });
  }, [location.search, location.pathname, location.state, navigate]);
  const [buyOpen, setBuyOpen] = useState(false);

  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: virtualLessonsKey(coachId),
    queryFn: fetchVirtualOverview,
    enabled: enabled,
    retry: false,
    // Always fresh: a call may have just started or ended.
    staleTime: 0,
    refetchInterval: watching ? 3000 : false,
  });

  // Same query (and columns) as Group Lessons, so they share the cache.
  const { data: coachStudentsData } = useQuery({
    queryKey: ["coach-students", coachId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("coach_students")
        .select("student_id, students(id, student_name)")
        .eq("coach_id", coachId);
      if (error) throw error;
      return (data ?? []) as unknown as CoachStudentRow[];
    },
    enabled: enabled && !!coachId,
  });

  const students: StudentOption[] = useMemo(
    () =>
      (coachStudentsData ?? [])
        .map((row: CoachStudentRow) => {
          const student = Array.isArray(row.students) ? row.students[0] : row.students;
          return student ? { id: student.id, name: student.student_name || "Student" } : null;
        })
        .filter((s): s is StudentOption => !!s)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [coachStudentsData],
  );
  const studentName = (id: string) => students.find((s) => s.id === id)?.name;

  const { data: coachRow } = useQuery({
    queryKey: ["virtual-lessons-coach", coachId],
    queryFn: async () => {
      const { data } = await supabase.from("coaches").select("visible_name, default_hourly_rate").eq("id", coachId).maybeSingle();
      return data;
    },
    enabled: enabled && !!coachId,
  });
  const coachName = coachRow?.visible_name ?? "";

  // ── Calls not yet in the lesson history (stage 5) ───────────────────────
  // Ended calls in the last 14 days where someone was with the coach for at
  // least a minute, and the coach hasn't answered "Add this lesson…?".
  const pendingKey = ["virtual-lesson-prompts", coachId];
  const { data: pendingCalls = [] } = useQuery({
    queryKey: pendingKey,
    queryFn: async (): Promise<PendingCall[]> => {
      const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
      const { data: calls, error } = await supabase
        .from("virtual_calls")
        .select("id, room_id, started_at, billable_seconds, virtual_rooms(kind, title, code, student_ids)")
        .eq("coach_id", coachId)
        .eq("lesson_prompt_done", false)
        .not("ended_at", "is", null)
        .gte("billable_seconds", 60)
        .gte("started_at", since)
        .order("started_at", { ascending: false })
        .limit(5);
      if (error) throw error;
      // A scheduled video lesson is already in the history: no prompt. (Before
      // video_lessons_scheduled.sql has run this lookup fails and changes nothing.)
      const roomIds = [...new Set((calls ?? []).map((c) => c.room_id).filter(Boolean))];
      const { data: scheduled, error: scheduledError } = roomIds.length
        ? await supabase.from("lessons").select("virtual_room_id").eq("coach_id", coachId).in("virtual_room_id", roomIds)
        : { data: [], error: null };
      const scheduledRooms = new Set(scheduledError ? [] : (scheduled ?? []).map((l: { virtual_room_id: string }) => l.virtual_room_id));
      const ids = (calls ?? []).filter((c) => !scheduledRooms.has(c.room_id)).map((c) => c.id);
      const { data: people } = ids.length
        ? await supabase
            .from("virtual_participants")
            .select("call_id, display_name, is_coach, joined_at")
            .in("call_id", ids)
        : { data: [] };
      return (calls ?? []).filter((c) => !scheduledRooms.has(c.room_id)).map((c) => {
        const room = (Array.isArray(c.virtual_rooms) ? c.virtual_rooms[0] : c.virtual_rooms) as
          | { kind: "personal" | "lesson"; title: string | null; code: string; student_ids: string[] }
          | null;
        const guestNames = [
          ...new Set(
            (people ?? [])
              .filter((p) => p.call_id === c.id && !p.is_coach && p.joined_at)
              .map((p) => String(p.display_name)),
          ),
        ];
        return {
          id: c.id,
          started_at: c.started_at,
          billable_seconds: c.billable_seconds,
          roomKind: room?.kind ?? "lesson",
          roomTitle: room?.title ?? null,
          roomCode: room?.code ?? "",
          roomStudentIds: room?.student_ids ?? [],
          guestNames,
        };
      });
    },
    enabled: enabled && !!coachId,
    staleTime: 0,
  });

  const endedCallId = (location.state as { endedCallId?: string } | null)?.endedCallId;
  const [promptCallId, setPromptCallId] = useState<string | null>(null);
  const [dismissedAuto, setDismissedAuto] = useState(false);
  // Straight after ending a call, its prompt opens by itself (once).
  const autoCall = !dismissedAuto && endedCallId ? pendingCalls.find((c) => c.id === endedCallId) : undefined;
  const promptCall = pendingCalls.find((c) => c.id === promptCallId) ?? autoCall;

  function closePrompt() {
    setPromptCallId(null);
    setDismissedAuto(true);
  }

  async function finishPrompt(callId: string) {
    await virtualRoom({ action: "lesson_prompt_done", callId });
    closePrompt();
    await queryClient.invalidateQueries({ queryKey: pendingKey });
    queryClient.invalidateQueries({ queryKey: ["lessons", coachId] });
  }

  // ── New lesson room sheet ──────────────────────────────────────────────
  const [sheetOpen, setSheetOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);

  function openSheet() {
    setTitle("");
    setPicked([]);
    setSearch("");
    setSheetOpen(true);
  }

  async function createRoom() {
    if (picked.length > 9) {
      showWarning("A room holds up to 10 people: you and 9 students.");
      return;
    }
    setCreating(true);
    try {
      await createLessonRoom(title.trim() || `Virtual ${term.lower}`, picked);
      await queryClient.invalidateQueries({ queryKey: virtualLessonsKey(coachId) });
      setSheetOpen(false);
    } catch (error) {
      showError("create the room", error);
    } finally {
      setCreating(false);
    }
  }

  async function removeRoom(room: VirtualRoom) {
    const ok = await confirmDialog({
      title: "Delete this room?",
      message: "Its link and code stop working.",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!ok) return;
    try {
      await deleteLessonRoom(room.id);
      await queryClient.invalidateQueries({ queryKey: virtualLessonsKey(coachId) });
    } catch (error) {
      showError("delete the room", error);
    }
  }

  if (!identityLoading && !enabled) return <Navigate to="/more" replace />;

  const hours = data?.hours;
  const isPro = data?.plan === "pro";
  const usedPercent = hours && hours.includedSeconds > 0 ? Math.min(100, (hours.usedSeconds / hours.includedSeconds) * 100) : 0;
  const filtered = students.filter((s) => s.name.toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <div className="ref-page">
      <div className="ref-header">
        <button type="button" className="up-back-btn" onClick={() => navigate(-1)}>
          <FaArrowLeft />
        </button>
        <img src="/logo.png" alt="Billio" className="ref-logo" />
      </div>

      <div className="ref-body">
        <div className="ref-hero">
          <div className="ref-hero-icon"><FaVideo /></div>
          <h1 className="ref-title">Virtual {term.plural}</h1>
          <p className="ref-subtitle">Video {term.lowerPlural} your students join from a link. No account or download needed.</p>
        </div>

        {isError && (
          <div className="ref-card vl-problem">
            <p>We couldn't load your virtual {term.lowerPlural}.</p>
            <button type="button" className="vl-primary-btn" disabled={isFetching} onClick={() => refetch()}>
              Try again
            </button>
          </div>
        )}

        {!data && !isError && <div className="ref-card vl-problem"><p>Loading…</p></div>}

        {pendingCalls.length > 0 && (
          <div className="ref-card vl-pending">
            <h2 className="ref-card-title">Not in your history yet</h2>
            {pendingCalls.map((c) => {
              const start = callStart(c.started_at);
              const when = new Date(`${start.date}T${start.time}`).toLocaleString(undefined, {
                weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
              });
              return (
                <div key={c.id} className="vl-pending-row">
                  <div className="vl-room-info">
                    <strong>{c.guestNames.length ? c.guestNames.join(", ") : c.roomTitle || `Virtual ${term.lower}`}</strong>
                    <small>{when} · {callMinutes(c.billable_seconds)} min</small>
                  </div>
                  <button type="button" className="vl-add-btn" onClick={() => setPromptCallId(c.id)}>Add</button>
                </div>
              );
            })}
          </div>
        )}

        {data && hours && (
          <>
            {/* ── Hours ── */}
            <div className="ref-card">
              <h2 className="ref-card-title">This month</h2>
              {watching && (
                <p className="vl-note vl-thanks">Thanks for your purchase! Your hours appear here within a minute.</p>
              )}
              {isPro ? (
                <>
                  <div className="vl-hours-head">
                    <span>
                      <strong>{formatHours(hours.usedSeconds)}</strong> of {formatHours(hours.includedSeconds)} hours used
                    </span>
                    <span className="vl-hours-left">{formatHours(hours.remainingSeconds)} h left</span>
                  </div>
                  <div className="vl-meter" role="progressbar" aria-valuenow={Math.round(usedPercent)} aria-valuemin={0} aria-valuemax={100}>
                    <span style={{ width: `${usedPercent}%` }} />
                  </div>
                  {hours.remainingSeconds < 60 && (
                    <p className="vl-note vl-out">You've used this month's hours. They reset on the 1st, or you can buy more.</p>
                  )}
                  <p className="vl-note">
                    Pro includes 30 hours of video {term.lowerPlural} a month. Time counts while you and at least one student are in the call, and resets on the 1st.
                    {hours.extraSeconds > 0 && ` You also have ${formatHours(hours.extraSeconds)} bought hours, used after the 30.`}
                  </p>
                  <button type="button" className="vl-secondary-btn vl-buy-btn" onClick={() => setBuyOpen(true)}>
                    Buy more hours
                  </button>
                </>
              ) : (
                <>
                  {hours.extraSeconds > 0 ? (
                    <div className="vl-hours-head">
                      <span>
                        <strong>{formatHours(hours.extraSeconds)}</strong> hours to use
                      </span>
                    </div>
                  ) : null}
                  <p className="vl-note vl-note-top">
                    {hours.extraSeconds > 0
                      ? "Bought hours never expire. Time counts while you and at least one student are in the call."
                      : `Video ${term.lowerPlural} need hours: buy a pack, or get 30 hours every month with Billio Pro.`}
                  </p>
                  <div className="vl-buy-row">
                    <button type="button" className="vl-primary-btn" onClick={() => setBuyOpen(true)}>
                      Buy hours
                    </button>
                    <button type="button" className="vl-secondary-btn" onClick={() => navigate("/upgrade")}>
                      <FaCrown /> Upgrade to Pro
                    </button>
                  </div>
                </>
              )}
            </div>

            {/* ── Personal room ── */}
            <div className="ref-card">
              <div className="vl-card-head">
                <h2 className="ref-card-title">Your room</h2>
                {data.personalRoom.status === "live" && <span className="vl-live-pill">Live</span>}
              </div>
              <p className="vl-note vl-note-top">
                Your own link that never changes. Share it once and students can use it for every {term.lower}.
              </p>
              <RoomLink room={data.personalRoom} coachName={coachName} />
            </div>

            {/* ── Lesson rooms ── */}
            <div className="ref-card">
              <div className="vl-card-head">
                <h2 className="ref-card-title">{term.singular} rooms</h2>
                <button type="button" className="vl-add-btn" onClick={openSheet}>
                  <FaPlus /> New
                </button>
              </div>
              {data.lessonRooms.length === 0 ? (
                <p className="vl-note vl-note-top">
                  A room for one {term.lower}, with its own link. Pick the students, and they're filled in when you
                  add the {term.lower} to your history afterwards.
                </p>
              ) : (
                <div className="vl-room-list">
                  {data.lessonRooms.map((room) => {
                    const names = room.student_ids.map(studentName).filter(Boolean);
                    return (
                      <div key={room.id} className="vl-room">
                        <div className="vl-room-top">
                          <div className="vl-room-info">
                            <strong>{room.title || `Virtual ${term.lower}`}</strong>
                            <small>{names.length ? names.join(", ") : "No students attached"}</small>
                          </div>
                          {room.status === "live" ? (
                            <span className="vl-live-pill">Live</span>
                          ) : (
                            <button
                              type="button"
                              className="vl-icon-btn"
                              onClick={() => removeRoom(room)}
                              aria-label="Delete room"
                            >
                              <FaTrashAlt />
                            </button>
                          )}
                        </div>
                        <RoomLink room={room} coachName={coachName} />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {buyOpen && (
        <BuyHoursSheet
          coachId={coachId}
          isPro={isPro}
          lessonPlural={term.lowerPlural}
          onClose={() => setBuyOpen(false)}
          onBought={() => setWatching(true)}
        />
      )}

      {promptCall && (
        <CallLessonPrompt
          key={promptCall.id}
          coachId={coachId}
          call={promptCall}
          students={students}
          defaultRate={Number(coachRow?.default_hourly_rate ?? 0)}
          lessonWord={term.lower}
          lessonPlural={term.lowerPlural}
          onClose={closePrompt}
          onDone={finishPrompt}
        />
      )}

      {sheetOpen && (
        <div className="vl-sheet-overlay" onClick={() => !creating && setSheetOpen(false)}>
          <div className="vl-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="vl-sheet-title">
            <div className="vl-sheet-head">
              <h2 id="vl-sheet-title">New {term.lower} room</h2>
              <button type="button" className="vl-icon-btn" onClick={() => setSheetOpen(false)} aria-label="Close">
                <FaTimes />
              </button>
            </div>

            <label className="vl-label" htmlFor="vl-room-title">Name</label>
            <input
              id="vl-room-title"
              className="vl-input"
              value={title}
              maxLength={80}
              placeholder={`Virtual ${term.lower}`}
              onChange={(e) => setTitle(e.target.value)}
            />

            <label className="vl-label" htmlFor="vl-student-search">
              Students <span>(optional, up to 9)</span>
            </label>
            {students.length > 6 && (
              <input
                id="vl-student-search"
                className="vl-input"
                value={search}
                placeholder="Search students"
                onChange={(e) => setSearch(e.target.value)}
              />
            )}
            <div className="vl-student-list">
              {students.length === 0 && <p className="vl-note">You haven't added any students yet.</p>}
              {filtered.map((s) => {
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

            <button type="button" className="vl-primary-btn" disabled={creating} onClick={createRoom}>
              {creating ? "Creating…" : "Create room"}
            </button>
          </div>
        </div>
      )}

      <nav className="bottom-nav">
        <div className="nav-item" onClick={() => navigate("/dashboard")}><FaHome /><span>Dashboard</span></div>
        <div className="nav-item" onClick={() => navigate("/lessons")}><FaCalendarAlt /><span>{term.plural}</span></div>
        <div className="nav-item" onClick={() => navigate("/students")}><FaUsers /><span>Students</span></div>
        <div className="nav-item" onClick={() => navigate("/invoices")}><FaFileInvoiceDollar /><span>Invoices</span></div>
        <div className="nav-item active" onClick={() => navigate("/more")}><FaEllipsisH /><span>More</span></div>
      </nav>
    </div>
  );
}
