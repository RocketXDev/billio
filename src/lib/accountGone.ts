// The account was deleted from another device (Settings → Delete account on
// the website) while this one was still signed in. Supabase's sign-in token
// stays valid for up to an hour after that, so this device still looks signed
// in but its profile is gone: the Dashboard would try to recreate it and show
// "Couldn't load your account". Instead, ask the sign-in server whether the
// person still exists and, if not, sign this device out and go to the login
// page (which says why, see Login.tsx).
import { isAuthRetryableFetchError, isAuthSessionMissingError } from "@supabase/supabase-js";
import { supabase } from "./supabaseClient";
import { isOffline } from "./offline";

const NOTICE_KEY = "billio_account_deleted";

let checking: Promise<boolean> | null = null;

/**
 * Returns true (and leaves for the login page) when the signed-in account no
 * longer exists. Offline, or on any doubt (a dropped connection, a server
 * hiccup), it returns false and changes nothing.
 */
export function signOutIfAccountDeleted(): Promise<boolean> {
  checking ??= check().finally(() => {
    checking = null;
  });
  return checking;
}

async function check() {
  if (isOffline()) return false;
  let gone: boolean;
  try {
    const { data, error } = await supabase.auth.getUser();
    if (data.user || !error || isAuthRetryableFetchError(error)) return false;
    const { code, status } = error as { code?: string; status?: number };
    gone =
      isAuthSessionMissingError(error) ||
      code === "user_not_found" ||
      code === "session_not_found" ||
      status === 401 ||
      status === 403;
  } catch {
    return false;
  }
  if (!gone) return false;

  try {
    sessionStorage.setItem(NOTICE_KEY, "1");
  } catch {
    /* private mode: just no message */
  }
  // Local only: the server already ended every session of a deleted account.
  // Fires SIGNED_OUT, which deletes the saved offline copy (main.tsx).
  await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
  window.location.replace("/login");
  return true;
}

/** For the login page: whether to explain that the account was deleted. */
export function takeAccountDeletedNotice() {
  try {
    if (sessionStorage.getItem(NOTICE_KEY) !== "1") return false;
    sessionStorage.removeItem(NOTICE_KEY);
    return true;
  } catch {
    return false;
  }
}
