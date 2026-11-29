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
