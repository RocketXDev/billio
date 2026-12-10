import { useQuery } from "@tanstack/react-query";
import { supabase } from "../lib/supabaseClient";
import { getSessionAllowOffline } from "../lib/offline";
import { signOutIfAccountDeleted } from "../lib/accountGone";

// "No rows" from .single() means there's no profile/coach yet; anything else
// (a dropped connection) is thrown, so the last known identity stays on
// screen and is retried, instead of looking like being signed out.
const NO_ROWS = "PGRST116";

async function fetchCoachIdentity() {
  const session = await getSessionAllowOffline();
  const user = session?.user;
  if (!user) return null;

  const { data: profileData, error: profileError } = await supabase
    .from("profiles")
    .select("id, full_name")
    .eq("user_id", user.id)
    .single();
  if (profileError && profileError.code !== NO_ROWS) throw profileError;
  if (!profileData) {
    // Deleted on another device while this one stayed signed in.
    await signOutIfAccountDeleted();
    return null;
  }

  const { data: coachData, error: coachError } = await supabase
    .from("coaches")
    .select("id, plan")
    .eq("profile_id", profileData.id)
    .single();
  if (coachError && coachError.code !== NO_ROWS) throw coachError;
  if (!coachData) return null;

  return {
    userId: user.id,
    profileId: profileData.id,
    coachId: coachData.id,
    fullName: profileData.full_name || "",
    plan: (coachData.plan || "free") as "free" | "pro",
  };
}

export function useCoachIdentity() {
  const { data, isLoading } = useQuery({
    queryKey: ["coach-identity"],
    queryFn: fetchCoachIdentity,
    staleTime: 10 * 60 * 1000,
  });

  return {
    userId: data?.userId ?? "",
    profileId: data?.profileId ?? "",
    coachId: data?.coachId ?? "",
    fullName: data?.fullName ?? "",
    plan: data?.plan ?? ("free" as "free" | "pro"),
    identityLoading: isLoading,
  };
}
