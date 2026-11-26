import { supabase } from "./supabaseClient";
import { isNativeApp } from "./native";

// Rows the bell shows: not dismissed (see deleteNotification). Inside the App
// Store app, the "Add Billio to your Home Screen" prompt makes no sense, so a
// row created earlier on the website is hidden there too.
export function visibleNotifications<T extends { type?: string | null; dismissed_at?: string | null }>(rows: T[]): T[] {
  return rows.filter((row) => !row.dismissed_at && !(isNativeApp && row.type === "install_prompt"));
}

// Data side of the notification bell, shared by the mobile panel
// (Dashboard.tsx) and the desktop dropdown (DesktopLayout.tsx). What a click
// *does* differs per layout and stays in each component; the reads/writes
// and their side effects live here so the two can't drift apart.
//
// Both writes ask for the affected rows back: when Row Level Security doesn't
// allow a write, Supabase returns no error — it just changes nothing. Without
// this check the bell removed the item on screen and it came back on reload.

type NotificationRef = { id: string; type?: string | null };

/**
 * Where tapping a notification should go, from its optional `link` column
 * (announcements created with billio_admin.announce — see
 * supabase/sql/announcements.sql). Only in-app paths are followed, so a
 * notification can never send a coach to another site.
 */
export function notificationLink(notification: { link?: string | null }): string | null {
  const link = notification.link?.trim();
  // "//host" and "/\host" are protocol-relative URLs to another site.
  return link && link.startsWith("/") && !/^\/[/\\]/.test(link) ? link : null;
}

const blockedBy = (action: string) => ({
  message: `The server didn't ${action} this notification — your account may not have permission to (check the notifications table's RLS policies).`,
});

/** Returns the error, if any, so the caller decides how to report it. */
export async function markNotificationRead(notification: NotificationRef): Promise<unknown | null> {
  const { data, error } = await supabase
    .from("notifications")
    .update({ is_read: true })
    .eq("id", notification.id)
    .select("id");
  if (error) return error;
  return data && data.length > 0 ? null : blockedBy("update");
}

// Before supabase/sql/notifications_dismiss.sql has run, the column is missing.
function missingDismissedColumn(error: { code?: string; message?: string } | null) {
  return !!error && (error.code === "42703" || error.code === "PGRST204" || /dismissed_at/.test(error.message ?? ""));
}

/**
 * "Delete" in the bell: hides the notification (dismissed_at) but keeps the
 * row, so Billio never re-creates its own prompts on another device, and the
 * history stays available (supabase/sql/notifications_report.sql).
 * Returns the error, if any, so the caller decides how to report it.
 */
export async function deleteNotification(notification: NotificationRef): Promise<unknown | null> {
  // Kept for older data: the Dashboard also checks this before re-creating
  // the "complete tutorials again" notification.
  if (notification.type === "tutorial_reset") {
    try {
      localStorage.setItem("billio_tutorial_reset_notification_deleted", "1");
    } catch {
      // Storage blocked: the dismissed row alone keeps it from coming back.
    }
  }
  const dismissed = await supabase
    .from("notifications")
    .update({ dismissed_at: new Date().toISOString(), is_read: true })
    .eq("id", notification.id)
    .select("id");
  if (!missingDismissedColumn(dismissed.error)) {
    if (dismissed.error) return dismissed.error;
    return dismissed.data && dismissed.data.length > 0 ? null : blockedBy("delete");
  }

  const { data, error } = await supabase
    .from("notifications")
    .delete()
    .eq("id", notification.id)
    .select("id");
  if (error) return error;
  return data && data.length > 0 ? null : blockedBy("delete");
}

/**
 * Hides every visible notification of one type for a coach (e.g. the setup
 * reminder once setup is done). Same fallback to deleting as above.
 */
export async function dismissNotificationsOfType(profileId: string, type: string) {
  const dismissed = await supabase
    .from("notifications")
    .update({ dismissed_at: new Date().toISOString(), is_read: true })
    .eq("profile_id", profileId)
    .eq("type", type)
    .is("dismissed_at", null);
  if (!missingDismissedColumn(dismissed.error)) return dismissed.error;
  const { error } = await supabase.from("notifications").delete().eq("profile_id", profileId).eq("type", type);
  return error;
}

/**
 * Creates one of Billio's own notifications unless the coach already has one
 * of that type, dismissed ones included (a dismissed row means they deleted it).
 * A plain check-then-insert, not an upsert: "once per coach" is enforced only
 * for one-off types by a partial unique index (notifications_unique_once.sql),
 * which an upsert on (profile_id, type) can't use. Returns the new row, or null.
 */
export async function createNotificationOnce(row: {
  profile_id: string;
  type: string;
  title: string;
  message: string;
}) {
  const { data: existing, error: lookupError } = await supabase
    .from("notifications")
    .select("id")
    .eq("profile_id", row.profile_id)
    .eq("type", row.type)
    .limit(1);
  if (lookupError) return { created: null, error: lookupError };
  if (existing && existing.length > 0) return { created: null, error: null };
  const { data, error } = await supabase
    .from("notifications")
    .insert({ ...row, is_read: false })
    .select()
    .single();
  return { created: data, error };
}
