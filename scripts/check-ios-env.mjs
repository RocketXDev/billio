// Runs before every iPhone app build (npm run ios:sync). The app talks to
// production, so a build with Stripe's test key or without the RevenueCat key
// would ship broken payments or subscriptions. Reads the same settings Vite
// will use for `--mode ios` (.env.local, then .env.ios.local on top).
// Prints only key prefixes, never key values.
import { loadEnv } from "vite";

const env = loadEnv("ios", process.cwd(), "VITE_");
const problems = [];

if (!String(env.VITE_STRIPE_PUBLISHABLE_KEY ?? "").startsWith("pk_live_")) {
  problems.push("VITE_STRIPE_PUBLISHABLE_KEY must be the live key (pk_live_…) in .env.ios.local.");
}
if (!String(env.VITE_REVENUECAT_IOS_KEY ?? "").startsWith("appl_")) {
  problems.push("VITE_REVENUECAT_IOS_KEY must be RevenueCat's public iOS key (appl_…) in .env.ios.local.");
}
if (!String(env.VITE_PAYMENTS_COACH_IDS ?? "").trim()) {
  problems.push("VITE_PAYMENTS_COACH_IDS is empty: Accept Payments would be hidden for everyone. Copy it from Vercel.");
}
if (!String(env.VITE_SUPABASE_URL ?? "").startsWith("https://")) {
  problems.push("VITE_SUPABASE_URL is missing.");
}

if (String(env.VITE_APP_UPDATE_BASE ?? "").trim()) {
  problems.push("VITE_APP_UPDATE_BASE is set: it's for simulator testing only. Remove it from your .env files.");
}

if (problems.length) {
  console.error("\niPhone build stopped: the app settings aren't production-ready.\n");
  for (const problem of problems) console.error(`  • ${problem}`);
  console.error("");
  process.exit(1);
}
console.log("iPhone build settings OK (live Stripe key, RevenueCat key, payments allowlist).");
