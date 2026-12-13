import { Navigate } from "react-router-dom";
import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { getSessionAllowOffline } from "../../lib/offline";

export default function AppEntry() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  useEffect(() => {
    // Offline, an expired sign-in still counts (lib/offline.ts): otherwise
    // the app's first screen waited ~30 s and then went to Login.
    getSessionAllowOffline().then(setSession, () => setSession(null));
  }, []);

  if (session === undefined) {
    return null;
  }

  return (
    <Navigate
      to={session ? "/dashboard" : "/login"}
      replace
    />
  );
}