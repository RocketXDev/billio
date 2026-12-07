// Virtual lessons (video rooms on LiveKit). The coach's side talks to the
// virtual-room edge function, the student join page to virtual-join
// (supabase/functions/*, supabase/sql/virtual_lessons.sql).

import { linkOrigin } from "./native";
import { supabase } from "./supabaseClient";

export type VirtualRoom = {
  id: string;
  kind: "personal" | "lesson";
  code: string;
  title: string | null;
  student_ids: string[];
  status: "open" | "live" | "ended";
  created_at: string;
};

export type VirtualHours = {
  includedSeconds: number;
  usedSeconds: number;
  extraSeconds: number;
  remainingSeconds: number;
};

export type VirtualOverview = {
  plan: string;
  personalRoom: VirtualRoom;
  lessonRooms: VirtualRoom[];
  hours: VirtualHours;
};

export const virtualLessonsKey = (coachId: string) => ["virtual-lessons", coachId];

// Shown while it's being tested, like Accept Payments: a list of coach ids in
// VITE_VIRTUAL_LESSONS_COACH_IDS, or * for everyone. Empty hides it. (Hours and
// Pro are enforced by the virtual-room function, not by this.)
export function virtualLessonsEnabledFor(coachId: string) {
  if (!coachId) return false;
  const list = String(import.meta.env.VITE_VIRTUAL_LESSONS_COACH_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  return list.includes("*") || list.includes(coachId);
}

/** An error from the virtual lessons functions, with their reason code
 *  (e.g. "not_found", "not_started", "no_hours", "full", "denied"). */
export class VirtualError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

async function invoke<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error || data?.error) {
    // A non-2xx response arrives as `error`, with our message unread on the raw Response.
    let message: string | undefined = data?.error;
    let code: string | undefined = data?.code;
    if (!message && typeof error?.context?.json === "function") {
      try {
        const parsed = await error.context.json();
        message = parsed?.error;
        code = parsed?.code;
      } catch {
        // Not JSON: fall through to the SDK's message.
      }
    }
    throw new VirtualError(message || error?.message || "Virtual lessons didn't respond.", code);
  }
  return data as T;
}

export const virtualRoom = <T,>(body: Record<string, unknown>) => invoke<T>("virtual-room", body);

export const fetchVirtualOverview = () => virtualRoom<VirtualOverview>({ action: "overview" });

export function createLessonRoom(title: string, studentIds: string[]) {
  return virtualRoom<{ room: VirtualRoom }>({ action: "create", title, studentIds });
}

/** Emails/texts the student the join link for a scheduled video lesson
 *  (supabase/functions/send-video-invite). */
export function sendVideoInvite(roomId: string) {
  return invoke<{ success: true; email: string | null; phone: string | null; lessons: number }>("send-video-invite", { roomId });
}

export function deleteLessonRoom(roomId: string) {
  return virtualRoom<{ ok: true }>({ action: "delete", roomId });
}

/** "K7Q4MZ" → "K7Q-4MZ" (easier to read out loud and type). */
export function formatRoomCode(code: string) {
  return code.length === 6 ? `${code.slice(0, 3)}-${code.slice(3)}` : code;
}

/** The link students open. Inside the app it points at the website. */
export function joinLink(code: string) {
  return `${linkOrigin()}/join/${code}`;
}

