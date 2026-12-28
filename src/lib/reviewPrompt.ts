// Asks for an App Store rating with Apple's own pop-up, after a good moment
// in the iPhone app: an invoice sent or marked paid. The third such moment
// asks; after that, not again for 4 months. Apple itself shows the pop-up at
// most 3 times a year per person and may decide not to show it at all, so
// this only says when we'd like to ask.
//
// The native side is ReviewPromptPlugin in ios/App/App/BillioViewController.swift
// (local plugin, so the native fingerprint doesn't change). App builds without
// it (before 1.0.1, build 7) report it unavailable and never ask. The website
// never asks.
import { Capacitor, registerPlugin } from "@capacitor/core";
import { isNativeApp } from "./native";

type ReviewPromptPlugin = { request(): Promise<void> };
const ReviewPrompt = registerPlugin<ReviewPromptPlugin>("ReviewPrompt");

const WINS_KEY = "billio_review_wins";
const ASKED_KEY = "billio_review_asked_at";
export const WINS_BEFORE_ASKING = 3;
export const DAYS_BETWEEN_ASKS = 120;

/** Pure rule, for tests: should this win (already counted) ask? */
export function shouldAsk(wins: number, askedAt: number | null, now: number) {
  if (wins < WINS_BEFORE_ASKING) return false;
  return askedAt === null || now - askedAt >= DAYS_BETWEEN_ASKS * 86_400_000;
}

function read(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not remembered; at worst we ask a little later.
  }
}

/** Call after a coach's good moment (invoice sent or marked paid). */
export function noteWin() {
  if (!isNativeApp || !Capacitor.isPluginAvailable("ReviewPrompt")) return;
  const wins = Number(read(WINS_KEY) ?? 0) + 1;
  const askedRaw = read(ASKED_KEY);
  const askedAt = askedRaw ? Number(askedRaw) : null;
  const now = Date.now();
  if (!shouldAsk(wins, askedAt, now)) {
    write(WINS_KEY, String(wins));
    return;
  }
  write(WINS_KEY, "0");
  write(ASKED_KEY, String(now));
  // A moment later, so the coach first sees their invoice update.
  window.setTimeout(() => {
    ReviewPrompt.request().catch(() => undefined);
  }, 1500);
}
