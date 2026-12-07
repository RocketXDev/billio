// Working with a weak signal or none (a basement rink, a plane), stage 1:
// the data the app last loaded is saved on the device and shown when there's
// no connection, with a small "Offline" notice. Saving changes offline comes
// in stage 2; until then a save without a connection shows the usual
// "you appear to be offline" message.
//
// - The cache (React Query) is saved to IndexedDB for 30 days. It belongs to
//   one account: the saved copy is only used for the same signed-in person
//   and is deleted on sign-out (see main.tsx).
// - Signing in stays valid offline: Supabase's token lasts an hour and can't
//   be refreshed without a connection, so getSessionAllowOffline() keeps using
//   the saved session until it can (then Supabase refreshes it as usual).
import { useSyncExternalStore } from "react";
import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import { del, get, set } from "idb-keyval";
import { isAuthRetryableFetchError, type Session } from "@supabase/supabase-js";
import { supabase } from "./supabaseClient";

export const OFFLINE_CACHE_MAX_AGE = 30 * 24 * 60 * 60 * 1000;
const CACHE_KEY = "billio-offline-cache";

// Live or short-lived data isn't worth showing from yesterday.
const NOT_SAVED = [
  "virtual-", // video lessons: hours, rooms, calls (live)
  "connect-status", // card payments setup
  "invoice-payments",
  "assistant-",
  "google-pending-imports",
  "import-lessons-",
  "referrals",
];

export function shouldSaveOffline(queryKey: readonly unknown[]) {
  const root = String(queryKey[0] ?? "");
  return !NOT_SAVED.some((prefix) => root.startsWith(prefix));
}

export const offlinePersister = createAsyncStoragePersister({
  key: CACHE_KEY,
  throttleTime: 2000,
  storage: {
    getItem: async (key: string) => (await get<string>(key)) ?? null,
    setItem: (key: string, value: string) => set(key, value),
    removeItem: (key: string) => del(key),
  },
});

/** Deletes the saved copy (on sign-out or a change of account). */
export function forgetOfflineData() {
  return del(CACHE_KEY).catch(() => undefined);
}

// ── Signed in while offline ─────────────────────────────────────────────

/** The session Supabase saved on this device, even if its token expired. */
export function storedSession(): Session | null {
  try {
    const key = (supabase.auth as unknown as { storageKey?: string }).storageKey;
    if (!key) return null;
    const raw = localStorage.getItem(key);
    const session = raw ? (JSON.parse(raw) as Session) : null;
    return session?.user?.id && session.refresh_token ? session : null;
  } catch {
    return null;
  }
}

/** Who the saved copy belongs to (read before React starts). */
export function storedUserId() {
  return storedSession()?.user?.id ?? "";
}

/**
 * Like supabase.auth.getSession(), but with no connection an expired token
 * isn't "signed out": the saved session is used until it can be refreshed.
 * A real sign-out (or a rejected refresh token) still returns null.
 */
export async function getSessionAllowOffline(): Promise<Session | null> {
  const saved = storedSession();
  // Clearly offline: don't wait for a refresh that can't happen.
  if (isOffline() && saved) return saved;
  const lookup = supabase.auth.getSession().then(({ data, error }) => {
    if (data.session) return data.session;
    if ((error && isAuthRetryableFetchError(error)) || isOffline()) return storedSession();
    return null;
  });
  if (!saved) return lookup;
  // A weak signal: Supabase retries an expired token's refresh for up to 30 s.
  // After a few seconds carry on with the saved session (it keeps retrying
  // in the background and takes over once it gets through).
  return Promise.race([
    lookup,
    new Promise<Session | null>((resolve) => setTimeout(() => resolve(storedSession()), SLOW_SESSION_MS)),
  ]);
}

const SLOW_SESSION_MS = 3000;

// ── Online / offline ───────────────────────────────────────────────────

export function isOffline() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

function subscribe(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

export function useOnline() {
  return useSyncExternalStore(subscribe, () => !isOffline(), () => true);
}