/** 5400 → "1.5", 108000 → "30" (hours, at most one decimal). */
export function formatHours(seconds: number) {
  const hours = Math.max(0, seconds) / 3600;
  const rounded = Math.round(hours * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

// ── Calls (coach) ─────────────────────────────────────────────────────────────

export type StartedCall = {
  url: string;
  token: string;
  callId: string;
  room: VirtualRoom;
  /** Until the 3-hour limit or the hours running out, whichever is first. */
  secondsLeft: number;
  /** Which limit secondsLeft runs to: the month's hours, or the 3-hour cap. */
  limit: "hours" | "time";
  hours: VirtualHours;
};

export const startCall = (roomId: string) => virtualRoom<StartedCall>({ action: "start", roomId });

export type EndReason = "ended_by_coach" | "time_limit" | "out_of_hours" | "everyone_left";
export const endCall = (callId: string, reason: EndReason = "ended_by_coach") =>
  virtualRoom<{ hours: VirtualHours }>({ action: "end", callId, reason });

export const answerLobby = (participantId: string, admit: boolean) =>
  virtualRoom<{ ok: true }>({ action: admit ? "admit" : "deny", participantId });

export const removeFromCall = (participantId: string) => virtualRoom<{ ok: true }>({ action: "remove", participantId });

export const muteInCall = (participantId: string, trackSid: string) =>
  virtualRoom<{ ok: true }>({ action: "mute", participantId, trackSid });

export type CallParticipant = {
  id: string;
  identity: string;
  display_name: string;
  is_coach: boolean;
  status: "waiting" | "admitted" | "denied" | "left";
  requested_at: string;
};

export const callParticipantsKey = (callId: string) => ["virtual-call-participants", callId];

/** Everyone in a call, including the lobby (the coach reads their own rows). */
export async function fetchCallParticipants(callId: string) {
  const { data, error } = await supabase
    .from("virtual_participants")
    .select("id, identity, display_name, is_coach, status, requested_at")
    .eq("call_id", callId)
    .order("requested_at", { ascending: true });
  if (error) throw error;
  return (data ?? []) as CallParticipant[];
}

// ── Joining (students, no account) ────────────────────────────────────────────

export const virtualJoin = <T,>(body: Record<string, unknown>) => invoke<T>("virtual-join", body);

export type RoomLookup = { title: string | null; coachName: string; live: boolean };
export type GuestPass = { participantId: string; guestKey: string; status: string };
export type GuestPoll = { status: "waiting" | "admitted" | "denied" | "left" | "ended"; url?: string; token?: string };

/** "abc-123" / "ABC 123" → "ABC123". */
export function normalizeRoomCode(value: string) {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
}

// ── After a call: "Add this lesson to your history?" ─────────────────────────

export type PendingCall = {
  id: string;
  started_at: string;
  billable_seconds: number;
  roomKind: "personal" | "lesson";
  roomTitle: string | null;
  roomCode: string;
  roomStudentIds: string[];
  guestNames: string[];
};

export type StudentOption = { id: string; name: string };

const pad = (n: number) => String(n).padStart(2, "0");

/** The call's start in this device's time: "2026-11-29" and "13:30". */
export function callStart(iso: string) {
  const d = new Date(iso);
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

/** Time together, rounded to 5 minutes (at least 5, at most 3 hours). */
export function callMinutes(seconds: number) {
  return Math.min(180, Math.max(5, Math.round(seconds / 60 / 5) * 5));
}

/** Students to pre-select: the room's, plus names typed when joining that
 *  match a student (full name, or a first name only one student has). */
export function matchStudents(call: PendingCall, students: StudentOption[]) {
  const picked = new Set(call.roomStudentIds.filter((id) => students.some((s) => s.id === id)));
  for (const raw of call.guestNames) {
    const name = raw.trim().toLowerCase();
    if (!name) continue;
    const full = students.filter((s) => s.name.trim().toLowerCase() === name);
    const first = students.filter((s) => s.name.trim().toLowerCase().split(/\s+/)[0] === name.split(/\s+/)[0]);
    const match = full.length === 1 ? full[0] : first.length === 1 ? first[0] : null;
    if (match) picked.add(match.id);
  }
  return [...picked];
}

// ── Buying hours (stage 8) ───────────────────────────────────────────────────
// Bought hours never expire; for Pro they're used after the month's 30.
// Prices: Pro about what an hour costs Billio, Free about twice that. Keep in
// step with buy-virtual-hours (Stripe, which sets the real price) and
// revenuecat-webhook (Apple products).

export type HourPack = {
  pack: "10" | "30";
  hours: number;
  webPrice: { pro: string; free: string };
  appleProduct: { pro: string; free: string };
};

export const HOUR_PACKS: HourPack[] = [
  { pack: "10", hours: 10, webPrice: { pro: "$2.99", free: "$5.99" }, appleProduct: { pro: "billio_video_10h_pro", free: "billio_video_10h" } },
  { pack: "30", hours: 30, webPrice: { pro: "$7.99", free: "$15.99" }, appleProduct: { pro: "billio_video_30h_pro", free: "billio_video_30h" } },
];

/** Website: opens Stripe Checkout for a pack (the page reloads when it's done). */
export async function buyHoursOnWeb(pack: HourPack["pack"]) {
  const { url } = await invoke<{ url: string }>("buy-virtual-hours", { pack, origin: window.location.origin });
  window.location.href = url;
}
