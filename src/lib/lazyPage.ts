import { lazy, type ComponentType } from "react";

const RELOAD_KEY = "billio_chunk_reload_at";
// A second failure within this time of the last reload is a real problem
// (offline, or the file is truly missing), not a stale tab: stop reloading.
const RELOAD_GUARD_MS = 10_000;

// Route-level code splitting: each page's code downloads only when that page
// is first opened, so landing-page visitors don't download the whole app.
//
// After a deploy, a tab that was opened on the previous build asks for
// page files that no longer exist. Reload to pick up the new build instead of
// crashing. A tab can go stale again after every later deploy, so this isn't
// once per tab: it's once per failure, unless the last reload was moments ago
// (then the error reaches the ErrorBoundary instead of reloading in a loop).
function lastReloadAt() {
  try {
    return Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
  } catch {
    return 0;
  }
}

export function lazyPage<T extends ComponentType<object>>(load: () => Promise<{ default: T }>) {
  return lazy(() =>
    load().catch((error) => {
      const now = Date.now();
      if (now - lastReloadAt() > RELOAD_GUARD_MS) {
        try {
          sessionStorage.setItem(RELOAD_KEY, String(now));
        } catch {
          // Storage blocked: without a record, don't risk a reload loop.
          throw error;
        }
        window.location.reload();
        return new Promise<never>(() => {});
      }
      throw error;
    }),
  );
}
