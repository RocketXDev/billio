// First-visit walkthroughs (PageTour) for Dashboard, Lessons, Students,
// Invoices and More. "Seen" lives on the server (coaches.tours_seen,
// supabase/sql/tours_seen.sql), so a coach sees each one once across the
// website and the iPhone app. This device's copy in localStorage
// (billio_<page>_tutorial_seen, the same keys the old walkthroughs used) means
// no request at all once a page has been seen here.

import { useCallback, useEffect, useState } from "react";
import { supabase } from "./supabaseClient";
import { useCoachIdentity } from "../hooks/useCoachIdentity";

export type TourKey = "dashboard" | "lessons" | "students" | "invoices" | "more";
export const TOUR_KEYS: TourKey[] = ["dashboard", "lessons", "students", "invoices", "more"];

const localKey = (key: TourKey) => `billio_${key}_tutorial_seen`;

// Fired by resetTours, so the page that's open shows its walkthrough right away.
const RESET_EVENT = "billio:tours-reset";

function seenHere(key: TourKey) {
  try {
    return localStorage.getItem(localKey(key)) === "1";
  } catch {
    return false;
  }
}

function rememberHere(key: TourKey) {
  try {
    localStorage.setItem(localKey(key), "1");
  } catch {
    // Storage blocked: the server copy still applies.
  }
}

// null: unknown (before tours_seen.sql has run, or offline). Then only this
// device's copy counts, as with the old walkthroughs.
async function fetchToursSeen(coachId: string): Promise<string[] | null> {
  const { data, error } = await supabase.from("coaches").select("tours_seen").eq("id", coachId).single();
  if (error || !Array.isArray(data?.tours_seen)) return null;
  return data.tours_seen;
}

async function saveTourSeen(coachId: string, key: TourKey) {
  const seen = await fetchToursSeen(coachId);
  if (!seen || seen.includes(key)) return;
  await supabase.from("coaches").update({ tours_seen: [...seen, key] }).eq("id", coachId);
}

/** "Complete tutorials again": every walkthrough shows once more, on every device. */
export async function resetTours(coachId: string) {
  for (const key of TOUR_KEYS) {
    try {
      localStorage.removeItem(localKey(key));
    } catch {
      // Storage blocked: nothing stored here anyway.
    }
  }
  if (coachId) await supabase.from("coaches").update({ tours_seen: [] }).eq("id", coachId);
  window.dispatchEvent(new Event(RESET_EVENT));
}

/**
 * Opens a page's walkthrough the first time the coach visits it.
 * `ready`: the page has loaded and nothing else (e.g. onboarding) is on screen.
 */
export function useFirstVisitTour(key: TourKey, ready: boolean) {
  const { coachId } = useCoachIdentity();
  const [open, setOpen] = useState(false);
  const [resets, setResets] = useState(0);

  useEffect(() => {
    const onReset = () => setResets((n) => n + 1);
    window.addEventListener(RESET_EVENT, onReset);
    return () => window.removeEventListener(RESET_EVENT, onReset);
  }, []);

  useEffect(() => {
    if (!ready || !coachId || seenHere(key)) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    fetchToursSeen(coachId).then((seen) => {
      if (cancelled) return;
      if (seen?.includes(key)) {
        rememberHere(key);
        return;
      }
      // A moment for the page to settle so the highlights land in place.
      timer = setTimeout(() => setOpen(true), 500);
    });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [ready, coachId, key, resets]);

  const finish = useCallback(() => {
    setOpen(false);
    rememberHere(key);
    if (coachId) saveTourSeen(coachId, key).catch(() => undefined);
  }, [coachId, key]);

  return { open, finish };
}
