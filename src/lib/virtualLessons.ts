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

async function invoke<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error || data?.error) {
    // A non-2xx response arrives as `error`, with our message unread on the raw Response.
    let message: string | undefined = data?.error;
    if (!message && typeof error?.context?.json === "function") {
      try {
        message = (await error.context.json())?.error;
      } catch {
        // Not JSON: fall through to the SDK's message.
      }
    }
    throw new Error(message || error?.message || "Virtual lessons didn't respond.");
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
