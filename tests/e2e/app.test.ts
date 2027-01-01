// End-to-end regression tests: the real app in Chromium against FakeSupabase.
// Run with `npm run test:e2e` (see package.json).

import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Page } from "playwright";
import { openApp, seedWorld, startHarness, stopHarness, TODAY, type AppSession } from "./harness.ts";

let app: AppSession | null = null;

before(startHarness);
after(stopHarness);
afterEach(async () => {
  if (!app) return;
  const { fake, browserDialogs, pageErrors } = app;
  await app.close();
  app = null;
  assert.deepEqual(fake.internalErrors, [], "the fake backend saw a request it could not serve");
  assert.deepEqual(browserDialogs, [], "a native browser alert/confirm was shown");
  assert.deepEqual(pageErrors, [], "uncaught page errors");
});

const popup = (page: Page) => page.getByRole("alertdialog");

async function waitFor(check: () => boolean, message: string, timeout = 8000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) assert.fail(`timed out: ${message}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function openAddLessonForm(page: Page) {
  await page.locator(".lessons-add-btn").click();
  await page.locator("#studentName").waitFor();
}

// ── Profile ─────────────────────────────────────────────────────────────────

test("Dashboard does not overwrite the coach's edited name and email", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/dashboard");
  await app.page.getByText("Welcome back, Edited").waitFor();
  await app.page.waitForTimeout(500);

  assert.equal(fake.requests("POST", "profiles").length, 0, "no profile upsert on load");
  assert.equal(fake.requests("PATCH", "profiles").length, 0);
  const profile = fake.rows("profiles")[0];
  assert.equal(profile.full_name, "Edited Name");
  assert.equal(profile.email, "edited@example.com");
});

test("A name changed on the Profile page survives returning to the Dashboard", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/profile");
  const nameInput = app.page.locator(".profile-form input[type=text]").first();
  await nameInput.waitFor();
  await app.page.waitForFunction(() => {
    const input = document.querySelector<HTMLInputElement>(".profile-form input[type=text]");
    return input?.value === "Edited Name";
  });
  await nameInput.fill("Renamed Coach");
  await app.page.locator(".profile-save-btn").click();
  await waitFor(() => fake.rows("profiles")[0].full_name === "Renamed Coach", "profile saved");

  await app.goto("/dashboard");
  await app.page.getByText("Welcome back, Renamed").waitFor();
  await app.page.waitForTimeout(500);
  assert.equal(fake.rows("profiles")[0].full_name, "Renamed Coach");
});

test("A brand-new account still gets its profile created from the sign-up details", async () => {
  const fake = seedWorld({ withProfile: false });
  app = await openApp(fake, "/dashboard");
  await waitFor(() => fake.rows("profiles").length > 0 && fake.rows("coaches").length > 0, "profile + coach created");
  await app.page.waitForTimeout(500);

  assert.equal(fake.rows("profiles").length, 1, "exactly one profile, even with React StrictMode double-running effects");
  const profile = fake.rows("profiles")[0];
  assert.equal(profile.full_name, "Signup Name");
  assert.equal(profile.email, "coach@example.com");
  assert.equal(profile.role, "coach");
  assert.equal(fake.rows("coaches").length, 1, "exactly one coach row");
  // The first visit used to sit on the loading screen forever (the identity
  // lookup had cached "no coach yet"), so onboarding never appeared.
  await app.page.getByRole("button", { name: "Get started" }).waitFor({ timeout: 5000 });
});

test("An account deleted on another device signs this one out instead of showing an error", async () => {
  // Deleting removes the profile and the sign-in, but this device's token
  // stays valid for up to an hour, so it still looked signed in.
  const fake = seedWorld({ withProfile: false });
  fake.userDeleted = true;
  app = await openApp(fake, "/dashboard");
  const { page } = app;
  await page.waitForURL("**/login", { timeout: 8000 });
  await popup(page).waitFor();
  assert.equal(await page.locator("#notice-title").innerText(), "Account deleted");
  assert.equal(fake.rows("profiles").length, 0, "the deleted account was not recreated");
  assert.equal(fake.rows("coaches").length, 0);
  const signedIn = await page.evaluate(() => Object.keys(localStorage).some((k) => k.includes("auth-token") && localStorage.getItem(k)));
  assert.equal(signedIn, false, "this device is signed out");
});

test("Offline, a missing account check never signs the device out", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await runClock(page);
  await page.locator(".lessons-add-btn").first().waitFor();
  fake.userDeleted = true; // even if the server would say so, offline it isn't asked
  await page.context().setOffline(true);
  const result = await page.evaluate(async () => {
    const mod = await import("/src/lib/accountGone.ts");
    return mod.signOutIfAccountDeleted();
  });
  await page.context().setOffline(false);
  assert.equal(result, false);
  assert.ok(page.url().endsWith("/lessons"));
});

// ── Invoices ────────────────────────────────────────────────────────────────

test("Invoices opened right after the Dashboard still offers Combine for siblings", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/dashboard");
  await app.page.getByText("Mia Chen").first().waitFor(); // Dashboard's invoice list has loaded
  await app.page.waitForTimeout(300);

  await app.navigate("/invoices");
  await app.page.locator(".invoice-send-btn").first().waitFor();
  await app.page.locator(".invoice-send-btn").first().click();

  await app.page.getByRole("heading", { name: "Combine Invoices?" }).waitFor({ timeout: 3000 });
  assert.equal(fake.requests("POST", "fn:send-single-invoice").length, 0, "did not send a lone invoice");
});

// ── Offline (saved data on the device) ──────────────────────────────────────

// The saved copy is written at most every 2 s, timed by the clock: the
// test browser's clock is frozen, so these tests let it run.
const runClock = (page: Page) => page.context().clock.setSystemTime(new Date("2026-10-14T10:00:00-06:00"));

test("Offline: the last loaded lessons still show after a restart with no connection and an expired sign-in", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await runClock(page);
  await page.locator(".calendar-day-card:not(.muted)").filter({ hasText: /^\s*5\s*$/ }).click();
  await page.locator(".calendar-detail-row", { hasText: "Mia Chen" }).first().waitFor();
  await page.waitForTimeout(2500); // the saved copy is written every 2 s

  // Lose the connection to Billio's server, let the sign-in token expire, restart.
  await page.route(/supabase\.e2e\.invalid/, (route) => route.abort("internetdisconnected"));
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.startsWith("sb-") && k.endsWith("-auth-token"))!;
    const session = JSON.parse(localStorage.getItem(key)!);
    session.expires_at = Math.floor(Date.now() / 1000) - 3600;
    localStorage.setItem(key, JSON.stringify(session));
  });
  await page.reload();

  await page.locator(".calendar-day-card:not(.muted)").filter({ hasText: /^\s*5\s*$/ }).click();
  await page.locator(".calendar-detail-row", { hasText: "Mia Chen" }).first().waitFor();
  assert.doesNotMatch(page.url(), /\/login/, "still signed in");
});

async function expireSignIn(page: Page) {
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.startsWith("sb-") && k.endsWith("-auth-token"))!;
    const session = JSON.parse(localStorage.getItem(key)!);
    session.expires_at = Math.floor(Date.now() / 1000) - 3600;
    localStorage.setItem(key, JSON.stringify(session));
  });
}

test("Offline: the Dashboard (the app's first screen) opens after a restart with no connection and an expired sign-in", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/dashboard");
  const { page } = app;
  await runClock(page);
  await page.getByText("Welcome back, Edited").waitFor();
  const week = page.getByTestId("week-card");
  await week.locator(".week-stats").waitFor();
  const weekBefore = await week.locator(".week-stats").innerText();
  await page.waitForTimeout(2500); // the saved copy is written every 2 s

  await page.route(/supabase\.e2e\.invalid/, (route) => route.abort("internetdisconnected"));
  await expireSignIn(page);
  await page.reload();

  await page.getByText("Welcome back, Edited").waitFor({ timeout: 8000 });
  await week.locator(".week-stats").waitFor();
  assert.equal(await week.locator(".week-stats").innerText(), weekBefore, "this week's numbers from the saved copy");
  assert.doesNotMatch(page.url(), /\/login/, "still signed in");
  assert.equal(await page.locator('[role="alertdialog"]').count(), 0, "no error popup");
});

test("Offline: the iPhone app's start page goes to the Dashboard, not Login, with no connection", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/dashboard");
  const { page } = app;
  await runClock(page);
  await page.getByText("Welcome back, Edited").waitFor();
  await page.waitForTimeout(2500);
  await page.route(/supabase\.e2e\.invalid/, (route) => route.abort("internetdisconnected"));
  await expireSignIn(page);
  await page.goto(page.url().replace("/dashboard", "/app"));
  await page.waitForURL(/\/dashboard$/, { timeout: 8000 });
  await page.getByText("Welcome back, Edited").waitFor({ timeout: 8000 });
});

test("Weak signal: the Dashboard shows the saved copy after a few seconds instead of loading forever", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/dashboard");
  const { page } = app;
  await runClock(page);
  await page.getByText("Welcome back, Edited").waitFor();
  await page.waitForTimeout(2500);
  // The profile request hangs (very weak signal); everything else answers.
  await page.route(/supabase\.e2e\.invalid\/rest\/v1\/profiles/, () => new Promise(() => {}));
  await page.reload();
  await page.getByText("Welcome back, Edited").waitFor({ timeout: 9000 });
  assert.doesNotMatch(page.url(), /\/login/);
});

test("Offline: the notice shows while the device is offline", async () => {
  app = await openApp(seedWorld(), "/lessons");
  const { page } = app;
  await page.locator(".lessons-add-btn").first().waitFor();
  assert.equal(await page.getByText("showing your last update").count(), 0);
  await page.context().setOffline(true);
  await page.getByText("showing your last update").waitFor();
  await page.context().setOffline(false);
  await page.getByText("showing your last update").waitFor({ state: "detached" });
});

test("Offline: the saved copy is deleted on sign-out", async () => {
  app = await openApp(seedWorld(), "/lessons");
  const { page } = app;
  await runClock(page);
  await page.locator(".lessons-add-btn").first().waitFor();
  await page.waitForTimeout(2500);
  const saved = () => page.evaluate(() => new Promise<boolean>((resolve) => {
    const open = indexedDB.open("keyval-store");
    open.onsuccess = () => {
      const req = open.result.transaction("keyval").objectStore("keyval").get("billio-offline-cache");
      req.onsuccess = () => resolve(!!req.result);
      req.onerror = () => resolve(false);
    };
    open.onerror = () => resolve(false);
  }));
  assert.equal(await saved(), true, "saved while signed in");
  await page.evaluate(async () => {
    const mod = await import("/src/lib/supabaseClient.ts");
    await mod.supabase.auth.signOut();
  });
  const start = Date.now();
  while (await saved()) {
    if (Date.now() - start > 8000) assert.fail("timed out: deleted after sign-out");
    await new Promise((r) => setTimeout(r, 100));
  }
});

// ── Scheduled video lessons ─────────────────────────────────────────────────

function videoRoomFake(fake: ReturnType<typeof seedWorld>) {
  fake.db.virtual_rooms = fake.db.virtual_rooms ?? [];
  fake.functionResponses["virtual-room"] = (body: any) => {
    if (body.action === "create") {
      const room = { id: `room-${fake.db.virtual_rooms.length + 1}`, coach_id: "coach-1", kind: "lesson", code: "VID123", title: body.title, student_ids: body.studentIds, status: "open" };
      fake.db.virtual_rooms.push(room);
      return { room };
    }
    return { ok: true };
  };
  fake.functionResponses["send-video-invite"] = (body: any) =>
    ({ success: true, email: "grace@example.com", phone: null, lessons: fake.rows("lessons").filter((l) => l.virtual_room_id === body.roomId).length });
}

async function closeInviteNotice(page: Page, title = "Invitation sent") {
  await popup(page).waitFor();
  assert.equal(await page.locator("#notice-title").innerText(), title);
  const text = await popup(page).innerText();
  await popup(page).getByRole("button", { name: "OK" }).click();
  return text;
}

test("A video lesson gets its own room and link, with Start call in its details", async () => {
  const fake = seedWorld();
  videoRoomFake(fake);
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await openAddLessonForm(page);
  await page.locator("#studentName").fill("Liam Chen");
  await page.locator("#lessonDate").fill("2026-10-15");
  await page.locator("#startTime").fill("16:00");
  await page.locator("#hourlyRate").fill("60");
  await page.getByRole("button", { name: "Video lesson" }).click();
  await page.locator(".save-lesson-btn").click();
  await waitFor(() => fake.rows("lessons").some((l) => l.lesson_date === "2026-10-15" && l.virtual_room_id === "room-1"), "video lesson saved");
  const create = fake.requests("POST", "fn:virtual-room").find((r: any) => r.body?.action === "create");
  assert.equal(create?.body?.title, "Liam Chen");
  assert.deepEqual(create?.body?.studentIds, ["student-2"]);
  assert.match(await closeInviteNotice(page), /sent to grace@example\.com/);
  assert.deepEqual(fake.requests("POST", "fn:send-video-invite").map((r: any) => r.body?.roomId), ["room-1"]);

  await page.locator(".calendar-day-card:not(.muted)").filter({ hasText: /^\s*15\s*$/ }).click();
  const row = page.locator(".calendar-detail-row", { hasText: "Liam Chen" });
  await row.getByLabel("Video lesson").waitFor();
  await row.click();
  await page.getByText("/join/VID123").waitFor();
  await page.getByRole("button", { name: "Start call" }).click();
  await page.waitForURL(/\/virtual-lessons\/call\/room-1$/);
});

test("A repeating video lesson uses one room for the whole series", async () => {
  const fake = seedWorld();
  videoRoomFake(fake);
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await openAddLessonForm(page);
  await page.locator("#studentName").fill("Liam Chen");
  await page.locator("#lessonDate").fill("2026-10-15");
  await page.locator("#startTime").fill("16:00");
  await page.locator("#hourlyRate").fill("60");
  await page.getByRole("button", { name: "Video lesson" }).click();
  await page.locator(".lesson-recurring-toggle-row", { hasText: "Make Recurring" }).locator(".lesson-recurring-toggle-btn").click();
  await page.locator("#recurringEndDate").fill("2026-11-05");
  await page.locator(".save-lesson-btn").click();
  await waitFor(() => fake.rows("lessons").filter((l) => l.recurring_series_id).length === 4, "four Thursdays");
  assert.equal(fake.requests("POST", "fn:virtual-room").filter((r: any) => r.body?.action === "create").length, 1, "one room");
  assert.equal(fake.rows("recurring_lessons")[0].virtual_room_id, "room-1");
  assert.ok(fake.rows("lessons").filter((l) => l.recurring_series_id).every((l) => l.virtual_room_id === "room-1"));
  assert.match(await closeInviteNotice(page), /for 4 lessons was sent/);
  assert.equal(fake.requests("POST", "fn:send-video-invite").length, 1, "one invitation for the series");
});

test("If the invitation can't go out, the video lesson is still saved and Resend invite retries", async () => {
  const fake = seedWorld();
  videoRoomFake(fake);
  let fail = true;
  fake.functionResponses["send-video-invite"] = () =>
    fail ? { error: "There's no email for Liam Chen. Add one in Students, then use Resend invite." } : { success: true, email: "grace@example.com", phone: null, lessons: 1 };
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await openAddLessonForm(page);
  await page.locator("#studentName").fill("Liam Chen");
  await page.locator("#lessonDate").fill("2026-10-15");
  await page.locator("#startTime").fill("16:00");
  await page.locator("#hourlyRate").fill("60");
  await page.getByRole("button", { name: "Video lesson" }).click();
  await page.locator(".save-lesson-btn").click();
  const text = await closeInviteNotice(page, "The invitation wasn't sent");
  assert.match(text, /no email for Liam Chen/);
  assert.ok(fake.rows("lessons").some((l) => l.virtual_room_id === "room-1"), "lesson saved anyway");

  fail = false;
  await page.locator(".calendar-day-card:not(.muted)").filter({ hasText: /^\s*15\s*$/ }).click();
  await page.locator(".calendar-detail-row", { hasText: "Liam Chen" }).click();
  await page.getByRole("button", { name: "Resend invite" }).click();
  assert.match(await closeInviteNotice(page), /sent to grace@example\.com/);
});

test("Turning video off on a lesson makes it a normal lesson again", async () => {
  const fake = seedWorld();
  videoRoomFake(fake);
  fake.db.virtual_rooms.push({ id: "room-9", coach_id: "coach-1", kind: "lesson", code: "VID999", title: "Liam", student_ids: ["student-2"], status: "open" });
  const liam = fake.db.lessons.find((l: any) => l.id === "lesson-liam");
  liam.virtual_room_id = "room-9";
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await page.locator(".calendar-day-card:not(.muted)").filter({ hasText: /^\s*5\s*$/ }).click();
  await page.locator(".calendar-detail-row", { hasText: "Liam Chen" }).locator(".lesson-edit-btn").click();
  const toggle = page.getByRole("button", { name: "Video lesson" });
  assert.equal(await toggle.getAttribute("aria-pressed"), "true");
  await toggle.click();
  await page.locator(".save-lesson-btn").click();
  await waitFor(() => fake.rows("lessons").find((l) => l.id === "lesson-liam")?.virtual_room_id === null, "video removed");
});

test("After a scheduled video lesson's call there's no 'add to history' prompt", async () => {
  const fake = seedWorld();
  fake.db.virtual_rooms = [{ id: "room-v", coach_id: "coach-1", kind: "lesson", code: "VID123", title: "Liam", student_ids: ["student-2"], status: "open" }];
  fake.db.virtual_calls = [{ id: "call-v", coach_id: "coach-1", room_id: "room-v", started_at: "2026-10-14T15:00:00Z", ended_at: "2026-10-14T15:45:00Z", billable_seconds: 2700, lesson_prompt_done: false }];
  fake.db.virtual_participants = [];
  fake.db.lessons.find((l: any) => l.id === "lesson-today").virtual_room_id = "room-v";
  fake.functionResponses["virtual-room"] = () => ({
    plan: "pro", personalRoom: { id: "room-p", kind: "personal", code: "K7Q4MZ", title: "My room", student_ids: [], status: "open", created_at: "2026-10-01T00:00:00Z" },
    lessonRooms: [], hours: { includedSeconds: 108000, usedSeconds: 0, extraSeconds: 0, remainingSeconds: 108000 },
  });
  app = await openApp(fake, "/virtual-lessons");
  const { page } = app;
  await page.getByText("Your room").first().waitFor();
  await page.waitForTimeout(800);
  assert.equal(await page.getByText("Not in your history yet").count(), 0);
});

// ── Students: fill from phone contacts ──────────────────────────────────────

test("Students: a pasted +1 phone number keeps all ten digits", async () => {
  app = await openApp(seedWorld(), "/students");
  const { page } = app;
  await page.locator(".students-add-btn:visible").first().click();
  await page.locator("#studentPhone").fill("+1 (719) 555-0100");
  assert.equal(await page.locator("#studentPhone").inputValue(), "(719) 555-0100");
  await page.locator("#parentPhone").fill("17195550199");
  assert.equal(await page.locator("#parentPhone").inputValue(), "(719) 555-0199");
});

test("Students: no 'from contacts' button where the browser can't read contacts", async () => {
  app = await openApp(seedWorld(), "/students");
  const { page } = app;
  await page.locator(".students-add-btn:visible").first().click();
  await page.locator("#studentName").waitFor();
  assert.equal(await page.getByRole("button", { name: /from contacts/ }).count(), 0);
});

test("Students: on Android Chrome a parent's details fill in from contacts", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/students", { viewport: { width: 390, height: 844 } });
  const { page } = app;
  // Chrome's Contact Picker, as on Android: one contact, two numbers.
  await page.addInitScript(() => {
    (window as any).ContactsManager = function ContactsManager() {};
    (navigator as any).contacts = {
      select: async () => [{ name: ["Grace Chen"], tel: ["+1 (719) 555-0100", "719-555-0199"], email: ["grace@example.com"] }],
    };
  });
  await page.reload();
  await page.locator(".students-add-btn:visible").first().click();
  await page.getByRole("button", { name: "Parent from contacts" }).click();
  const chooser = page.getByRole("dialog", { name: "Choose details" });
  await chooser.waitFor();
  await chooser.getByLabel("719-555-0199").check();
  await chooser.getByRole("button", { name: "Use these" }).click();
  assert.equal(await page.locator("#parentName").inputValue(), "Grace Chen");
  assert.equal(await page.locator("#parentPhone").inputValue(), "(719) 555-0199");
  assert.equal(await page.locator("#parentEmail").inputValue(), "grace@example.com");
  assert.equal(await page.locator("#studentName").inputValue(), "", "the student's fields are left alone");
  assert.equal(await page.locator(".sms-consent-checkbox input").first().isChecked(), false, "SMS consent isn't ticked for the coach");
});

// ── Import lessons from a spreadsheet ───────────────────────────────────────

async function openLessonImport(page: Page) {
  // The import icon in the Lessons header.
  await page.locator(".lessons-import-btn").click();
  await page.getByRole("dialog", { name: "Import lessons" }).waitFor();
}

test("Pasted Excel rows become lessons: names cleaned, students matched, new ones created", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await openLessonImport(page);
  await page.getByRole("button", { name: /paste rows/i }).click();
  await page.locator("#liPaste").fill("Time\tName\n9:00\tLiam-foxtrot\n9:45\tAva (waltz)\n3:30\tEllie Rose - tango\n\tNo time here");
  await page.getByRole("button", { name: "Read rows" }).click();

  const rows = page.locator(".li-row");
  await rows.first().waitFor();
  assert.equal(await rows.count(), 4);
  // Liam → Liam Chen (only Liam), Ava → Ava Parker, Ellie Rose is new.
  assert.match(await rows.nth(0).innerText(), /Liam Chen/);
  assert.match(await rows.nth(1).innerText(), /Ava Parker/);
  assert.match(await rows.nth(2).innerText(), /New student/);
  assert.match(await rows.nth(3).innerText(), /Add a time/);
  assert.equal(await rows.nth(0).locator('input[aria-label="Name"]').inputValue(), "Liam");

  // 3:30 had no AM/PM: afternoon by default.
  await page.getByText("Times like 3:00 without AM/PM are").waitFor();
  assert.equal(await rows.nth(2).locator('input[type="time"]').inputValue(), "15:30");

  const lessonsBefore = fake.rows("lessons").length;
  await page.getByRole("button", { name: "Add 3 lessons" }).click();
  await waitFor(() => fake.rows("lessons").length === lessonsBefore + 3, "three lessons added");
  await page.getByRole("dialog", { name: "Import lessons" }).waitFor({ state: "detached" });

  const added = fake.rows("lessons").slice(-3);
  assert.deepEqual(added.map((l) => [l.student_id, l.lesson_date, String(l.start_time).slice(0, 5), l.duration_minutes, l.rate]), [
    ["student-2", TODAY, "09:00", 60, 60],
    ["student-1", TODAY, "09:45", 60, 60],
    [added[2].student_id, TODAY, "15:30", 60, 60],
  ]);
  const ellie = fake.rows("students").find((s) => s.id === added[2].student_id);
  assert.equal(ellie?.student_name, "Ellie Rose");
  assert.ok(fake.rows("coach_students").some((l) => l.student_id === ellie?.id), "new student linked to the coach");
});

test("A CSV with dates, lengths and a lesson already in Billio", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await openLessonImport(page);
  const csv = "Student,Date,Start,End\nAva Parker,10/20/2026,3:00 PM,3:45 PM\nMia Chen,Oct 21,16:00,16:30\n";
  await page.locator('input[type="file"]').setInputFiles({ name: "schedule.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  const rows = page.locator(".li-row");
  await rows.nth(1).waitFor();
  // Ava already has a 3:00 PM lesson on Oct 20 (seed): skipped by default.
  await rows.nth(0).getByText("Already in Billio").waitFor();
  assert.equal(await page.locator("#liDate").count(), 0, "every row has its own date");
  const before = fake.rows("lessons").length;
  await page.getByRole("button", { name: "Add 1 lesson" }).click();
  await waitFor(() => fake.rows("lessons").length === before + 1, "one lesson added");
  const mia = fake.rows("lessons").at(-1)!;
  assert.deepEqual([mia.student_id, mia.lesson_date, String(mia.start_time).slice(0, 5), mia.duration_minutes, mia.rate], ["student-3", "2026-10-21", "16:00", 30, 30]);
});

test("A weekly grid (days across, times down) imports onto the right days", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await openLessonImport(page);
  const csv = [
    ",Sunday,Monday,Tuesday,",
    "5:30am,,Liam - QS,,",
    "5:45,,Ava - Paso,Mia,",
    "6:00,,Ava - Paso,,12",
  ].join("\n");
  await page.locator('input[type="file"]').setInputFiles({ name: "week.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  const rows = page.locator(".li-row");
  await rows.nth(2).waitFor();
  assert.equal(await rows.count(), 3);
  await page.getByText(/Weekly schedule: Sun, Oct 18 – Tue, Oct 20/).waitFor();
  assert.equal(await page.locator("#liDuration").count(), 0, "each lesson's length comes from the grid");
  assert.equal(await page.getByText("Times like 3:00 without AM/PM are").count(), 0, "AM/PM follows 5:30am");

  const before = fake.rows("lessons").length;
  await page.getByRole("button", { name: "Add 3 lessons" }).click();
  await waitFor(() => fake.rows("lessons").length === before + 3, "three lessons added");
  const added = fake.rows("lessons").slice(-3).map((l) => [l.student_id, l.lesson_date, String(l.start_time).slice(0, 5), l.duration_minutes]);
  assert.deepEqual(added, [
    ["student-2", "2026-10-19", "05:30", 15],
    ["student-1", "2026-10-19", "05:45", 30],
    ["student-3", "2026-10-20", "05:45", 15],
  ]);
});

test("Lesson import: a free coach can't go past 5 students, and nothing is added on a save error", async () => {
  const fake = seedWorld();
  fake.db.coaches[0].plan = "free";
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await openLessonImport(page);
  await page.getByRole("button", { name: /paste rows/i }).click();
  await page.locator("#liPaste").fill("9:00 Ellie\n10:00 Ava");
  await page.getByRole("button", { name: "Read rows" }).click();
  const rows = page.locator(".li-row");
  await rows.nth(1).waitFor();
  assert.match(await rows.nth(0).innerText(), /Free plan: up to 5 students/);
  assert.equal(await rows.nth(0).locator('input[type="checkbox"]').isDisabled(), true);

  const before = fake.rows("lessons").length;
  fake.failNext("POST", "lessons");
  await page.getByRole("button", { name: "Add 1 lesson" }).click();
  await popup(page).waitFor();
  assert.match(await popup(page).innerText(), /Couldn't add the lessons/);
  await popup(page).getByRole("button", { name: "OK" }).click();
  assert.equal(fake.rows("lessons").length, before);
  await page.getByRole("dialog", { name: "Import lessons" }).waitFor();
});

// ── Google Calendar connect (OAuth state) ───────────────────────────────────

const googleCalls = (fake: ReturnType<typeof seedWorld>, action: string) =>
  fake.requests("POST", "fn:google-calendar").filter((r: any) => r.body?.action === action);

test("Google Calendar ignores a sign-in link this tab didn't start", async () => {
  const fake = seedWorld();
  fake.functionResponses["google-calendar"] = () => ({ connected: false });
  app = await openApp(fake, "/google-calendar?code=someone-elses-code");
  const { page } = app;
  await page.getByText("That Google sign-in couldn't be confirmed. Please tap Connect again.").waitFor();
  assert.equal(googleCalls(fake, "exchange-code").length, 0, "the stranger's code is never used");
  assert.doesNotMatch(page.url(), /code=/);
});

test("Connecting Google Calendar still works end to end", async () => {
  const fake = seedWorld();
  fake.functionResponses["google-calendar"] = (body: any) =>
    body.action === "exchange-code" ? { calendars: [{ id: "primary", summary: "Anna" }] } : { connected: false };
  app = await openApp(fake, "/google-calendar");
  const { page } = app;
  const origin = new URL(page.url()).origin;
  let sentState = "";
  // Stand in for Google: send the coach straight back with a code.
  await page.context().route(/accounts\.google\.com/, (route) => {
    sentState = new URL(route.request().url()).searchParams.get("state") || "";
    return route.fulfill({ status: 302, headers: { location: `${origin}/google-calendar?code=good-code&state=${sentState}` } });
  });
  await page.getByRole("button", { name: "Connect Google Calendar" }).click();
  await waitFor(() => googleCalls(fake, "exchange-code").length === 1, "code exchanged");
  assert.match(sentState, /^[0-9a-f]{32}$/, "a random state is sent to Google");
  assert.equal(googleCalls(fake, "exchange-code")[0].body.code, "good-code");
  assert.equal(await page.getByText("couldn't be confirmed").count(), 0);
});

// ── Past invoices archive ───────────────────────────────────────────────────

function seedPaidInvoices(fake: ReturnType<typeof seedWorld>) {
  // Deliberately out of order, across two years, with a January in each.
  const paid = (id: string, period: string, number: string) => ({
    id, coach_id: "coach-1", student_id: "student-1", invoice_number: number, status: "paid", total: 60,
    issue_date: period, due_date: period, period_start: period, period_end: period, invoice_group_id: null, pdf_path: null, notes: null,
  });
  fake.db.invoices.push(
    paid("p-jan27", "2027-01-11", "INV-2001"),
    paid("p-mar26", "2026-03-16", "INV-1003"),
    paid("p-jan26", "2026-01-12", "INV-1001"),
    paid("p-sep26", "2026-09-07", "INV-1005"),
    paid("p-mar26b", "2026-03-02", "INV-1002"),
  );
}

test("Past invoices are grouped by year, then January to December", async () => {
  const fake = seedWorld();
  seedPaidInvoices(fake);
  app = await openApp(fake, "/invoices");
  const { page } = app;
  const years = page.locator(".invoice-year-toggle");
  await years.first().waitFor();
  assert.deepEqual(await years.locator("span").allInnerTexts(), ["2026", "2027"]);

  // The latest year starts open, earlier ones folded.
  const months = () => page.locator(".invoice-month-toggle span").allInnerTexts();
  assert.deepEqual(await months(), ["January"], "only 2027's months show");
  await years.filter({ hasText: "2026" }).click();
  assert.deepEqual(await months(), ["January", "March", "September", "January"], "2026 in month order, then 2027");
  assert.match(await years.filter({ hasText: "2026" }).innerText(), /4 invoices/);

  const march = page.locator(".invoice-month-group", { has: page.locator(".invoice-month-toggle", { hasText: "March" }) });
  await march.locator(".invoice-month-toggle").click();
  assert.deepEqual(await march.locator(".invoice-week-toggle span").allInnerTexts(), ["Mar 1 – Mar 7", "Mar 15 – Mar 21"]);
  await march.locator(".invoice-week-toggle").first().click();
  await march.getByText("INV-1002").waitFor();
});

// ── Recurring lessons (Lessons page ⇄ More > Recurring Lessons) ─────────────

// Liam, Thursdays 15:00, Oct 1 – Oct 29, "Piano". Oct 22 is already invoiced
// and Oct 29 was moved to Friday Oct 30 at 17:00.
function seedLiamSeries(fake: ReturnType<typeof seedWorld>) {
  fake.db.recurring_lessons = [{
    id: "series-liam", coach_id: "coach-1", student_id: "student-2", title: "Piano", start_time: "15:00:00",
    duration_minutes: 60, hourly_rate: 60, frequency: "weekly", days_of_week: ["thursday"],
    start_date: "2026-10-01", end_date: "2026-10-29", notes: null, active: true, skipped_dates: [],
  }];
  const row = (date: string, extra: Record<string, unknown> = {}) => ({
    id: `sl-${date}`, coach_id: "coach-1", student_id: "student-2", lesson_date: date, start_time: "15:00:00",
    duration_minutes: 60, lesson_type: "Piano", hourly_rate: 60, rate: 60, billing_status: "unbilled", notes: null,
    is_recurring: true, recurring_series_id: "series-liam", recurring_occurrence_date: date, group_lesson_id: null, ...extra,
  });
  fake.db.lessons.push(
    row("2026-10-01"), row("2026-10-08"), row("2026-10-15"),
    row("2026-10-22", { billing_status: "billed" }),
    row("2026-10-30", { id: "sl-moved", start_time: "17:00:00", recurring_occurrence_date: "2026-10-29" }),
  );
}
const seriesRows = (fake: ReturnType<typeof seedWorld>) =>
  fake.rows("lessons").filter((l) => l.recurring_series_id === "series-liam");

test("A series made in Recurring Lessons gets its type on the Lessons page", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/recurring-lessons");
  const { page } = app;
  await page.locator(".rl-add-btn:visible").first().click();
  await page.getByPlaceholder("Enter or search student").fill("Liam Chen");
  await page.getByPlaceholder(/^e\.g\. Piano/).fill("Piano");
  await page.locator(".rl-day-btn", { hasText: "Thu" }).click();
  await page.locator(".invoices-save-btn").click();
  await waitFor(() => fake.rows("lessons").filter((l) => l.recurring_series_id).length === 5, "five Thursdays in October");
  const series = fake.rows("recurring_lessons")[0];
  assert.equal(series.title, "Piano");
  for (const lesson of fake.rows("lessons").filter((l) => l.recurring_series_id)) {
    assert.equal(lesson.lesson_type, "Piano", `${lesson.lesson_date} has the series' type`);
    assert.equal(lesson.recurring_series_id, series.id);
  }
});

test("Editing the entire series on the Lessons page updates More > Recurring Lessons", async () => {
  const fake = seedWorld();
  seedLiamSeries(fake);
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await page.locator(".calendar-day-card:not(.muted)").filter({ hasText: /^\s*15\s*$/ }).click();
  await page.locator(".calendar-detail-row", { hasText: "Liam Chen" }).locator(".lesson-edit-btn").click();
  await page.getByRole("button", { name: "Entire series" }).click();
  await page.locator("#editLessonType").fill("Theory");
  await page.locator("#editDurationMinutes").fill("45");
  await page.getByRole("button", { name: "Update Series" }).click();
  await waitFor(() => fake.rows("recurring_lessons")[0].title === "Theory", "series renamed");
  await waitFor(() => seriesRows(fake).some((l) => l.lesson_date === "2026-10-15" && l.duration_minutes === 45), "rebuilt");

  const on = (date: string) => seriesRows(fake).filter((l) => (l.recurring_occurrence_date || l.lesson_date) === date);
  assert.equal(on("2026-10-15")[0].lesson_type, "Theory");
  assert.equal(on("2026-10-08")[0].duration_minutes, 60, "past lessons untouched");
  assert.equal(on("2026-10-22").length, 1, "invoiced lesson kept, not duplicated");
  assert.equal(on("2026-10-22")[0].billing_status, "billed");
  assert.equal(on("2026-10-29").length, 1, "the lesson moved to Friday isn't recreated on Thursday");
  assert.equal(on("2026-10-29")[0].id, "sl-moved");

  await app.goto("/recurring-lessons");
  const card = page.locator(".rl-card", { hasText: "Liam Chen" });
  await card.waitFor();
  assert.match(await card.innerText(), /Theory/);
  assert.match(await card.innerText(), /45 min/);
});

test("Editing a series in Recurring Lessons keeps moved and invoiced lessons", async () => {
  const fake = seedWorld();
  seedLiamSeries(fake);
  app = await openApp(fake, "/recurring-lessons");
  const { page } = app;
  await page.locator(".rl-card", { hasText: "Liam Chen" }).locator(".rl-edit-btn").click();
  await page.getByPlaceholder("60", { exact: true }).fill("30");
  await page.locator(".invoices-save-btn").click();
  await waitFor(() => fake.rows("recurring_lessons")[0].duration_minutes === 30, "series saved");
  await waitFor(() => seriesRows(fake).some((l) => l.lesson_date === "2026-10-15" && l.duration_minutes === 30), "rebuilt");

  const on = (date: string) => seriesRows(fake).filter((l) => (l.recurring_occurrence_date || l.lesson_date) === date);
  assert.deepEqual(
    seriesRows(fake).map((l) => l.lesson_date).sort(),
    ["2026-10-01", "2026-10-08", "2026-10-15", "2026-10-22", "2026-10-30"],
    "one lesson per Thursday, nothing new before the series start or on the moved slot"
  );
  assert.equal(on("2026-10-15")[0].lesson_type, "Piano", "the series' type carries over");
  assert.equal(on("2026-10-22")[0].billing_status, "billed");
  assert.equal(on("2026-10-29")[0].id, "sl-moved");
  assert.equal(on("2026-10-01")[0].duration_minutes, 60, "past lessons untouched");
});

test("A lesson deleted from a series stays deleted when the whole series is edited", async () => {
  const fake = seedWorld();
  seedLiamSeries(fake);
  app = await openApp(fake, "/lessons");
  const { page } = app;
  // Delete just Oct 15 (a holiday).
  await page.locator(".calendar-day-card:not(.muted)").filter({ hasText: /^\s*15\s*$/ }).click();
  await page.locator(".calendar-detail-row", { hasText: "Liam Chen" }).locator(".lesson-edit-btn").click();
  await page.locator(".delete-lesson-btn", { hasText: /Delete Lesson/i }).click();
  await waitFor(() => !seriesRows(fake).some((l) => l.lesson_date === "2026-10-15"), "Oct 15 deleted");
  await waitFor(() => (fake.rows("recurring_lessons")[0].skipped_dates || []).includes("2026-10-15"), "date remembered");

  // Now change the whole series from another of its lessons.
  await page.locator(".calendar-day-card:not(.muted)").filter({ hasText: /^\s*30\s*$/ }).click();
  await page.locator(".calendar-detail-row", { hasText: "Liam Chen" }).locator(".lesson-edit-btn").click();
  await page.getByRole("button", { name: "Entire series" }).click();
  await page.locator("#editDurationMinutes").fill("45");
  await page.getByRole("button", { name: "Update Series" }).click();
  await waitFor(() => fake.rows("recurring_lessons")[0].duration_minutes === 45, "series updated");
  await page.waitForTimeout(400);
  assert.equal(seriesRows(fake).filter((l) => (l.recurring_occurrence_date || l.lesson_date) === "2026-10-15").length, 0,
    "the deleted lesson isn't brought back");
});

test("Recurring Lessons lists skipped dates, and one can be added back", async () => {
  const fake = seedWorld();
  seedLiamSeries(fake);
  fake.db.recurring_lessons[0].skipped_dates = ["2026-10-08", "2026-10-15"];
  fake.db.lessons = fake.db.lessons.filter((l: any) => l.id !== "sl-2026-10-15");
  app = await openApp(fake, "/recurring-lessons");
  const { page } = app;
  await page.locator(".rl-card", { hasText: "Liam Chen" }).locator(".rl-edit-btn").click();
  const chips = page.locator(".rl-skipped-chip");
  await chips.first().waitFor();
  assert.deepEqual(await chips.allInnerTexts(), ["Thu, Oct 15\n×"], "only upcoming skipped dates are listed");
  await page.getByRole("button", { name: "Add back 2026-10-15" }).click();
  await page.locator(".invoices-save-btn").click();
  await waitFor(() => seriesRows(fake).some((l) => l.lesson_date === "2026-10-15"), "Oct 15 added back");
  assert.deepEqual(fake.rows("recurring_lessons")[0].skipped_dates, ["2026-10-08"], "the past skip is kept");
});

test("Deleting a series lesson still works before the skipped-dates SQL has run", async () => {
  const fake = seedWorld();
  seedLiamSeries(fake);
  delete fake.db.recurring_lessons[0].skipped_dates;
  fake.missingColumns.add("recurring_lessons.skipped_dates");
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await page.locator(".calendar-day-card:not(.muted)").filter({ hasText: /^\s*15\s*$/ }).click();
  await page.locator(".calendar-detail-row", { hasText: "Liam Chen" }).locator(".lesson-edit-btn").click();
  await page.locator(".delete-lesson-btn", { hasText: /Delete Lesson/i }).click();
  await waitFor(() => !seriesRows(fake).some((l) => l.lesson_date === "2026-10-15"), "Oct 15 deleted");
  await page.waitForTimeout(400);
  assert.equal(await popup(page).count(), 0, "no error popup");

  await app.goto("/recurring-lessons");
  await page.locator(".rl-card", { hasText: "Liam Chen" }).locator(".rl-edit-btn").click();
  await page.getByPlaceholder("60", { exact: true }).fill("30");
  await page.locator(".invoices-save-btn").click();
  await waitFor(() => fake.rows("recurring_lessons")[0].duration_minutes === 30, "series still saves");
  assert.equal(await popup(page).count(), 0, "no error popup");
});

test("Deleting a series on the Lessons page removes it from Recurring Lessons", async () => {
  const fake = seedWorld();
  seedLiamSeries(fake);
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await page.locator(".calendar-day-card:not(.muted)").filter({ hasText: /^\s*15\s*$/ }).click();
  await page.locator(".calendar-detail-row", { hasText: "Liam Chen" }).locator(".lesson-edit-btn").click();
  await page.getByRole("button", { name: "Entire series" }).click();
  await page.locator(".delete-lesson-btn", { hasText: "Delete Series" }).click();
  await page.locator(".billio-danger-btn").click();
  await waitFor(() => fake.rows("recurring_lessons")[0].active === false, "series stopped");
  await waitFor(() => !seriesRows(fake).some((l) => l.lesson_date === "2026-10-15"), "upcoming lesson removed");
  assert.deepEqual(seriesRows(fake).map((l) => l.id).sort(), ["sl-2026-10-01", "sl-2026-10-08", "sl-2026-10-22"],
    "past and invoiced lessons stay; the upcoming moved one goes with the series");

  await app.goto("/recurring-lessons");
  await page.getByText(/No recurring lessons yet/i).waitFor();

  // An old lesson of the stopped series edits on its own, with no series option.
  await app.goto("/lessons");
  await page.locator(".calendar-day-card:not(.muted)").filter({ hasText: /^\s*8\s*$/ }).click();
  await page.locator(".calendar-detail-row", { hasText: "Liam Chen" }).locator(".lesson-edit-btn").click();
  await page.locator("#editLessonDate").waitFor();
  assert.equal(await page.getByRole("button", { name: "Entire series" }).count(), 0);
});

test("Stopping a series in Recurring Lessons clears its upcoming lessons from the Lessons page", async () => {
  const fake = seedWorld();
  seedLiamSeries(fake);
  app = await openApp(fake, "/recurring-lessons");
  const { page } = app;
  await page.locator(".rl-card", { hasText: "Liam Chen" }).locator(".rl-delete-btn").click();
  await page.getByRole("button", { name: "Stop Series" }).click();
  await waitFor(() => fake.rows("recurring_lessons")[0].active === false, "series stopped");
  await waitFor(() => !seriesRows(fake).some((l) => l.lesson_date === "2026-10-15"), "upcoming lesson removed");
  assert.equal(await popup(page).count(), 0, "no error popup");
  assert.ok(seriesRows(fake).some((l) => l.lesson_date === "2026-10-22"), "invoiced lesson stays");
});

// ── Group classes ───────────────────────────────────────────────────────────

test("Editing a group class keeps sessions added from the Lessons page", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/group-lessons");
  await app.page.locator(".rl-edit-btn").first().click();
  const title = app.page.getByPlaceholder("e.g. Saturday Group Class");
  await title.fill("Teen Squad Plus");
  await app.page.locator(".invoices-save-btn").click();
  await waitFor(() => fake.rows("group_lessons")[0].title === "Teen Squad Plus", "class saved");
  await waitFor(() => fake.requests("POST", "lessons").length > 0, "sessions regenerated");
  await app.page.waitForTimeout(300);

  const rows = fake.rows("lessons").filter((l) => l.group_lesson_id === "group-1");
  const byId = (id: string) => rows.find((r) => r.id === id);
  const on = (date: string, sid: string) => rows.filter((r) => r.lesson_date === date && r.student_id === sid);

  assert.ok(byId("gl-oneoff-4") && byId("gl-oneoff-5"), "Friday session attached from the Lessons page survives");
  assert.ok(byId("gl-moved"), "an occurrence moved to another time survives");
  assert.equal(on("2026-10-21", "student-5").length, 1, "no extra 16:00 copy next to the moved one");
  assert.equal(on("2026-10-19", "student-4").length, 1, "billed occurrence kept, not duplicated");
  assert.equal(on("2026-10-19", "student-4")[0].billing_status, "billed");
  assert.equal(on("2026-10-07", "student-4").length, 1, "past occurrences untouched");

  // Every remaining Mon/Wed from today has exactly one session per student.
  for (let d = new Date(`${TODAY}T00:00:00`); d <= new Date("2026-11-30T00:00:00"); d.setDate(d.getDate() + 1)) {
    if (d.getDay() !== 1 && d.getDay() !== 3) continue;
    const date = d.toLocaleDateString("en-CA");
    for (const sid of ["student-4", "student-5"]) {
      assert.equal(on(date, sid).length, 1, `${date} ${sid}`);
    }
  }
  assert.equal(on("2026-11-02", "student-4")[0].lesson_type, "Teen Squad Plus", "regenerated with the new details");
});

// ── Error popup ─────────────────────────────────────────────────────────────

test("A lesson that fails to save shows a Billio popup and keeps the form filled in", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await openAddLessonForm(page);
  await page.locator("#studentName").fill("Ava Parker");
  await page.locator("#lessonDate").fill("2026-10-22");
  await page.locator("#startTime").fill("13:00");
  await page.locator("#hourlyRate").fill("60");

  fake.failNext("POST", "lessons");
  await page.locator(".save-lesson-btn").click();

  await popup(page).waitFor();
  assert.equal(await page.locator("#notice-title").innerText(), "Couldn't save the lesson");
  assert.match(await popup(page).innerText(), /E2E simulated failure/);
  assert.equal(await page.locator("#studentName").inputValue(), "Ava Parker", "form kept the coach's input");

  await popup(page).getByRole("button", { name: "OK" }).click();
  await popup(page).waitFor({ state: "detached" });

  // Retrying now succeeds and closes the form.
  await page.locator(".save-lesson-btn").click();
  await waitFor(() => fake.rows("lessons").some((l) => l.lesson_date === "2026-10-22"), "lesson saved on retry");
  await page.locator("#studentName").waitFor({ state: "detached" });
});

test("An empty required field shows the Billio popup, not the browser's bubble", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await openAddLessonForm(page);
  await page.locator(".save-lesson-btn").click();

  await popup(page).waitFor();
  assert.equal(await page.locator("#notice-title").innerText(), "Check your details");
  assert.match(await popup(page).innerText(), /Please fill in Student Name\./);
  await page.keyboard.press("Escape");
  await popup(page).waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => document.activeElement?.id), "studentName", "cursor put in the empty field");
  assert.equal(fake.requests("POST", "lessons").length, 0);
});

test("Missing details show the styled warning instead of a browser alert", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await openAddLessonForm(page);
  // Spaces pass the native `required` check, so the app's own validation runs.
  await page.locator("#studentName").fill("   ");
  await page.locator("#lessonDate").fill("2026-10-22");
  await page.locator("#startTime").fill("13:00");
  await page.locator("#hourlyRate").fill("60");
  await page.locator(".save-lesson-btn").click();

  await popup(page).waitFor();
  assert.equal(await page.locator("#notice-title").innerText(), "Check your details");
  assert.match(await popup(page).innerText(), /Please enter a student name/);
  await page.keyboard.press("Escape");
  await popup(page).waitFor({ state: "detached" });
  assert.equal(fake.requests("POST", "lessons").length, 0);
});

test("A group lesson that fails to save keeps the form open with its students", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await openAddLessonForm(page);
  await page.locator(".lesson-recurring-toggle-row").first().locator("button, [role=switch], .lesson-recurring-toggle").last().click();
  const studentInput = page.getByPlaceholder("Search or add a student");
  await studentInput.fill("Noah Diaz");
  await page.locator(".group-student-add-btn").click();
  await page.locator(".group-student-chip", { hasText: "Noah Diaz" }).waitFor();
  await page.locator("#lessonDate").fill("2026-10-22");
  await page.locator("#startTime").fill("13:00");
  await page.locator("#hourlyRate").fill("60");

  fake.failNext("POST", "group_lessons");
  await page.locator(".save-lesson-btn").click();

  await popup(page).waitFor();
  assert.equal(await page.locator("#notice-title").innerText(), "Couldn't save the group lesson");
  await popup(page).getByRole("button", { name: "OK" }).click();
  assert.ok(await page.locator(".group-student-chip", { hasText: "Noah Diaz" }).isVisible(), "form still open with the roster");
  assert.equal(fake.requests("POST", "lessons").length, 0, "no orphan lesson rows");
});

test("Unexpected errors in the app show a popup instead of failing silently", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/dashboard");
  await app.page.getByText("Welcome back").waitFor();
  await app.page.evaluate(() => {
    setTimeout(() => {
      Promise.reject(new Error("boom from test"));
    }, 0);
  });
  await popup(app.page).waitFor();
  assert.equal(await app.page.locator("#notice-title").innerText(), "Something went wrong");
  assert.match(await popup(app.page).innerText(), /boom from test/);
  // The test raised this error on purpose; don't fail the global check.
  app.pageErrors.length = 0;
});

test("Deleting a saved PDF invoice asks with Billio's confirm dialog", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/pdf-invoice");
  const { page } = app;
  await page.getByText("Saved invoices").click();
  const del = page.locator(".pdfinv-draft-del").first();
  await del.waitFor();

  await del.click();
  await popup(page).waitFor();
  assert.equal(await page.locator("#notice-title").innerText(), "Delete this saved invoice?");
  await popup(page).getByRole("button", { name: "Cancel" }).click();
  await popup(page).waitFor({ state: "detached" });
  assert.equal(fake.rows("event_invoices").length, 1, "cancel keeps it");

  await del.click();
  await popup(page).getByRole("button", { name: "Delete" }).click();
  await waitFor(() => fake.rows("event_invoices").length === 0, "draft deleted after confirming");
});

test("A PDF invoice too long for one page keeps everything on further pages", async () => {
  const fake = seedWorld();
  fake.db.event_invoices[0] = {
    ...fake.db.event_invoices[0],
    line_items: Array.from({ length: 40 }, (_, i) => ({
      id: `i${i}`, category: "service", qty: 1, unit_amount: 100 + i,
      label: i === 3 ? "Choreography, music editing and costume fittings for the long program, ending with LASTWORD" : `Service ${i}`,
    })),
    travel_line_items: Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, category: "travel", qty: 1, unit_amount: 500 + i, label: `Travel ${i}` })),
    notes: Array.from({ length: 60 }, (_, i) => `Note ${i}.`).join("\n"),
  };
  fake.db.invoice_brand_settings = [{
    user_id: "user-1", business_name: "Edge Skating", accent_color: "#3b33d9", contact_email: "coach@example.com",
    contact_phone: "(555) 010-2000", address: "100 Very Long Rink Road, Building 7, Suite 1200, Colorado Springs, Colorado 80903",
    footer_note: "Payment due within 14 days. Thank you!",
  }];
  app = await openApp(fake, "/pdf-invoice");
  const { page } = app;
  await page.getByText("Saved invoices").click();
  await page.getByText("Spring Show").first().click();
  const download = page.waitForEvent("download");
  await page.locator(".pdfinv-generate").click();
  const saved = await download;
  if (process.env.KEEP_PDF) await saved.saveAs(process.env.KEEP_PDF);

  const pdf = readFileSync(await saved.path(), "latin1");
  assert.ok((pdf.match(/\/Type \/Page\b/g) ?? []).length >= 3, "several pages");
  const has = (text: string) => assert.ok(pdf.includes(`(${text}) Tj`), `"${text}" is on the PDF`);
  for (let i = 0; i < 40; i++) if (i !== 3) has(`Service ${i}`);
  for (let i = 0; i < 12; i++) has(`Travel ${i}`);
  for (let i = 0; i < 60; i++) has(`Note ${i}.`);
  assert.match(pdf, /LASTWORD\) Tj/, "a long description isn't cut off");
  for (const [, y] of pdf.matchAll(/[\d.-]+ ([\d.-]+) Td/g)) assert.ok(Number(y) > 15, `text drawn off the page at ${y}`);
});

// ── "Any time" lessons (no set time) ─────────────────────────────────────────

test("A lesson with no set time shows as Any time at the top of its day, and gets a time later", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await openAddLessonForm(page);
  await page.locator("#studentName").fill("Liam Chen");
  await page.locator("#lessonDate").fill("2026-10-20");
  await page.locator("#durationMinutes").fill("45");
  await page.getByTestId("no-set-time").click();
  assert.equal(await page.locator("#startTime").count(), 0, "no time field");
  assert.equal(await page.locator("#durationMinutes").count(), 0, "no length field: the default is used");
  await page.getByText("at your default length (60 min)").waitFor();
  assert.equal(await page.locator(".lesson-recurring-toggle-row", { hasText: "Make Recurring" }).count(), 0, "not recurring");
  await page.locator("#hourlyRate").fill("60");
  await page.locator(".save-lesson-btn").click();
  await waitFor(() => fake.rows("lessons").some((l) => l.student_id === "student-2" && l.lesson_date === "2026-10-20"), "saved");
  const saved = fake.rows("lessons").find((l) => l.student_id === "student-2" && l.lesson_date === "2026-10-20")!;
  assert.equal(saved.start_time, null);
  assert.equal(saved.duration_minutes, 60);

  // Oct 20 also has Ava Parker at 3:00 PM: the Any time lesson comes first.
  await page.locator(".calendar-day-card:not(.muted)").filter({ hasText: /^\s*20\s*$/ }).click();
  const rows = page.locator('[data-tour="lessons-day"] .calendar-detail-row');
  await rows.filter({ hasText: "Liam Chen" }).waitFor();
  assert.match(await rows.first().innerText(), /Liam Chen • Any time/);
  assert.match(await rows.nth(1).innerText(), /Ava Parker • 3:00 PM/);

  // Edit: switch "No set time" off and give it a time.
  await rows.first().locator(".lesson-edit-btn").click();
  const noTime = page.getByTestId("edit-no-set-time");
  assert.equal(await noTime.getAttribute("aria-pressed"), "true");
  await noTime.click();
  await page.locator("#editStartTime").fill("17:30");
  await page.locator(".save-lesson-btn").last().click();
  await waitFor(() => fake.rows("lessons").find((l) => l.id === saved.id)?.start_time === "17:30", "time saved");
});

test("Dashboard lists today's Any time lesson first, without a countdown", async () => {
  const fake = seedWorld();
  fake.db.lessons.push({
    ...fake.db.lessons.find((l: any) => l.id === "lesson-today"),
    id: "lesson-anytime", student_id: "student-2", start_time: null,
  });
  app = await openApp(fake, "/dashboard");
  const { page } = app;
  const rows = page.locator(".lesson-list .lesson-row");
  await rows.filter({ hasText: "Liam Chen" }).first().waitFor();
  const first = await rows.first().innerText();
  assert.match(first, /Any time[\s\S]*Liam Chen[\s\S]*Today/);
  assert.doesNotMatch(first, /NaN/);
});

test("Pro: Start timer on today's Any time lesson fills in its real start time and length", async () => {
  const fake = seedWorld();
  fake.db.lessons.push({
    ...fake.db.lessons.find((l: any) => l.id === "lesson-today"),
    id: "lesson-anytime", student_id: "student-2", start_time: null, hourly_rate: 60, rate: 60,
  });
  app = await openApp(fake, "/lessons");
  const { page } = app;
  const row = page.locator('[data-tour="lessons-day"] .calendar-detail-row', { hasText: "Liam Chen" });
  await row.waitFor();
  await row.click();
  await page.getByRole("button", { name: "Start timer" }).click();
  await page.waitForURL(/\/timer\?lesson=lesson-anytime$/);
  await page.locator(".timer-linked", { hasText: "Liam Chen" }).waitFor();
  assert.equal(await page.locator("#timerStudentName").inputValue(), "Liam Chen");

  await page.locator(".timer-start-btn").click();
  // 47 minutes later (the browser clock is frozen at 10:00 Denver time).
  await page.clock.setFixedTime(new Date("2026-10-14T10:47:00-06:00"));
  await page.waitForTimeout(1500);
  await page.locator(".timer-stop-btn").click();
  await page.getByRole("heading", { name: "Update Liam Chen's lesson?" }).waitFor();
  await page.locator(".timer-modal-save").click();
  await waitFor(() => fake.rows("lessons").find((l) => l.id === "lesson-anytime")?.start_time === "10:00", "lesson updated");
  const lesson = fake.rows("lessons").find((l) => l.id === "lesson-anytime")!;
  assert.equal(lesson.duration_minutes, 47);
  assert.equal(lesson.rate, 47);
  assert.equal(fake.requests("POST", "lessons").length, 0, "no new lesson");
  await page.getByText("Saved to Liam Chen's lesson: 10:00 AM, 47 min.").waitFor();
});

test("Free: Start timer on a lesson is a Pro feature", async () => {
  const fake = seedWorld();
  fake.db.coaches[0].plan = "free";
  app = await openApp(fake, "/lessons");
  const { page } = app;
  const row = page.locator('[data-tour="lessons-day"] .calendar-detail-row', { hasText: "Ava Parker" });
  await row.waitFor();
  await row.click();
  const button = page.getByRole("button", { name: /Start timer/ });
  await button.locator(".pro-only-bubble").waitFor();
  await button.click();
  await page.waitForURL(/\/upgrade$/);
});

test("Add lesson → Make Group names existing group classes by their students", async () => {
  const fake = seedWorld();
  fake.db.group_lessons.push({ ...fake.db.group_lessons[0], id: "group-2", title: null });
  fake.db.group_lesson_students.push(
    { id: "gls-3", group_lesson_id: "group-2", student_id: "student-1" },
    { id: "gls-4", group_lesson_id: "group-2", student_id: "student-2" },
    { id: "gls-5", group_lesson_id: "group-2", student_id: "student-3" },
  );
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await openAddLessonForm(page);
  await page.locator(".lesson-recurring-toggle-row", { hasText: "Make Group" }).locator(".lesson-recurring-toggle-btn").click();
  const options = page.locator("#groupClassSelect option");
  await options.nth(2).waitFor({ state: "attached" });
  assert.deepEqual(await options.allInnerTexts(), [
    "+ New Group Class",
    "Teen Squad · Noah Diaz, Zoe Diaz",
    "Ava Parker, Liam Chen…",
  ]);
});

test("Dashboard This Week card: ‹ › shows last week, next week and beyond", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/dashboard");
  const { page } = app;
  const card = page.getByTestId("week-card");
  const inWeek = (from: string, to: string) => fake.rows("lessons").filter((l) => l.lesson_date >= from && l.lesson_date <= to);
  const money = (rows: any[]) => `$${rows.reduce((sum, l) => sum + Number(l.rate || 0), 0).toFixed(2)}`;
  const expectWeek = async (title: RegExp, from: string, to: string) => {
    await card.locator("h3", { hasText: title }).waitFor();
    const rows = inWeek(from, to);
    await card.locator(".week-stats strong", { hasText: money(rows) }).first().waitFor();
    assert.match(await card.locator(".week-stats").innerText(), new RegExp(`\\n${rows.length}\\n`));
  };

  // Today is Wed Oct 14 2026: this week is Mon Oct 12 – Sun Oct 18.
  await expectWeek(/This Week\s*Oct 12 – 18/, "2026-10-12", "2026-10-18");
  await card.getByRole("button", { name: "Previous week" }).click();
  await expectWeek(/Last Week\s*Oct 5 – 11/, "2026-10-05", "2026-10-11");
  await card.getByRole("button", { name: "Next week" }).click();
  await card.getByRole("button", { name: "Next week" }).click();
  await expectWeek(/Next Week\s*Oct 19 – 25/, "2026-10-19", "2026-10-25");
  await card.getByRole("button", { name: "Next week" }).click();
  await expectWeek(/^Oct 26 – Nov 1$/, "2026-10-26", "2026-11-01");
});

// ── Earnings: weekly ────────────────────────────────────────────────────────

test("Earnings: the Year to Date arrows go back to earlier years and forward to this year", async () => {
  const fake = seedWorld();
  const base = fake.db.lessons.find((l: any) => l.id === "lesson-today");
  const at = (id: string, date: string, rate: number, billing_status = "paid") =>
    ({ ...base, id, lesson_date: date, rate, hourly_rate: rate, billing_status, group_lesson_id: null });
  // Today is Oct 14 2026. Earlier years: 2024 (first lesson) and 2025.
  fake.db.lessons.push(
    at("y24", "2024-11-04", 50),
    at("y25a", "2025-01-06", 60),
    at("y25b", "2025-01-13", 60),
    at("y25c", "2025-06-02", 90),
    at("y25d", "2025-06-09", 90, "billed"),
    at("y25e", "2025-12-29", 40, "unbilled"),
  );
  app = await openApp(fake, "/earnings-dashboard");
  const { page } = app;
  const label = page.locator(".ed-year-label span").first();
  const cards = page.getByTestId("year-earnings");
  await label.getByText("Year to Date — 2026").waitFor();
  assert.ok(await page.getByRole("button", { name: "Next year" }).isDisabled(), "no years after this one");

  await page.getByRole("button", { name: "Previous year" }).click();
  await label.getByText("Full Year — 2025").waitFor();
  // Paid: 60 + 60 + 90 = $210 over 2 months; all 5 lessons counted.
  await cards.getByText("$210.00").waitFor();
  assert.match(await cards.innerText(), /5[\s\S]*in 2025[\s\S]*\$105[\s\S]*monthly avg/);

  await page.getByRole("button", { name: "Previous year" }).click();
  await label.getByText("Full Year — 2024").waitFor();
  await cards.getByText("$50.00").waitFor();
  assert.ok(await page.getByRole("button", { name: "Previous year" }).isDisabled(), "stops at the first lesson's year");

  await page.getByRole("button", { name: "Next year" }).click();
  await page.getByRole("button", { name: "Next year" }).click();
  await label.getByText("Year to Date — 2026").waitFor();
});

test("Earnings shows each week of the month: earned, paid and scheduled, and other months", async () => {
  const fake = seedWorld();
  const base = fake.db.lessons.find((l: any) => l.id === "lesson-today");
  const at = (id: string, date: string, rate: number, billing_status = "unbilled") =>
    ({ ...base, id, lesson_date: date, rate, hourly_rate: rate, billing_status, group_lesson_id: null });
  // Today is Wed Oct 14 2026; October starts on a Thursday.
  fake.db.lessons = [
    at("w1", "2026-10-01", 50, "paid"),
    at("w2a", "2026-10-06", 60, "billed"),
    at("w2b", "2026-10-07", 40, "paid"),
    at("w3a", "2026-10-14", 60),
    at("w3b", "2026-10-16", 70),
    at("w5", "2026-10-27", 80),
    at("sep", "2026-09-15", 30, "paid"),
  ];
  app = await openApp(fake, "/earnings-dashboard");
  const { page } = app;
  const card = page.getByTestId("weekly-earnings");
  await card.getByText("October 2026").waitFor();
  const rows = card.locator(".ed-week-row");
  await rows.nth(4).waitFor();
  const text = await rows.allInnerTexts();
  assert.equal(text.length, 5);
  assert.match(text[0], /Oct 1 – 4[\s\S]*\$50\.00[\s\S]*1 lesson · \$50\.00 paid/);
  assert.match(text[1], /Oct 5 – 11[\s\S]*\$100\.00[\s\S]*2 lessons · \$40\.00 paid/);
  assert.match(text[2], /Oct 12 – 18[\s\S]*This week[\s\S]*\$60\.00[\s\S]*1 lesson · 1 more scheduled \(\$70\.00\)/);
  assert.doesNotMatch(text[2], /\$0\.00 paid/, "nothing paid yet isn't spelled out");
  assert.match(text[3], /Oct 19 – 25[\s\S]*—[\s\S]*Nothing scheduled yet/);
  assert.match(text[4], /Oct 26 – 31[\s\S]*\$80\.00[\s\S]*1 scheduled/);
  assert.match(await card.locator(".ed-weeks-total").innerText(), /Month so far[\s\S]*\$210\.00 \(\$90\.00 paid\)/);

  await card.getByRole("button", { name: "Previous month" }).click();
  await card.getByText("September 2026").waitFor();
  await card.locator(".ed-week-row", { hasText: "Sep 14 – 20" }).filter({ hasText: "$30.00" }).waitFor();
  assert.match(await card.locator(".ed-weeks-total").innerText(), /Month total[\s\S]*\$30\.00/);
});

// ── Lessons date-range loading ──────────────────────────────────────────────

test("Lessons page loads by month and shows lessons after moving to the next month", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await page.getByText("Ava Parker • 3:00 PM").first().waitFor();

  const lessonGets = fake.requests("GET", "lessons");
  assert.ok(lessonGets.length > 0);
  for (const r of lessonGets) {
    assert.ok(r.params.getAll("lesson_date").some((v) => v.startsWith("gte.")), "every lessons query is date-bounded");
  }

  // .calendar-top buttons: « year, ‹ month, › month, » year
  await page.locator(".calendar-top button").nth(2).click();
  await page.getByText("November 2026").waitFor();
  await page.locator(".calendar-day-card:not(.muted)").filter({ hasText: /^\s*10\s*$/ }).click();
  await page.getByText("Ava Parker • 3:00 PM").first().waitFor();
  assert.ok(
    fake.requests("GET", "lessons").some((r) => r.params.getAll("lesson_date").includes("gte.2027-01-01")),
    "two months ahead is prefetched in the background"
  );
});

// ── Smoke: every main page renders ──────────────────────────────────────────

test("Every main page renders without crashing", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/dashboard");
  for (const path of [
    "/dashboard", "/lessons", "/students", "/invoices", "/group-lessons", "/recurring-lessons",
    "/profile", "/settings", "/more", "/pdf-invoice", "/earnings-dashboard", "/referrals", "/upgrade", "/timer",
  ]) {
    await app.goto(path);
    await app.page.waitForTimeout(700);
    assert.equal(await app.page.getByText("Billio hit an unexpected error").count(), 0, `${path} crashed`);
    assert.equal(await popup(app.page).count(), 0, `${path} showed an error popup on load`);
  }
});

// ── First-visit walkthroughs (PageTour) ─────────────────────────────────────

test("A new coach sees the Dashboard walkthrough once, remembered on the server", async () => {
  const fake = seedWorld();
  fake.rows("coaches")[0].tours_seen = [];
  app = await openApp(fake, "/dashboard", { storage: { billio_dashboard_tutorial_seen: null } });
  const { page } = app;
  const tip = page.locator(".page-tour-card");
  await tip.waitFor();
  assert.match(await tip.innerText(), /Start here/);
  await page.locator(".page-tour-next").click();
  await page.locator(".page-tour-next").click();
  await page.getByRole("button", { name: "Got it" }).click();
  await tip.waitFor({ state: "detached" });
  await waitFor(() => (fake.rows("coaches")[0].tours_seen ?? []).includes("dashboard"), "saved as seen");
});

test("A coach who saw the walkthrough elsewhere doesn't see it on a new device", async () => {
  const fake = seedWorld();
  fake.rows("coaches")[0].tours_seen = ["dashboard", "lessons", "students", "invoices", "more"];
  app = await openApp(fake, "/dashboard", { storage: { billio_dashboard_tutorial_seen: null } });
  await app.page.getByText("Welcome back").waitFor();
  await app.page.waitForTimeout(1200);
  assert.equal(await app.page.locator(".page-tour-card").count(), 0);
});

test("Settings: Show again replays the walkthroughs, starting on the Dashboard", async () => {
  const fake = seedWorld();
  fake.rows("coaches")[0].tours_seen = ["dashboard", "lessons", "students", "invoices", "more"];
  app = await openApp(fake, "/settings");
  const { page } = app;
  await page.getByRole("button", { name: "Show again" }).click();
  await waitFor(() => page.url().endsWith("/dashboard"), "went to the Dashboard");
  await page.locator(".page-tour-card").waitFor();
  assert.deepEqual(fake.rows("coaches")[0].tours_seen, []);
});

// ── Upgrade: Apple subscribers ──────────────────────────────────────────────

test("Upgrade on the website: an App Store subscriber manages it with Apple, not Stripe", async () => {
  const fake = seedWorld();
  Object.assign(fake.rows("coaches")[0], {
    plan: "pro",
    billing_source: "apple",
    subscription_status: "active",
    subscription_period_end: "2026-11-14T10:00:00Z",
    stripe_subscription_id: null,
  });
  app = await openApp(fake, "/upgrade");
  const { page } = app;
  await page.locator(".up-manage").waitFor();
  assert.match(await page.locator(".up-manage").innerText(), /through the App Store/);
  assert.equal(await page.getByRole("button", { name: "Cancel subscription" }).count(), 0);
  assert.match(await page.locator(".up-already-pro").innerText(), /Renews in/);
});

// ── Shared helpers (student lookup, invoice cleanup, notifications) ─────────

test("A new student typed into the lesson form is created once and reused after", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/lessons");
  const { page } = app;
  const studentsBefore = fake.rows("students").length;

  for (const [name, date] of [["Ruby Stone", "2026-10-22"], ["  ruby STONE ", "2026-10-29"]]) {
    await openAddLessonForm(page);
    await page.locator("#studentName").fill(name);
    await page.locator("#lessonDate").fill(date);
    await page.locator("#startTime").fill("13:00");
    await page.locator("#hourlyRate").fill("60");
    await page.locator(".save-lesson-btn").click();
    await waitFor(() => fake.rows("lessons").some((l) => l.lesson_date === date), `lesson on ${date}`);
    await page.locator("#studentName").waitFor({ state: "detached" });
  }

  const ruby = fake.rows("students").filter((s) => s.student_name.toLowerCase() === "ruby stone");
  assert.equal(ruby.length, 1, "one student, not two");
  assert.equal(fake.rows("students").length, studentsBefore + 1);
  assert.ok(fake.rows("coach_students").some((l) => l.student_id === ruby[0].id && l.coach_id === "coach-1"), "linked to the coach");
  const rubyLessons = fake.rows("lessons").filter((l) => ["2026-10-22", "2026-10-29"].includes(l.lesson_date));
  assert.deepEqual(rubyLessons.map((l) => l.student_id), [ruby[0].id, ruby[0].id]);
});

test("A group lesson with a new and an existing student only creates the new one", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/lessons");
  const { page } = app;
  const studentsBefore = fake.rows("students").length;
  await openAddLessonForm(page);
  await page.locator(".lesson-recurring-toggle-row").first().locator("button, [role=switch], .lesson-recurring-toggle").last().click();
  for (const name of ["noah diaz", "New Kid"]) {
    await page.getByPlaceholder("Search or add a student").fill(name);
    await page.locator(".group-student-add-btn").click();
  }
  await page.locator("#lessonDate").fill("2026-10-22");
  await page.locator("#startTime").fill("13:00");
  await page.locator("#hourlyRate").fill("60");
  await page.locator(".save-lesson-btn").click();
  await waitFor(() => fake.rows("lessons").filter((l) => l.lesson_date === "2026-10-22").length === 2, "two group rows");

  assert.equal(fake.rows("students").length, studentsBefore + 1, "only New Kid was created");
  const ids = fake.rows("lessons").filter((l) => l.lesson_date === "2026-10-22").map((l) => l.student_id);
  assert.ok(ids.includes("student-4"), "existing Noah Diaz reused despite different case");
});

test("Deleting a lesson on the Lessons page re-totals its invoice", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await page.locator(".calendar-day-card:not(.muted)").filter({ hasText: /^\s*5\s*$/ }).click();
  await page.locator(".calendar-detail-row", { hasText: "Mia Chen" }).locator(".lesson-edit-btn").click();
  await page.locator(".delete-lesson-btn").click();
  await waitFor(() => !fake.rows("lessons").some((l) => l.id === "lesson-mia"), "lesson deleted");

  const invoice = fake.rows("invoices").find((i) => i.id === "invoice-mia")!;
  assert.equal(invoice.total, 60, "total drops from 120 to the remaining lesson");
  assert.equal(invoice.status, "unbilled");
});

test("Deleting a student's only invoiced lesson from the Students page removes the empty invoice", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/students");
  const { page } = app;
  await page.locator(".students-row", { hasText: "Liam Chen" }).first().click();
  const invoiceRow = page.locator(".students-detail-row", { hasText: "INV-1001" });
  await invoiceRow.waitFor();
  await page.locator(".students-detail-row", { hasText: "October 5, 2026" }).first().click();
  await page.locator(".students-lesson-delete-action").click();
  await waitFor(() => !fake.rows("lessons").some((l) => l.id === "lesson-liam"), "lesson deleted");

  assert.ok(!fake.rows("invoices").some((i) => i.id === "invoice-liam"), "invoice with no lessons left is deleted");
  await invoiceRow.waitFor({ state: "detached", timeout: 3000 }); // student's invoice list updates without a reload
  assert.ok(fake.rows("invoices").some((i) => i.id === "invoice-mia"), "other invoices untouched");
});

test("Deleting the 'complete tutorials' notification on desktop keeps it deleted", async () => {
  const fake = seedWorld();
  fake.rows("notifications").push({
    id: "notif-tutorial", profile_id: "profile-1", type: "tutorial_reset", title: "Complete tutorials again",
    message: "Tap here to reset the walkthroughs.", is_read: false, created_at: "2026-10-10T12:00:00Z",
  });
  app = await openApp(fake, "/lessons", { storage: { billio_tutorial_reset_notification_deleted: null } });
  const { page } = app;
  await page.locator(".desktop-bell-btn").click();
  await page.locator(".desktop-notif-item", { hasText: "Complete tutorials again" }).locator(".desktop-notif-delete").click();
  // "Delete" hides it but keeps the row, so it can't come back on another device.
  await waitFor(() => !!fake.rows("notifications").find((n) => n.id === "notif-tutorial")?.dismissed_at, "notification dismissed");

  // Even with this browser's "deleted" flag gone (another device, cleared data).
  await app.close();
  app = await openApp(fake, "/dashboard", { storage: { billio_tutorial_reset_notification_deleted: null } });
  await app.page.getByText("Welcome back").waitFor();
  await app.page.waitForTimeout(500);
  assert.equal(
    fake.rows("notifications").filter((n) => n.type === "tutorial_reset").length, 1,
    "the Dashboard did not re-create it"
  );
  await app.page.locator(".desktop-bell-btn").click();
  await app.page.waitForTimeout(300);
  assert.equal(
    await app.page.locator(".desktop-notif-item", { hasText: "Complete tutorials again" }).count(), 0,
    "a dismissed notification isn't shown"
  );
});

test("A notification delete the database silently blocks shows an error instead of vanishing", async () => {
  const fake = seedWorld();
  fake.rows("notifications").push({
    id: "notif-blocked", profile_id: "profile-1", type: "tutorial_reset", title: "Complete tutorials again",
    message: "Tap here to reset the walkthroughs.", is_read: false, created_at: "2026-10-10T12:00:00Z",
  });
  fake.silentlyBlocked.add("PATCH notifications"); // RLS without an UPDATE policy
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await page.locator(".desktop-bell-btn").click();
  const item = page.locator(".desktop-notif-item", { hasText: "Complete tutorials again" });
  await item.locator(".desktop-notif-delete").click();

  await popup(page).waitFor();
  assert.equal(await page.locator("#notice-title").innerText(), "Couldn't delete the notification");
  assert.match(await popup(page).innerText(), /permission/);
  await popup(page).getByRole("button", { name: "OK" }).click();
  assert.ok(await item.isVisible(), "still listed, because it still exists");
});

// ── Export records ──────────────────────────────────────────────────────────

test("Earnings → Export downloads the lessons and monthly summary CSVs", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/earnings-dashboard");
  const { page } = app;
  await page.locator(".ed-export-entry").click();
  await page.getByRole("dialog", { name: "Export records" }).waitFor();
  assert.equal(await page.locator(".ed-export-period.active").innerText(), "2026", "defaults to this year in October");

  const read = async (buttonText: string) => {
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.locator(".ed-export-option", { hasText: buttonText }).click(),
    ]);
    const { readFile } = await import("node:fs/promises");
    return { name: download.suggestedFilename(), text: await readFile((await download.path())!, "utf8") };
  };

  const lessonsCsv = await read("All lessons");
  assert.equal(lessonsCsv.name, "billio-lessons-2026.csv");
  const lines = lessonsCsv.text.replace(/^\uFEFF/, "").trim().split("\r\n");
  const expected = fake.rows("lessons").filter((l) => l.lesson_date.startsWith("2026-")).length;
  assert.equal(lines.length, expected + 1, "header + one row per 2026 lesson");
  assert.match(lines[0], /^Date,Start time,Student,Lesson type,/);
  assert.ok(lines.some((l) => l.startsWith("2026-10-05,14:00,Liam Chen,") && l.includes("INV-1001")), "invoice number included");
  assert.ok(lines.some((l) => l.includes("Teen Squad")), "group class title included");

  const summary = await read("Monthly summary");
  assert.equal(summary.name, "billio-monthly-summary-2026.csv");
  const sLines = summary.text.replace(/^\uFEFF/, "").trim().split("\r\n");
  assert.equal(sLines.length, 1 + 12 + 1, "header, 12 months, total");
  assert.match(sLines.at(-1)!, new RegExp(`^Total,${expected},`));

  // An empty period warns instead of downloading an empty file.
  await page.locator(".ed-export-period", { hasText: "2025" }).click();
  await page.locator(".ed-export-option", { hasText: "Monthly summary" }).click();
  await popup(page).waitFor();
  assert.equal(await page.locator("#notice-title").innerText(), "Nothing to export");
  await popup(page).getByRole("button", { name: "OK" }).click();

  // A backwards custom range is caught before any request.
  await page.locator(".ed-export-period", { hasText: "Custom" }).click();
  await page.locator(".ed-export-dates input").first().fill("2026-12-01");
  await page.locator(".ed-export-dates input").last().fill("2026-01-01");
  const before = fake.requests("GET", "lessons").length;
  await page.locator(".ed-export-option", { hasText: "All lessons" }).click();
  await popup(page).waitFor();
  assert.match(await popup(page).innerText(), /start date/);
  assert.equal(fake.requests("GET", "lessons").length, before);
});

// ── Announcements ───────────────────────────────────────────────────────────

const announcement = {
  id: "notif-announce", profile_id: "profile-1", type: "announcement:csv-export",
  title: "New: export to a spreadsheet", message: "Download your lessons and earnings as a CSV.",
  link: "/earnings-dashboard", is_read: false, created_at: "2026-10-14T09:00:00Z",
};

test("Tapping an announcement in the desktop bell opens its page and marks it read", async () => {
  const fake = seedWorld();
  fake.rows("notifications").push({ ...announcement });
  app = await openApp(fake, "/lessons");
  const { page } = app;
  await page.locator(".desktop-bell-btn").click();
  // Tap the title — the centre of a desktop item is its trash button.
  await page.locator(".desktop-notif-item strong", { hasText: "New: export to a spreadsheet" }).click();
  await page.waitForURL("**/earnings-dashboard");
  await waitFor(() => fake.rows("notifications")[0].is_read === true, "marked read");
});

test("Tapping an announcement in the phone notification panel opens its page", async () => {
  const fake = seedWorld();
  fake.rows("notifications").push({ ...announcement });
  app = await openApp(fake, "/dashboard");
  const { page } = app;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".dashboard-bell").click();
  await page.locator(".notification-item", { hasText: "New: export to a spreadsheet" }).click();
  await page.waitForURL("**/earnings-dashboard");
  await waitFor(() => fake.rows("notifications")[0].is_read === true, "marked read");
});

// ── Optional Venmo / Zelle ──────────────────────────────────────────────────

test("Settings: optional Venmo/Zelle are cleaned up, previewed and saved", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/settings");
  const { page } = app;
  const venmo = page.getByPlaceholder("your-username");
  await venmo.waitFor();
  assert.equal(await page.locator(".settings-pay-preview").count(), 0, "no preview while empty");

  // An invalid username warns and saves nothing.
  await venmo.fill("anna smith");
  await page.locator(".settings-save-btn").first().click();
  await popup(page).waitFor();
  assert.match(await popup(page).innerText(), /5–30 letters/);
  await popup(page).getByRole("button", { name: "OK" }).click();
  assert.equal(fake.requests("PATCH", "coaches").length, 0);

  await venmo.fill("https://venmo.com/u/Coach-Anna");
  await page.getByPlaceholder("you@email.com or (555) 123-4567").fill("+1 555 010 2000");
  await page.getByPlaceholder("So parents know they're paying the right person").fill("Anna Smith");
  const preview = page.locator(".settings-pay-preview");
  await preview.getByText("Pay $120.00 with Venmo").waitFor();
  assert.match(await preview.innerText(), /@Coach-Anna/);
  assert.match(await preview.innerText(), /\(555\) 010-2000/);

  await page.locator(".settings-save-btn").first().click();
  await waitFor(() => fake.rows("coaches")[0].venmo_handle === "Coach-Anna", "payment details saved");
  const coach = fake.rows("coaches")[0];
  assert.equal(coach.zelle_contact, "(555) 010-2000");
  assert.equal(coach.zelle_name, "Anna Smith");
});

test("Settings still works before the payment columns exist (SQL not run yet)", async () => {
  const fake = seedWorld();
  for (const col of ["venmo_handle", "zelle_contact", "zelle_name"]) fake.missingColumns.add(`coaches.${col}`);
  app = await openApp(fake, "/settings");
  const { page } = app;
  await page.getByText("Payment details aren't available yet.").waitFor();
  await page.locator(".settings-chip", { hasText: "24" }).first().click().catch(() => {});
  await page.locator(".settings-save-btn").first().click();
  await waitFor(() => fake.requests("PATCH", "coaches").length > 0, "other settings saved");
  await page.waitForTimeout(300);
  assert.equal(await popup(page).count(), 0, "no error popup");
});

const payLink = (fake: any, payment: Record<string, unknown> | null) => {
  fake.functionResponses["get-payment-reminder-invoice"] = () => ({
    success: true, already_paid: false, group: null, grandTotal: null, payment,
    invoice: { id: "invoice-liam", invoice_number: "INV-1001", total: 60, status: "unbilled", due_date: "2026-10-13",
      students: { student_name: "Liam Chen" } },
  });
  fake.functionResponses["mark-invoice-paid"] = () => ({
    success: true, invoice: { id: "invoice-liam", invoice_number: "INV-1001", total: 60, students: { student_name: "Liam Chen" } },
  });
};

test("Parent pay link shows Venmo and Zelle when the coach added them", async () => {
  const fake = seedWorld();
  payLink(fake, { coach_name: "Coach Anna", venmo_handle: "Coach-Anna", zelle_contact: "(555) 010-2000", zelle_name: "Anna Smith" });
  app = await openApp(fake, "/pay?token=tok-123");
  const { page } = app;
  await page.getByRole("heading", { name: "Pay Coach Anna" }).waitFor();

  const venmo = page.locator(".pay-option-venmo");
  assert.match(await venmo.innerText(), /Pay \$60\.00 with Venmo/);
  const href = new URL((await venmo.getAttribute("href"))!);
  assert.equal(href.origin + href.pathname, "https://venmo.com/Coach-Anna");
  assert.equal(href.searchParams.get("amount"), "60.00");
  assert.equal(href.searchParams.has("note"), false, "no pre-filled note");
  assert.equal(await venmo.getAttribute("target"), "_blank");

  const zelle = page.locator(".pay-option-zelle");
  assert.match(await zelle.innerText(), /\(555\) 010-2000/);
  assert.match(await zelle.innerText(), /Anna Smith/);
  assert.equal(await zelle.locator(".pay-copy-btn").count(), 2, "copy address + amount");
  assert.doesNotMatch(await page.locator(".pay-options").innerText(), /payment note/, "no note instruction");

  await page.getByRole("button", { name: "✓ I've sent the payment" }).click();
  await page.getByRole("heading", { name: "Invoice Marked as Paid" }).waitFor();
  assert.equal(fake.requests("POST", "fn:mark-invoice-paid").length, 1);
});

test("Parent pay link without Venmo or Zelle is worded for the parent, with no app button", async () => {
  const fake = seedWorld();
  payLink(fake, null);
  app = await openApp(fake, "/pay?token=tok-123");
  const { page } = app;
  await page.getByRole("heading", { name: "Mark Invoice as Paid?" }).waitFor();
  assert.equal(await page.locator(".pay-options").count(), 0);
  assert.equal(await page.getByRole("button", { name: "Open app instead" }).count(), 0);
  assert.doesNotMatch(await page.locator(".mip-card").innerText(), /expires in 7 days|in Billio/);
  await page.getByRole("button", { name: "✓ I've paid" }).click();
  await page.getByRole("heading", { name: "Invoice Marked as Paid" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Open Billio" }).count(), 0);
});

test("Parent opening a link the coach already marked paid is thanked, even after it expired", async () => {
  const fake = seedWorld();
  fake.functionResponses["get-payment-reminder-invoice"] = () => ({
    success: true, already_paid: true, group: null, grandTotal: null, payment: null, coach_name: "Coach Anna",
    invoice: { id: "invoice-liam", invoice_number: "INV-1001", total: 60, status: "paid", due_date: "2026-10-13",
      students: { student_name: "Liam Chen" } },
  });
  app = await openApp(fake, "/pay?token=tok-123");
  const { page } = app;
  await page.getByRole("heading", { name: "Already Paid" }).waitFor();
  assert.match(await page.locator(".mip-card").innerText(),
    /Thanks! Coach Anna already has this invoice marked as paid\. There's nothing else to do\./);
  assert.equal(await page.getByRole("button", { name: "Open Billio" }).count(), 0);
});

test("Parent opening an expired link is told to ask the coach for a new one", async () => {
  const fake = seedWorld();
  fake.functionResponses["get-payment-reminder-invoice"] = () => ({
    expired: true, coach_name: "Coach Anna", error: "This payment link has expired.",
  });
  app = await openApp(fake, "/pay?token=tok-123");
  const { page } = app;
  await page.getByRole("heading", { name: "Link Expired" }).waitFor();
  assert.match(await page.locator(".mip-card").innerText(),
    /This payment link has expired\. Contact Coach Anna for a new one\./);
  assert.equal(await page.getByRole("button").count(), 0, "nothing to tap");
});

test("Parent tapping I've paid after the coach marked it paid sees Already Paid", async () => {
  const fake = seedWorld();
  payLink(fake, null);
  fake.functionResponses["mark-invoice-paid"] = () => ({
    success: true, already_paid: true, invoice: { id: "invoice-liam", invoice_number: "INV-1001", total: 60 },
  });
  app = await openApp(fake, "/pay?token=tok-123");
  const { page } = app;
  await page.getByRole("button", { name: "✓ I've paid" }).click();
  await page.getByRole("heading", { name: "Already Paid" }).waitFor();
  assert.match(await page.locator(".mip-card").innerText(), /There's nothing else to do/);
});

test("The coach's reminder link keeps the coach wording and Open Billio", async () => {
  const fake = seedWorld();
  payLink(fake, null);
  app = await openApp(fake, "/mark-invoice-paid?token=tok-123");
  const { page } = app;
  await page.getByRole("heading", { name: "Mark Invoice as Paid?" }).waitFor();
  await page.getByRole("button", { name: "Open app instead" }).waitFor();
  assert.match(await page.locator(".mip-card").innerText(), /expires in 7 days/);
  await app.close();

  const expired = seedWorld();
  expired.functionResponses["get-payment-reminder-invoice"] = () => ({ expired: true, coach_name: "Coach Anna" });
  app = await openApp(expired, "/mark-invoice-paid?token=tok-123");
  await app.page.getByRole("heading", { name: "Link Expired" }).waitFor();
  assert.match(await app.page.locator(".mip-card").innerText(), /Open Billio to mark the invoice paid/);
  await app.page.getByRole("button", { name: "Open Billio" }).waitFor();
});

test("Settings: 'include in emails and texts' appears with Venmo/Zelle, is on by default, and can be turned off", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/settings");
  const { page } = app;
  const venmo = page.getByRole("switch", { name: /Venmo/ });
  const zelle = page.getByRole("switch", { name: /Zelle/ });
  await page.getByPlaceholder("your-username").waitFor();
  assert.equal(await venmo.count(), 0, "hidden while no payment details");

  await page.getByPlaceholder("your-username").fill("Coach-Anna");
  await page.getByPlaceholder("you@email.com or (555) 123-4567").fill("anna@example.com");
  await venmo.waitFor({ state: "attached" });
  assert.equal(await venmo.isChecked(), true, "on by default");
  assert.equal(await zelle.isChecked(), true, "on by default");
  assert.equal(await page.getByRole("switch", { name: /Pay online/ }).count(), 0, "no cards set up");

  await page.locator(".settings-pay-switch", { hasText: "Venmo" }).click();
  assert.equal(await page.locator(".settings-pay-preview .pay-option-venmo").count(), 0, "preview follows the switch");
  await page.locator(".settings-save-btn").first().click();
  await waitFor(() => fake.rows("coaches")[0].venmo_handle === "Coach-Anna", "saved");
  const coach = fake.rows("coaches")[0];
  assert.equal(coach.offer_venmo, false);
  assert.equal(coach.offer_zelle, true);
  assert.equal(coach.payment_in_messages, true, "Zelle is still sent");
});

test("Settings: fields are large enough that phones don't zoom in", async () => {
  const fake = seedWorld();
  fake.rows("coaches")[0].zelle_contact = "anna@example.com";
  app = await openApp(fake, "/settings");
  const { page } = app;
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByPlaceholder("your-username").waitFor();
  const sizes: number[] = await page.locator(".settings-page input:not([type=checkbox]):not([type=file]), .settings-page select")
    .evaluateAll((els) => els.map((el) => parseFloat(getComputedStyle(el).fontSize)));
  assert.ok(sizes.length >= 5, "found the fields");
  assert.deepEqual(sizes.filter((size) => size < 16), []);
});

test("Settings: PayPal can be added and switched off on its own", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/settings");
  const { page } = app;
  const name = page.getByPlaceholder("The part after paypal.me/");
  await name.waitFor();
  await name.fill("https://paypal.me/CoachAnna");
  const paypal = page.getByRole("switch", { name: /PayPal/ });
  await paypal.waitFor({ state: "attached" });
  assert.equal(await paypal.isChecked(), true, "on by default");
  await page.locator(".settings-pay-preview .pay-option-paypal").waitFor();

  await page.locator(".settings-pay-switch", { hasText: "PayPal" }).click();
  assert.equal(await page.locator(".settings-pay-preview .pay-option-paypal").count(), 0, "preview follows the switch");
  await page.locator(".settings-save-btn").first().click();
  await waitFor(() => fake.rows("coaches")[0].paypal_handle === "CoachAnna", "saved");
  assert.equal(fake.rows("coaches")[0].offer_paypal, false);
});

test("A parent can pay with PayPal from the pay link", async () => {
  const fake = seedWorld();
  payLink(fake, { coach_name: "Coach Anna", paypal_handle: "CoachAnna" });
  app = await openApp(fake, "/pay?token=tok-123");
  const { page } = app;
  const link = page.locator(".pay-option-paypal");
  await link.waitFor();
  assert.match(String(await link.getAttribute("href")), /^https:\/\/paypal\.me\/CoachAnna\/\d+\.\d\dUSD$/);
  await page.getByRole("button", { name: "✓ I've sent the payment" }).waitFor();
});

test("Settings: an active card coach can stop sending Pay online", async () => {
  const fake = seedWorld();
  fake.functionResponses["connect-account"] = (body: any) => ({
    available: true, state: "active", livemode: false, card_payments_on: body.action === "set-card-payments" ? body.on : true,
  });
  app = await openApp(fake, "/settings");
  const { page } = app;
  const card = page.getByRole("switch", { name: /Pay online/ });
  await card.waitFor({ state: "attached" });
  assert.equal(await card.isChecked(), true);
  await page.locator(".settings-pay-switch", { hasText: "Pay online" }).click();
  await page.locator(".settings-save-btn").first().click();
  await waitFor(
    () => fake.requests("POST", "fn:connect-account").some((r: any) => r.body?.action === "set-card-payments" && r.body?.on === false),
    "card choice saved",
  );
});

test("Settings: a coach who hasn't set up cards is pointed to setup", async () => {
  const fake = seedWorld();
  fake.functionResponses["connect-account"] = () => ({ available: true, state: "not_started", livemode: false, card_payments_on: true });
  app = await openApp(fake, "/settings");
  const { page } = app;
  await page.locator(".settings-pay-setup").waitFor();
  assert.equal(await page.getByRole("switch", { name: /Pay online/ }).count(), 0);
  await page.getByRole("button", { name: "Set up", exact: true }).click();
  await waitFor(() => page.url().endsWith("/payments"), "opened Accept Payments");
});

test("Settings: nothing about cards when payments aren't available to the coach", async () => {
  const fake = seedWorld();
  fake.functionResponses["connect-account"] = () => ({ available: false });
  app = await openApp(fake, "/settings");
  const { page } = app;
  await page.getByPlaceholder("your-username").waitFor();
  await waitFor(() => fake.requests("POST", "fn:connect-account").length > 0, "status checked");
  assert.equal(await page.locator(".settings-pay-setup").count(), 0);
  assert.equal(await page.locator(".settings-pay-methods").count(), 0);
});

// ── Onboarding: optional Venmo / Zelle ──────────────────────────────────────

const onboardingNext = (page: Page) => page.locator(".ob-primary").click();

// Welcome → name → rate → contact → invoices, ending on the payments step.
async function fillOnboardingBasics(page: Page) {
  await page.getByRole("button", { name: "Get started" }).click();
  await page.locator("#visibleName").fill("Coach Anna");
  await onboardingNext(page);
  await page.locator("#defaultHourlyRate").fill("60");
  await onboardingNext(page);
  await page.locator("#phoneNumber").fill("7195550100");
  await onboardingNext(page);
  await page.getByRole("heading", { name: "How should invoices reach families?" }).waitFor();
  await onboardingNext(page);
  await page.getByRole("heading", { name: "How do parents pay you?" }).waitFor();
}
const paymentWrites = (fake: any) =>
  fake.requests("PATCH", "coaches").filter((r: any) => r.body && "venmo_handle" in r.body);

test("Onboarding: a new coach can add Venmo and Zelle and keep them in messages", async () => {
  const fake = seedWorld({ withProfile: false });
  app = await openApp(fake, "/dashboard");
  const { page } = app;
  await fillOnboardingBasics(page);
  assert.equal(await page.locator(".onboarding-pay-choices .onboarding-choice.active").innerText(), "Other", "Other is the default");
  assert.equal(await page.locator("#onboardingVenmo").count(), 0, "no fields for Other");

  await page.locator(".onboarding-pay-choices .onboarding-choice", { hasText: "Both" }).click();
  await page.locator("#onboardingVenmo").fill("@Coach-Anna");
  await page.locator("#onboardingZelle").fill("Anna@Example.com");
  await page.locator("#onboardingZelleName").fill("Anna Smith");
  assert.equal(await page.locator(".onboarding-pay-toggle input").isChecked(), true, "include in messages: on by default");
  await page.getByRole("button", { name: "Finish setup" }).click();

  await waitFor(() => fake.rows("coaches").some((c) => c.venmo_handle === "Coach-Anna"), "payment details saved");
  const coach = fake.rows("coaches").find((c) => c.venmo_handle === "Coach-Anna")!;
  assert.equal(coach.zelle_contact, "anna@example.com");
  assert.equal(coach.zelle_name, "Anna Smith");
  assert.equal(coach.payment_in_messages, true);
  assert.equal(coach.setup_completed, true);
});

test("Onboarding: 'Other' (the default) saves no payment details", async () => {
  const fake = seedWorld({ withProfile: false });
  app = await openApp(fake, "/dashboard");
  const { page } = app;
  await fillOnboardingBasics(page);
  await page.getByRole("button", { name: "Finish setup" }).click();
  await waitFor(() => fake.rows("coaches").some((c) => c.setup_completed === true), "setup completed");
  await page.waitForTimeout(300);
  assert.equal(paymentWrites(fake).length, 0);
});

test("Onboarding: picking Venmo but leaving it blank still finishes, without a warning", async () => {
  const fake = seedWorld({ withProfile: false });
  app = await openApp(fake, "/dashboard");
  const { page } = app;
  await fillOnboardingBasics(page);
  await page.locator(".onboarding-pay-choices .onboarding-choice", { hasText: "Venmo" }).click();
  await page.getByRole("button", { name: "Finish setup" }).click();
  await waitFor(() => fake.rows("coaches").some((c) => c.setup_completed === true), "setup completed");
  await page.waitForTimeout(300);
  assert.equal(await popup(page).count(), 0, "no warning for an empty optional field");
  assert.equal(paymentWrites(fake).length, 0);
});

test("Delete account: shows it's working and can't be pressed twice; a failure brings the form back", async () => {
  const fake = seedWorld();
  let answer: (body: unknown) => void = () => undefined;
  fake.functionResponses["delete-account"] = () => new Promise((resolve) => { answer = resolve; });
  app = await openApp(fake, "/settings");
  const { page } = app;
  const calls = () => fake.requests("POST", "fn:delete-account").length;
  await page.getByText("Delete Account", { exact: true }).first().click();
  const field = page.getByLabel("Type DELETE to confirm");
  const button = page.getByRole("button", { name: "Delete", exact: true });
  assert.equal(await button.isDisabled(), true, "needs the word first");
  await field.fill("DELETE");
  await button.click();
  await page.getByText("Deleting your account…").waitFor();
  assert.equal(await button.count(), 0, "nothing left to press");
  await page.locator(".billio-confirm-overlay").click({ position: { x: 5, y: 5 } });
  assert.ok(await page.getByText("Deleting your account…").isVisible(), "can't be dismissed while deleting");
  await waitFor(() => calls() === 1, "delete requested");

  answer({ error: "nope" });
  await page.getByText(/Something went wrong/).waitFor();
  await button.click();
  await waitFor(() => calls() === 2, "second try");
  answer({ success: true });
  await page.waitForURL((url) => !url.pathname.startsWith("/settings"));
});

test("Onboarding: one question per screen, with Back, a progress bar, and the name from sign-up", async () => {
  const fake = seedWorld();
  fake.db.coaches[0].setup_completed = false;
  app = await openApp(fake, "/dashboard");
  const { page } = app;
  await page.getByRole("heading", { name: "Welcome to Billio, Edited" }).waitFor();
  await page.getByRole("button", { name: "Get started" }).click();
  assert.equal(await page.locator("#visibleName").inputValue(), "Edited Name", "starts from the sign-up name");
  await page.locator("#visibleName").fill("");
  await onboardingNext(page);
  await popup(page).waitFor();
  assert.match(await popup(page).innerText(), /Add the name families will see/);
  await popup(page).getByRole("button", { name: "OK" }).click();
  await page.locator("#visibleName").fill("Coach Anna");
  await onboardingNext(page);
  await page.locator("#defaultHourlyRate").waitFor();
  await page.getByRole("button", { name: "Back" }).click();
  assert.equal(await page.locator("#visibleName").inputValue(), "Coach Anna", "Back keeps what was typed");
  await page.getByRole("button", { name: "Skip for now" }).click();
  await page.locator(".ob-overlay").waitFor({ state: "detached" });
  assert.equal(fake.rows("coaches")[0].setup_completed, false, "skipping saves nothing");
});

test("Onboarding contact: email alone is enough; a Pro coach with both picks Email + text after agreeing to texts", async () => {
  const fake = seedWorld();
  fake.db.coaches[0].setup_completed = false; // Pro in the seed
  app = await openApp(fake, "/dashboard");
  const { page } = app;
  await page.getByRole("button", { name: "Get started" }).click();
  await onboardingNext(page);
  await page.locator("#defaultHourlyRate").fill("80");
  await onboardingNext(page);

  // Only the email (from sign-up): no choice to make.
  assert.equal(await page.locator("#onboardingEmail").inputValue(), "edited@example.com");
  await page.getByText("Billio will email you at edited@example.com.").waitFor();
  assert.equal(await page.locator(".ob-option").count(), 0);

  // A phone too: choose how.
  await page.locator("#phoneNumber").fill("7195550100");
  await page.locator(".ob-option", { hasText: "Email + text" }).click();
  await onboardingNext(page);
  await popup(page).waitFor();
  assert.match(await popup(page).innerText(), /agree to texts/);
  await popup(page).getByRole("button", { name: "OK" }).click();
  await page.locator(".ob-consent input").check();
  await page.locator("#onboardingEmail").fill("anna@coach.com");
  await onboardingNext(page);
  await page.locator(".ob-option", { hasText: "Text message" }).click();
  await onboardingNext(page);
  await page.getByRole("button", { name: "Finish setup" }).click();

  await waitFor(() => fake.rows("coaches")[0].setup_completed === true, "setup saved");
  const coach = fake.rows("coaches")[0];
  assert.equal(coach.preferred_communication, "both");
  assert.equal(coach.preferred_invoice_delivery, "text");
  assert.equal(coach.default_hourly_rate, 80);
  assert.equal(coach.phone_number, "(719) 555-0100");
  assert.equal(coach.sms_consent, true);
  await waitFor(() => fake.rows("profiles")[0].email === "anna@coach.com", "contact email saved to the profile");
});

test("Onboarding rate: other rates can be added (name + amount) and are saved as the coach's rates", async () => {
  const fake = seedWorld({ withProfile: false });
  app = await openApp(fake, "/dashboard");
  const { page } = app;
  await page.getByRole("button", { name: "Get started" }).click();
  await page.locator("#visibleName").fill("Coach Anna");
  await onboardingNext(page);
  await page.locator("#defaultHourlyRate").fill("75");
  await page.getByRole("button", { name: /Charge different rates\?/ }).click();
  await page.getByLabel("Rate 2 name").fill("Group lesson");
  await page.getByLabel("Rate 2 amount").fill("40");
  await page.getByRole("button", { name: "Add another rate" }).click();
  await page.getByLabel("Rate 3 name").fill("Competition");
  await onboardingNext(page);
  await popup(page).waitFor();
  assert.match(await popup(page).innerText(), /name and an amount, or remove it/);
  await popup(page).getByRole("button", { name: "OK" }).click();
  await page.getByLabel("Rate 3 amount").fill("120");
  await onboardingNext(page);
  await onboardingNext(page); // contact (email from sign-up)
  await onboardingNext(page); // invoices
  await page.getByRole("button", { name: "Finish setup" }).click();
  await waitFor(() => fake.rows("coaches").some((c) => c.setup_completed === true), "setup saved");
  const coach = fake.rows("coaches").find((c) => c.setup_completed === true)!;
  assert.equal(coach.default_hourly_rate, 75);
  assert.deepEqual(coach.custom_rates, [{ name: "Group lesson", amount: 40 }, { name: "Competition", amount: 120 }]);
});

test("Onboarding contact: a Free coach with only a phone is asked for an email (texts are Pro)", async () => {
  const fake = seedWorld({ withProfile: false });
  app = await openApp(fake, "/dashboard");
  const { page } = app;
  await page.getByRole("button", { name: "Get started" }).click();
  await page.locator("#visibleName").fill("Coach Anna");
  await onboardingNext(page);
  await page.locator("#defaultHourlyRate").fill("60");
  await onboardingNext(page);
  await page.locator("#onboardingEmail").fill("");
  await page.locator("#phoneNumber").fill("7195550100");
  assert.ok(await page.locator(".ob-option.locked", { hasText: "Text message" }).isVisible(), "texts shown as Pro");
  await onboardingNext(page);
  await popup(page).waitFor();
  assert.match(await popup(page).innerText(), /Texts from Billio are a Pro feature\. Add your email/);
  await popup(page).getByRole("button", { name: "OK" }).click();
  await page.locator("#onboardingEmail").fill("anna@coach.com");
  await onboardingNext(page);
  await page.getByRole("heading", { name: "How should invoices reach families?" }).waitFor();
});

// ── Card payments (More → Payments) ─────────────────────────────────────────

const connectStatus = (state: string, extra: Record<string, unknown> = {}) => ({
  available: true, state, card_payments_on: true, livemode: false, ...extra,
});

// Stands in for Stripe's Connect.js: same custom elements, no network.
const CONNECT_JS_STUB = `
  const setters = ["setOnLoadError", "setOnLoaderStart", "setFullTermsOfServiceUrl", "setRecipientTermsOfServiceUrl",
    "setPrivacyPolicyUrl", "setSkipTermsOfServiceCollection", "setCollectionOptions", "setOnStepChange",
    "setOnSectionOpen", "setOnNotificationsChange", "setDefaultFilters"];
  for (const tag of ["account-onboarding", "account-management", "notification-banner", "balances", "payments", "payouts-list", "documents"]) {
    class Stub extends HTMLElement {
      connectedCallback() { this.textContent = "stub " + tag; }
      setConnector() {}
      setOnExitInternalOnly(listener) { window.__connectExit = listener; }
    }
    for (const name of setters) Stub.prototype[name + "InternalOnly"] = function () {};
    customElements.define("stripe-connect-" + tag, Stub);
  }
  window.StripeConnect = { init: (params) => {
    params.fetchClientSecret().then((secret) => { window.__connectSecret = secret; });
    return { connect: () => {}, update: () => {}, logout: async () => {} };
  } };
`;

const CONNECT_JS_URL = "https://connect-js.stripe.com/**";
const stubConnectJs = (page: Page) =>
  page.route(CONNECT_JS_URL, (route) => route.fulfill({ contentType: "text/javascript", body: CONNECT_JS_STUB }));

const connectCalls = (fake: any, action: string) =>
  fake.requests("POST", "fn:connect-account").filter((r: any) => r.body?.action === action);

const openPayments = async (fake: any) => {
  app = await openApp(fake, "/more");
  await stubConnectJs(app.page);
  const row = app.page.locator(".more-card", { hasText: "Accept Payments" });
  await row.waitFor();
  await row.click();
  await app.page.locator(".ref-title", { hasText: "Accept Payments" }).waitFor();
  return app;
};

test("Coaches not on the payments list make no extra requests and never see the page", async () => {
  const fake = seedWorld();
  fake.db.coaches[0].id = "some-other-coach";
  fake.functionResponses["connect-account"] = () => connectStatus("active"); // even if the server said yes
  app = await openApp(fake, "/more");
  const { page, navigate } = app;
  await page.locator(".more-list-item", { hasText: "Settings" }).waitFor();
  await page.waitForTimeout(400);
  assert.equal(await page.locator(".more-card", { hasText: "Accept Payments" }).count(), 0);

  await page.evaluate(() => {
    new MutationObserver(() => {
      if (document.querySelector(".ref-title, .payments-primary-btn")) (window as any).__sawPayments = true;
    }).observe(document.body, { childList: true, subtree: true });
  });
  await navigate("/payments");
  await waitFor(() => page.url().endsWith("/more"), "sent back to More");
  await page.locator(".more-list-item", { hasText: "Settings" }).waitFor();

  assert.equal(await page.evaluate(() => (window as any).__sawPayments ?? false), false, "page never rendered");
  assert.equal(fake.requests("POST", "fn:connect-account").length, 0, "no payments requests");
  const loaded: string[] = await page.evaluate(() => performance.getEntriesByType("resource").map((e) => e.name));
  assert.equal(loaded.filter((url) => url.includes("stripe")).length, 0, "nothing from Stripe");
  assert.equal(await popup(page).count(), 0, "no error popup");
});

test("Payments stays hidden from coaches who aren't allowed, even by URL", async () => {
  const fake = seedWorld();
  fake.functionResponses["connect-account"] = () => ({ available: false });
  app = await openApp(fake, "/more");
  const { page, navigate } = app;
  await page.locator(".more-list-item", { hasText: "Settings" }).waitFor();
  await waitFor(() => connectCalls(fake, "status").length > 0, "status asked");
  await page.waitForTimeout(300);
  assert.equal(await page.locator(".more-card", { hasText: "Accept Payments" }).count(), 0);

  await navigate("/payments");
  await waitFor(() => page.url().endsWith("/more"), "sent back to More");
  assert.equal(await popup(page).count(), 0, "no error popup");
});

test("Payments stays hidden and quiet when the backend isn't deployed yet", async () => {
  const fake = seedWorld();
  // What the app gets today, before the function exists: no `available` field.
  app = await openApp(fake, "/more");
  const { page } = app;
  await page.locator(".more-list-item", { hasText: "Settings" }).waitFor();
  await page.waitForTimeout(400);
  assert.equal(await page.locator(".more-card", { hasText: "Accept Payments" }).count(), 0);
  assert.equal(await popup(page).count(), 0, "no error popup");
});

test("A coach enrolls, finishes with Stripe and can switch cards off", async () => {
  const fake = seedWorld();
  let current = connectStatus("not_started");
  fake.functionResponses["connect-account"] = (body: any) => {
    if (body.action === "enroll") current = connectStatus("onboarding");
    if (body.action === "session") return { client_secret: "cs_e2e" };
    if (body.action === "set-card-payments") current = connectStatus("active", { card_payments_on: body.on });
    return current;
  };
  const { page } = await openPayments(fake);

  const body = page.locator(".ref-body");
  await page.getByRole("button", { name: "Set up card payments" }).waitFor();
  const intro = await body.innerText();
  assert.match(intro, /\$57\.36/, "fee example");
  assert.match(intro, /Venmo and Zelle keep working/, "stays optional");
  assert.doesNotMatch(intro, /\btax/i, "no tax wording");
  assert.match(intro, /Test mode/);
  assert.equal(connectCalls(fake, "session").length, 0, "Stripe isn't loaded until enrolled");

  await page.getByRole("button", { name: "Set up card payments" }).click();
  await page.locator("stripe-connect-account-onboarding").waitFor();
  assert.equal(connectCalls(fake, "enroll").length, 1);
  assert.match(await body.innerText(), /customer support address/, "address tip during setup");
  await page.waitForFunction(() => (window as any).__connectSecret === "cs_e2e");

  // Stripe reports the coach finished; the page re-checks and moves on.
  current = connectStatus("active");
  await page.evaluate(() => (window as any).__connectExit());
  await page.getByText("You're ready to take cards").waitFor();
  await page.locator("stripe-connect-account-management").waitFor();
  await page.locator("stripe-connect-notification-banner").waitFor();
  assert.equal(await page.locator("stripe-connect-account-onboarding").count(), 0);

  const cards = page.getByRole("switch");
  assert.equal(await cards.isChecked(), true);
  await page.locator(".payments-switch").click();
  await waitFor(() => connectCalls(fake, "set-card-payments").length === 1, "saved");
  assert.equal(connectCalls(fake, "set-card-payments")[0].body.on, false);
  await page.locator(".payments-switch input:not(:checked)").waitFor({ state: "attached" });
  assert.equal(await popup(page).count(), 0, "no error popup");
});

test("An active coach sees their balance, payments, withdrawals and total received", async () => {
  const fake = seedWorld();
  const row = (id: string, amount_cents: number, status: string, extra: Record<string, unknown> = {}) => ({
    id, coach_id: "coach-1", amount_cents, refunded_cents: 0, status, needs_review: false, livemode: false,
    created_at: `2026-10-0${id}T12:00:00Z`, ...extra,
  });
  fake.db.invoice_payments = [
    row("1", 6000, "succeeded"),
    row("2", 4000, "partially_refunded", { refunded_cents: 1000 }),
    row("3", 2500, "refunded", { refunded_cents: 2500 }),
    row("4", 1000, "pending"),
    row("5", 5000, "succeeded", { needs_review: true }),
    row("6", 9900, "succeeded", { livemode: true }),
    row("7", 7700, "succeeded", { coach_id: "someone-else" }),
  ];
  fake.functionResponses["connect-account"] = (body: any) =>
    body.action === "session" ? { client_secret: "cs_e2e" } : connectStatus("active");
  const { page } = await openPayments(fake);

  for (const tag of ["balances", "payments", "payouts-list", "account-management", "documents"]) {
    await page.locator(`stripe-connect-${tag}`).waitFor();
  }
  const received = await page.locator(".payments-received").innerText();
  assert.match(received, /\$140\.00/, "paid minus refunds, this coach and mode only");
  assert.match(received, /3 payments/);
  await page.getByText("A payment needs your review").waitFor();

  fake.db.invoice_payments = fake.db.invoice_payments.map((p: any) => ({ ...p, application_fee_cents: 60, stripe_fee_cents: 204, paid_at: "2026-10-05T18:00:00Z", invoice_ids: ["invoice-liam"], primary_invoice_id: "invoice-liam" }));
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export with fees (CSV)" }).click()]);
  assert.equal(download.suggestedFilename(), "billio-card-payments.csv");
  assert.equal(await popup(page).count(), 0, "export didn't fail");
  const body = await page.locator(".ref-body").innerText();
  assert.match(body, /Standard transfers are free/);
  assert.doesNotMatch(body, /cost 1%/, "Stripe sets the expedited fee, so the page mustn't promise one");
  assert.match(body, /Stripe keeps its processing fee/);
  assert.doesNotMatch(body, /\btax/i);
});

test("Each Stripe account state shows the right message", async () => {
  for (const [state, text] of [
    ["in_review", "Stripe is reviewing your details"],
    ["action_needed", "Stripe needs a bit more information"],
  ] as const) {
    const fake = seedWorld();
    fake.functionResponses["connect-account"] = (body: any) =>
      body.action === "session" ? { client_secret: "cs_e2e" } : connectStatus(state);
    const { page, close } = await openPayments(fake);
    await page.getByText(text).waitFor();
    await page.locator("stripe-connect-notification-banner").waitFor();
    assert.equal(await page.getByRole("switch").count(), 0, "no card switch until active");
    await close();
  }
  app = null;
});

test("A failed enrollment reports the reason and keeps the coach on the page", async () => {
  const fake = seedWorld();
  fake.functionResponses["connect-account"] = (body: any) =>
    body.action === "enroll" ? { error: "Stripe is having a moment." } : connectStatus("not_started");
  const { page } = await openPayments(fake);
  await page.getByRole("button", { name: "Set up card payments" }).click();
  await popup(page).waitFor();
  assert.match(await popup(page).innerText(), /Couldn't set up card payments/);
  assert.match(await popup(page).innerText(), /Stripe is having a moment/);
  await page.getByRole("button", { name: "OK" }).click();
  await page.getByRole("button", { name: "Set up card payments" }).waitFor();
});

test("If Stripe can't load, the page offers a retry instead of an error popup", async () => {
  const fake = seedWorld();
  fake.functionResponses["connect-account"] = (body: any) =>
    body.action === "session" ? { client_secret: "cs_e2e" } : connectStatus("onboarding");
  const { page } = await openPayments(fake);
  await page.unroute(CONNECT_JS_URL);
  await page.reload();
  const retry = page.getByRole("button", { name: "Try again" });
  await retry.waitFor();
  assert.equal(await popup(page).count(), 0, "no error popup");

  await stubConnectJs(page);
  await retry.click();
  await page.locator("stripe-connect-account-onboarding").waitFor();
});

test("If the status check fails, Payments offers a retry and stays on the page", async () => {
  const fake = seedWorld();
  let fail = false;
  fake.functionResponses["connect-account"] = () => (fail ? { error: "Down." } : connectStatus("not_started"));
  const { page, navigate } = await openPayments(fake);
  await page.getByRole("button", { name: "Set up card payments" }).waitFor();

  fail = true;
  await navigate("/more");
  await page.locator(".more-list-item", { hasText: "Settings" }).waitFor();
  await navigate("/payments");
  await page.getByRole("button", { name: "Try again" }).waitFor();
  assert.ok(page.url().endsWith("/payments"));

  fail = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await page.getByRole("button", { name: "Set up card payments" }).waitFor();
});

test("Accept Payments sits under Group Lessons and Virtual Lessons, and can be pinned", async () => {
  const fake = seedWorld();
  fake.functionResponses["connect-account"] = () => connectStatus("not_started");
  app = await openApp(fake, "/more");
  const { page } = app;
  await page.locator(".more-card", { hasText: "Accept Payments" }).waitFor();
  const titles = await page.locator(".more-card h3").allInnerTexts();
  const group = titles.findIndex((t) => t.startsWith("Group"));
  assert.equal(titles[group + 1], "Virtual Lessons");
  assert.equal(titles[group + 2], "Accept Payments");
  assert.equal(await page.locator(".more-card", { hasText: "Accept Payments" }).locator(".more-pin-btn").count(), 1);
  assert.equal(await page.locator(".more-list-item", { hasText: "Payments" }).count(), 0, "not in Account any more");
});

test("Accept Payments shows on More at once, without waiting for the server", async () => {
  const fake = seedWorld();
  fake.functionResponses["connect-account"] = async () => {
    await new Promise((resolve) => setTimeout(resolve, 4000));
    return connectStatus("not_started");
  };
  app = await openApp(fake, "/more");
  const { page } = app;
  await page.locator(".more-card", { hasText: "Accept Payments" }).waitFor({ timeout: 2500 });
});

test("A coach the server turned down doesn't see Accept Payments flash on the next visit", async () => {
  const fake = seedWorld();
  fake.functionResponses["connect-account"] = () => ({ available: false });
  app = await openApp(fake, "/more");
  const { page, navigate } = app;
  await waitFor(() => connectCalls(fake, "status").length > 0, "status asked");
  await waitFor(() => fake.requests("POST", "fn:connect-account").length > 0, "answered");
  await page.waitForTimeout(300);
  fake.functionResponses["connect-account"] = async () => {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return { available: false };
  };
  await navigate("/settings");
  await page.evaluate(() => { location.href = "/more"; });
  await page.locator(".more-list-item", { hasText: "Settings" }).waitFor();
  for (let i = 0; i < 10; i++) {
    assert.equal(await page.locator(".more-card", { hasText: "Accept Payments" }).count(), 0, "never shown");
    await page.waitForTimeout(150);
  }
});

test("Input zoom is off on Accept Payments only", async () => {
  const fake = seedWorld();
  fake.functionResponses["connect-account"] = () => connectStatus("not_started");
  const { page, navigate } = await openPayments(fake);
  const viewport = () => page.locator('meta[name="viewport"]').getAttribute("content");
  await page.getByRole("button", { name: "Set up card payments" }).waitFor();
  assert.match((await viewport())!, /maximum-scale=1/);
  await navigate("/more");
  await page.locator(".more-card", { hasText: "Accept Payments" }).waitFor();
  assert.doesNotMatch((await viewport())!, /maximum-scale/);
});

// ── Parents paying by card on /pay ──────────────────────────────────────────

const VENMO = { coach_name: "Coach Anna", venmo_handle: "Coach-Anna" };
const cardReady = { available: true, amount_cents: 6000, coach_name: "Coach Anna" };
const cardButton = (page: Page) => page.getByRole("button", { name: "Pay $60.00 by card or Apple Pay" });
const checkoutCalls = (fake: any, action: string) =>
  fake.requests("POST", "fn:create-invoice-checkout").filter((r: any) => r.body?.action === action);

test("A coach with only cards: parent pays by card, with no 'I've paid' button", async () => {
  const fake = seedWorld();
  payLink(fake, null);
  fake.functionResponses["create-invoice-checkout"] = (body: any) =>
    body.action === "checkout" ? { url: `${origin}/pay?token=tok-123&paid=1` } : cardReady;
  let origin = "";
  app = await openApp(fake, "/pay?token=tok-123");
  const { page } = app;
  origin = new URL(page.url()).origin;
  await page.getByRole("heading", { name: "Pay Coach Anna" }).waitFor();
  await cardButton(page).waitFor();
  assert.equal(await page.getByRole("button", { name: /I've sent|mark as paid/ }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Open app instead" }).count(), 0);

  const statusChecks = checkoutCalls(fake, "status").length; // StrictMode runs the load twice in dev
  await cardButton(page).click();
  await page.getByRole("heading", { name: "Payment Received" }).waitFor();
  assert.equal(checkoutCalls(fake, "checkout").length, 1);
  assert.match(await page.locator(".mip-invoice-card").innerText(), /INV-1001/);
  assert.equal(fake.requests("POST", "fn:mark-invoice-paid").length, 0, "the webhook marks it paid, not the page");
  assert.equal(checkoutCalls(fake, "status").length, statusChecks, "no card status check after paying");
});

test("A Pay online link waits for a slow card option instead of offering 'mark as paid'", async () => {
  const fake = seedWorld();
  payLink(fake, null);
  fake.functionResponses["create-invoice-checkout"] = async () => {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return cardReady;
  };
  app = await openApp(fake, "/pay?token=tok-123&card=1");
  const { page } = app;
  await cardButton(page).waitFor();
  assert.equal(await page.getByRole("button", { name: /mark as paid/ }).count(), 0);
});

test("Card payers see who processes the payment; other pay links don't", async () => {
  const fake = seedWorld();
  payLink(fake, null);
  fake.functionResponses["create-invoice-checkout"] = () => cardReady;
  app = await openApp(fake, "/pay?token=tok-123");
  await cardButton(app.page).waitFor();
  const notice = app.page.locator(".mip-card-legal");
  assert.match(await notice.innerText(), /processed by Stripe/);
  assert.equal(await notice.getByRole("link", { name: "Terms" }).getAttribute("href"), "/terms");
  await app.close();

  const plain = seedWorld();
  payLink(plain, null);
  plain.functionResponses["create-invoice-checkout"] = () => ({ available: false });
  app = await openApp(plain, "/pay?token=tok-123");
  await app.page.getByRole("heading", { name: "Mark Invoice as Paid?" }).waitFor();
  assert.equal(await app.page.locator(".mip-card-legal").count(), 0);
});

test("Terms and Privacy name Billio LLC and Stripe", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/terms");
  await app.page.getByRole("heading", { name: "Payment Processing by Stripe" }).waitFor();
  const terms = await app.page.locator(".legal-card").innerText();
  assert.match(terms, /operated by Billio LLC/);
  assert.match(terms, /at least 30 days' notice/);
  assert.doesNotMatch(terms, /\[|\btax/i, "no leftover placeholders or tax language");
  await app.close();

  app = await openApp(seedWorld(), "/privacy");
  await app.page.getByRole("heading", { name: "Privacy Policy" }).first().waitFor();
  const privacy = await app.page.locator(".legal-card").innerText();
  assert.match(privacy, /operated by Billio LLC/);
  assert.match(privacy, /Stripe receives that personal data/);
  assert.doesNotMatch(privacy, /\[/);
});

test("Cards alongside Venmo: both shown, card first", async () => {
  const fake = seedWorld();
  payLink(fake, VENMO);
  fake.functionResponses["create-invoice-checkout"] = () => cardReady;
  app = await openApp(fake, "/pay?token=tok-123");
  const { page } = app;
  await cardButton(page).waitFor();
  await page.locator(".pay-option-venmo").waitFor();
  await page.getByRole("button", { name: "✓ I've sent the payment" }).waitFor();
  const cardTop = (await cardButton(page).boundingBox())!.y;
  const venmoTop = (await page.locator(".pay-option-venmo").boundingBox())!.y;
  assert.ok(cardTop < venmoTop, "card above Venmo");
});

test("If card payment can't start, the parent is told and stays on the page", async () => {
  const fake = seedWorld();
  payLink(fake, null);
  fake.functionResponses["create-invoice-checkout"] = (body: any) =>
    body.action === "checkout" ? { error: "Card payment isn't available for this invoice." } : cardReady;
  app = await openApp(fake, "/pay?token=tok-123");
  const { page } = app;
  await cardButton(page).click();
  await popup(page).waitFor();
  assert.match(await popup(page).innerText(), /isn't available for this invoice/);
  await page.getByRole("button", { name: "OK" }).click();
  assert.equal(await cardButton(page).isEnabled(), true);
});

for (const [name, reply] of [
  ["isn't enrolled", { available: false }],
  ["hasn't been deployed", {}],
  ["fails", { error: "Down." }],
] as const) {
  test(`Pay link is unchanged when the card service ${name}`, async () => {
    const fake = seedWorld();
    payLink(fake, null);
    fake.functionResponses["create-invoice-checkout"] = () => reply;
    app = await openApp(fake, "/pay?token=tok-123");
    const { page } = app;
    await page.getByRole("heading", { name: "Mark Invoice as Paid?" }).waitFor();
    await page.getByRole("button", { name: "✓ I've paid" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Open app instead" }).count(), 0, "parents have no app to open");
    assert.equal(await page.getByRole("button", { name: /by card/ }).count(), 0);
    assert.equal(await popup(page).count(), 0, "no error popup");
  });
}

// ── Invoice settings: custom "every N weeks / months" schedules ─────────────

async function openInvoiceSettings(page: Page) {
  await page.locator(".invoices-settings-btn").first().click();
  await page.locator(".invoice-settings-form").waitFor();
}
const generateSection = (page: Page) => page.locator(".invoice-settings-section", { hasText: "Generate Invoices" });
const autoSection = (page: Page) => page.locator(".invoice-settings-section", { hasText: "Automatic Invoices" });

test("Invoice settings: generate invoices every 6 weeks", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/invoices");
  const { page } = app;
  await openInvoiceSettings(page);
  const section = generateSection(page);
  await section.locator("select").first().selectOption("custom");
  await section.getByLabel("Number of weeks or months").selectOption("6");
  await section.locator(".input-block", { hasText: /^Day/ }).locator("select").selectOption("1");
  // Today is Wednesday, October 14 in the test clock.
  assert.equal(await section.locator(".invoice-settings-next").innerText(), "Next: Monday, October 19");
  assert.match(await page.locator(".invoice-settings-section", { hasText: "Send Review Reminder" }).innerText(), /once after each run/);
  await page.locator(".invoice-settings-save-btn").click();
  await waitFor(() => fake.rows("coaches")[0].invoice_generation_every === 6, "saved");
  const coach = fake.rows("coaches")[0];
  assert.equal(coach.invoice_generation_frequency, "weekly");
  assert.equal(coach.invoice_generation_day, 1);
  assert.equal(coach.invoice_generation_anchor, TODAY);
  assert.equal(coach.auto_invoice_every, 1, "sending untouched");

  await openInvoiceSettings(page);
  assert.equal(await generateSection(page).locator("select").first().inputValue(), "custom", "shows Custom again");
  assert.equal(await generateSection(page).getByLabel("Number of weeks or months").inputValue(), "6");
});

test("Invoice settings: saving other settings keeps a custom schedule's start date", async () => {
  const fake = seedWorld();
  Object.assign(fake.rows("coaches")[0], { invoice_generation_every: 6, invoice_generation_anchor: "2026-09-01" });
  app = await openApp(fake, "/invoices");
  const { page } = app;
  await openInvoiceSettings(page);
  await generateSection(page).locator('input[type="time"]').fill("16:00");
  await page.locator(".invoice-settings-save-btn").click();
  await waitFor(() => String(fake.rows("coaches")[0].invoice_generation_time).startsWith("16:00"), "saved");
  assert.equal(fake.rows("coaches")[0].invoice_generation_anchor, "2026-09-01");

  await openInvoiceSettings(page);
  await generateSection(page).getByLabel("Number of weeks or months").selectOption("4");
  await page.locator(".invoice-settings-save-btn").click();
  await waitFor(() => fake.rows("coaches")[0].invoice_generation_every === 4, "saved");
  assert.equal(fake.rows("coaches")[0].invoice_generation_anchor, TODAY, "a new schedule starts today");
});

test("Invoice settings: send automatically every 3 months", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/invoices");
  const { page } = app;
  await openInvoiceSettings(page);
  const section = autoSection(page);
  await section.locator("select").first().selectOption("yes");
  await section.locator(".input-block", { hasText: "Frequency" }).locator("select").selectOption("custom");
  await section.getByLabel("Number of weeks or months").selectOption("3");
  await section.getByLabel("Weeks or months", { exact: true }).selectOption("month");
  await section.locator(".input-block", { hasText: "Day of month" }).locator("select").selectOption("20");
  assert.equal(await section.locator(".invoice-settings-next").innerText(), "Next: Tuesday, October 20");
  await page.locator(".invoice-settings-save-btn").click();
  await waitFor(() => fake.rows("coaches")[0].auto_invoice_every === 3, "saved");
  const coach = fake.rows("coaches")[0];
  assert.equal(coach.auto_invoice_frequency, "monthly");
  assert.equal(coach.auto_invoice_day_of_month, 20);
  assert.equal(coach.auto_invoice_anchor, TODAY);
});

test("Invoice settings: no Custom, and saving still works, before the SQL is run", async () => {
  const fake = seedWorld();
  for (const col of ["invoice_generation_every", "invoice_generation_anchor", "auto_invoice_every", "auto_invoice_anchor"]) {
    fake.missingColumns.add(`coaches.${col}`);
  }
  app = await openApp(fake, "/invoices");
  const { page } = app;
  await openInvoiceSettings(page);
  assert.equal(await generateSection(page).locator('option[value="custom"]').count(), 0);
  await generateSection(page).locator("select").first().selectOption("monthly");
  await page.locator(".invoice-settings-save-btn").click();
  await waitFor(() => fake.rows("coaches")[0].invoice_generation_frequency === "monthly", "saved");
  assert.equal(await popup(page).count(), 0, "no error popup");
});

// ── Tutorials ───────────────────────────────────────────────────────────────

test("Tutorials: every video is listed, and opening one plays it until closed", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/tutorials");
  const { page } = app;
  await page.getByRole("heading", { name: "See how Billio works." }).waitFor();
  assert.equal(await page.locator(".tut-card").count(), 15);
  assert.equal(await page.locator(".blog-header-actions").count(), 0, "no Login / Get Started for a signed-in coach");

  await page.getByRole("button", { name: "Play Adding a lesson" }).click();
  const dialog = page.getByRole("dialog", { name: "Adding a lesson" });
  await dialog.waitFor();
  assert.match(String(await dialog.locator("video").getAttribute("src")), /^\/media\/tutorials\/01-add-a-lesson\.mp4\?v=\d+$/);
  assert.match(page.url(), /#01-add-a-lesson$/, "the open video can be shared by link");

  await dialog.getByRole("button", { name: /^Next: Repeating lessons/ }).click();
  await page.getByRole("dialog", { name: "Repeating lessons" }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  assert.doesNotMatch(page.url(), /#/);
});

test("Tutorials: a shared link opens that video, and visitors see sign-up", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/tutorials#09-automatic-invoices", { storage: { "sb-supabase-auth-token": null } });
  const { page } = app;
  await page.getByRole("dialog", { name: "Automatic invoices" }).waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".blog-header-actions").getByRole("link", { name: "Get Started" }).waitFor();
});

test("Tutorials sits right under Settings in More", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/more");
  const { page } = app;
  await page.locator(".more-list-item", { hasText: "Settings" }).waitFor();
  const items = await page.locator(".more-list-item span:first-of-type").allInnerTexts();
  assert.equal(items[items.indexOf("Settings") + 1], "Tutorials");
  await page.locator(".more-list-item", { hasText: "Tutorials" }).click();
  await page.getByRole("heading", { name: "See how Billio works." }).waitFor();
});

test("The landing page links to the tutorials", async () => {
  const fake = seedWorld();
  app = await openApp(fake, "/", { storage: { "sb-supabase-auth-token": null } });
  const { page } = app;
  await page.locator(".landing-footer").getByRole("link", { name: "Tutorials" }).waitFor({ state: "attached" });
  await page.getByRole("link", { name: /Watch the video tutorials/ }).click();
  await page.getByRole("heading", { name: "See how Billio works." }).waitFor();
});

// ── Virtual lessons ─────────────────────────────────────────────────────────

const virtualOverview = (plan = "pro", extra: Record<string, unknown> = {}) => ({
  plan,
  personalRoom: { id: "room-p", kind: "personal", code: "K7Q4MZ", title: "My room", student_ids: [], status: "open", created_at: "2026-10-01T00:00:00Z" },
  lessonRooms: [
    { id: "room-1", kind: "lesson", code: "ABC234", title: "Jump practice", student_ids: ["student-1"], status: "open", created_at: "2026-10-02T00:00:00Z" },
  ],
  hours: plan === "pro"
    ? { includedSeconds: 108000, usedSeconds: 9000, extraSeconds: 0, remainingSeconds: 99000 }
    : { includedSeconds: 0, usedSeconds: 0, extraSeconds: 0, remainingSeconds: 0 },
  ...extra,
});

test("Virtual Lessons: in More under Group Lessons, showing the coach's rooms and hours", async () => {
  const fake = seedWorld();
  fake.functionResponses["virtual-room"] = () => virtualOverview();
  app = await openApp(fake, "/more");
  const { page } = app;
  const card = page.locator(".more-card", { hasText: "Virtual Lessons" });
  await card.waitFor();
  const titles = await page.locator(".more-card h3").allInnerTexts();
  assert.equal(titles[titles.findIndex((t) => t.startsWith("Group")) + 1], "Virtual Lessons");
  // Pinnable to the Dashboard, like the other tools.
  assert.equal(await card.locator(".more-pin-btn").count(), 1);
  await card.click();

  await page.getByText("2.5", { exact: true }).waitFor();
  assert.match(await page.locator(".vl-hours-head").innerText(), /2\.5 of 30 hours used/);
  assert.match(await page.locator(".ref-link").first().innerText(), /\/join\/K7Q4MZ$/);
  await page.getByText("K7Q-4MZ").waitFor();
  await page.getByText("Jump practice").waitFor();
  await page.getByText("Ava Parker").waitFor();
});

test("Virtual Lessons: a new lesson room is made with the picked students", async () => {
  const fake = seedWorld();
  fake.functionResponses["virtual-room"] = (body: any) =>
    body.action === "create" ? { room: { id: "room-2" } } : virtualOverview();
  app = await openApp(fake, "/virtual-lessons");
  const { page } = app;
  await page.getByRole("button", { name: "New" }).click();
  await page.locator("#vl-room-title").fill("Spins with Liam");
  await page.getByRole("button", { name: "Liam Chen" }).click();
  await page.getByRole("button", { name: "Create room" }).click();
  await waitFor(
    () => fake.requests("POST", "fn:virtual-room").some(
      (r: any) => r.body?.action === "create" && r.body?.title === "Spins with Liam" && r.body?.studentIds?.join() === "student-2",
    ),
    "room created with Liam",
  );
  await page.locator(".vl-sheet").waitFor({ state: "detached" });
});

test("Virtual Lessons: a Free coach is pointed to Pro", async () => {
  const fake = seedWorld();
  fake.functionResponses["virtual-room"] = () => virtualOverview("free");
  app = await openApp(fake, "/virtual-lessons");
  const { page } = app;
  await page.getByRole("button", { name: "Upgrade to Pro" }).click();
  await waitFor(() => page.url().endsWith("/upgrade"), "opened Upgrade");
});

test("Joining: a code typed at /join opens that lesson, and a wrong code says so", async () => {
  const fake = seedWorld();
  fake.functionResponses["virtual-join"] = (body: any) =>
    body.code === "ABC234"
      ? { title: null, coachName: "Coach Anna", live: true }
      : { error: "No virtual lesson with that code.", code: "not_found" };
  app = await openApp(fake, "/join");
  const { page } = app;
  await page.getByLabel("Lesson code").fill("abc-234");
  await page.getByRole("button", { name: "Join" }).click();
  await page.getByText("Coach Anna's virtual lesson").waitFor();
  assert.ok(page.url().endsWith("/join/ABC234"));
  await page.goto(page.url().replace(/join\/.*/, "join/ZZZ999"));
  await page.getByText("That code didn't work").waitFor();
});

test("Joining: a student asks to join with their name and waits for the coach", async () => {
  const fake = seedWorld();
  fake.functionResponses["virtual-join"] = (body: any) => {
    if (body.action === "lookup") return { title: "Jump practice", coachName: "Coach Anna", live: true };
    if (body.action === "request") return { participantId: "p-1", guestKey: "key-1", status: "waiting" };
    if (body.action === "poll") return { status: "waiting" };
    return {};
  };
  app = await openApp(fake, "/join/ABC234");
  const { page } = app;
  await page.getByText("Jump practice").waitFor();
  await page.locator(".lk-prejoin input").first().fill("Ava Parker");
  await page.getByRole("button", { name: "Ask to join" }).click();
  await page.getByText("Waiting to be let in").waitFor();
  const request = fake.requests("POST", "fn:virtual-join").find((r: any) => r.body?.action === "request");
  assert.equal(request?.body?.name, "Ava Parker");
  assert.equal(request?.body?.code, "ABC234");
  await waitFor(
    () => fake.requests("POST", "fn:virtual-join").some((r: any) => r.body?.action === "poll" && r.body?.guestKey === "key-1"),
    "checking whether the coach let them in",
  );
});

test("Coach call: a student waiting in the lobby can be let in", async () => {
  const fake = seedWorld();
  fake.functionResponses["virtual-room"] = (body: any) =>
    body.action === "start"
      ? {
          url: "wss://livekit.e2e.invalid", token: "e2e", callId: "call-1", limit: "time", secondsLeft: 3600,
          room: { id: "room-p", kind: "personal", code: "K7Q4MZ", title: "My room", student_ids: [], status: "live", created_at: "2026-10-01T00:00:00Z" },
          hours: { includedSeconds: 108000, usedSeconds: 0, extraSeconds: 0, remainingSeconds: 108000 },
        }
      : { ok: true };
  fake.db.virtual_participants = [
    { id: "vp-1", call_id: "call-1", identity: "guest-1", display_name: "Ava Parker", is_coach: false, status: "waiting", requested_at: "2026-10-14T10:00:00Z" },
  ];
  app = await openApp(fake, "/more");
  const { page } = app;
  // No LiveKit in tests: hold its connection open so the call screen stays up.
  await page.context().routeWebSocket(/livekit\.e2e\.invalid/, () => {});
  await page.context().route(/livekit\.e2e\.invalid/, () => new Promise(() => {}));
  await page.goto(page.url().replace(/\/more$/, "/virtual-lessons/call/room-p"));
  await page.getByText("wants to join").waitFor();
  await page.getByRole("button", { name: "Admit" }).click();
  await waitFor(
    () => fake.requests("POST", "fn:virtual-room").some((r: any) => r.body?.action === "admit" && r.body?.participantId === "vp-1"),
    "Ava let in",
  );
});

test("Coach call: the expand button enlarges a video and goes back to the grid", async () => {
  const fake = seedWorld();
  fake.functionResponses["virtual-room"] = (body: any) =>
    body.action === "start"
      ? {
          url: "wss://livekit.e2e.invalid", token: "e2e", callId: "call-1", limit: "time", secondsLeft: 3600,
          room: { id: "room-p", kind: "personal", code: "K7Q4MZ", title: "My room", student_ids: [], status: "live", created_at: "2026-10-01T00:00:00Z" },
          hours: { includedSeconds: 108000, usedSeconds: 0, extraSeconds: 0, remainingSeconds: 108000 },
        }
      : { ok: true };
  app = await openApp(fake, "/more");
  const { page } = app;
  await page.context().routeWebSocket(/livekit\.e2e\.invalid/, () => {});
  await page.context().route(/livekit\.e2e\.invalid/, () => new Promise(() => {}));
  await page.goto(page.url().replace(/\/more$/, "/virtual-lessons/call/room-p"));
  const tile = page.locator(".lk-participant-tile").first();
  await tile.waitFor();
  await tile.hover();
  await page.locator(".lk-focus-toggle-button").first().click();
  await page.locator(".lk-focus-layout").waitFor();
  await page.locator(".lk-focus-layout .lk-participant-tile").first().hover();
  await page.locator(".lk-focus-layout .lk-focus-toggle-button").first().click();
  await page.locator(".lk-grid-layout").waitFor();
});

test("Coach call: reactions float up and a raised hand shows until lowered", async () => {
  const fake = seedWorld();
  fake.functionResponses["virtual-room"] = (body: any) =>
    body.action === "start"
      ? {
          url: "wss://livekit.e2e.invalid", token: "e2e", callId: "call-1", limit: "time", secondsLeft: 3600,
          room: { id: "room-p", kind: "personal", code: "K7Q4MZ", title: "My room", student_ids: [], status: "live", created_at: "2026-10-01T00:00:00Z" },
          hours: { includedSeconds: 108000, usedSeconds: 0, extraSeconds: 0, remainingSeconds: 108000 },
        }
      : { ok: true };
  app = await openApp(fake, "/more");
  const { page } = app;
  await page.context().routeWebSocket(/livekit\.e2e\.invalid/, () => {});
  await page.context().route(/livekit\.e2e\.invalid/, () => new Promise(() => {}));
  await page.goto(page.url().replace(/\/more$/, "/virtual-lessons/call/room-p"));

  await page.getByRole("button", { name: "Reactions" }).click();
  await page.getByRole("menuitem", { name: "React 👏" }).click();
  await page.locator(".vc-reaction", { hasText: "👏" }).waitFor();
  assert.match(await page.locator(".vc-reaction").first().innerText(), /You/);

  await page.getByRole("menuitem", { name: "Raise hand" }).click();
  await page.locator(".vc-hands", { hasText: "You" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Reactions" }).getAttribute("aria-expanded"), "false", "menu closes");
  await page.getByRole("button", { name: "Lower your hand" }).click();
  await page.locator(".vc-hands").waitFor({ state: "detached" });
  await page.locator(".vc-reaction").waitFor({ state: "detached", timeout: 6000 });
  assert.equal(await popup(page).count(), 0, "no error popup without a connection");
});

test("Coach call: a call timer shows, and Flip camera stays hidden on a computer", async () => {
  const fake = seedWorld();
  fake.functionResponses["virtual-room"] = (body: any) =>
    body.action === "start"
      ? {
          url: "wss://livekit.e2e.invalid", token: "e2e", callId: "call-1", limit: "time", secondsLeft: 3600,
          room: { id: "room-p", kind: "personal", code: "K7Q4MZ", title: "My room", student_ids: [], status: "live", created_at: "2026-10-01T00:00:00Z" },
          hours: { includedSeconds: 108000, usedSeconds: 0, extraSeconds: 0, remainingSeconds: 108000 },
        }
      : { ok: true };
  app = await openApp(fake, "/more");
  const { page } = app;
  await page.context().routeWebSocket(/livekit\.e2e\.invalid/, () => {});
  await page.context().route(/livekit\.e2e\.invalid/, () => new Promise(() => {}));
  await page.goto(page.url().replace(/\/more$/, "/virtual-lessons/call/room-p"));
  const timer = page.getByLabel("Call length");
  await timer.waitFor();
  assert.match(await timer.innerText(), /^\d+:\d{2}$/);
  assert.equal(await page.getByRole("button", { name: "Flip camera" }).count(), 0);
});

test("After a virtual lesson: the coach adds it to their history, pre-filled from the call", async () => {
  const fake = seedWorld();
  fake.functionResponses["virtual-room"] = (body: any) => (body.action === "overview" ? virtualOverview() : { ok: true });
  fake.db.virtual_rooms = [
    { id: "room-1", coach_id: "coach-1", kind: "lesson", title: "Jump practice", code: "ABC234", student_ids: ["student-1"], status: "open" },
  ];
  fake.db.virtual_calls = [
    { id: "call-9", coach_id: "coach-1", room_id: "room-1", started_at: "2026-10-14T15:00:00Z", ended_at: "2026-10-14T16:00:00Z",
      billable_seconds: 3540, lesson_prompt_done: false },
  ];
  fake.db.virtual_participants = [
    { id: "vp-1", call_id: "call-9", coach_id: "coach-1", identity: "guest-1", display_name: "Liam", is_coach: false, status: "left", joined_at: "2026-10-14T15:01:00Z" },
  ];
  app = await openApp(fake, "/virtual-lessons");
  const { page } = app;
  await page.getByText("Not in your history yet").waitFor();
  await page.locator(".vl-pending-row").getByRole("button", { name: "Add" }).click();
  await page.getByRole("heading", { name: "Add this lesson to your history?" }).waitFor();
  // The room's student (Ava) and the matched name (Liam) are both picked.
  assert.equal(await page.locator(".vl-sheet .vl-student.on").count(), 2);
  assert.equal(await page.locator("#vl-prompt-minutes").inputValue(), "60");
  assert.equal(await page.locator("#vl-prompt-time").inputValue(), "09:00");
  await page.getByRole("button", { name: "Add 2 lessons" }).click();
  await waitFor(
    () => fake.requests("POST", "fn:virtual-room").some((r: any) => r.body?.action === "lesson_prompt_done" && r.body?.callId === "call-9"),
    "prompt answered",
  );
  const added = fake.rows("lessons").filter((l: any) => l.lesson_type === "Virtual lesson");
  assert.deepEqual(added.map((l: any) => l.student_id).sort(), ["student-1", "student-2"]);
  assert.equal(added[0].lesson_date, "2026-10-14");
  assert.equal(added[0].duration_minutes, 60);
  assert.equal(added[0].rate, 60);
});

test("After a virtual lesson with two students, the coach can split the rate between them", async () => {
  const fake = seedWorld();
  fake.functionResponses["virtual-room"] = (body: any) => (body.action === "overview" ? virtualOverview() : { ok: true });
  fake.db.virtual_rooms = [
    { id: "room-1", coach_id: "coach-1", kind: "lesson", title: "Siblings", code: "ABC234", student_ids: ["student-2", "student-3"], status: "open" },
  ];
  fake.db.virtual_calls = [
    { id: "call-9", coach_id: "coach-1", room_id: "room-1", started_at: "2026-10-14T15:00:00Z", ended_at: "2026-10-14T16:00:00Z",
      billable_seconds: 3540, lesson_prompt_done: false },
  ];
  fake.db.virtual_participants = [];
  app = await openApp(fake, "/virtual-lessons");
  const { page } = app;
  await page.getByText("Not in your history yet").waitFor();
  await page.locator(".vl-pending-row").getByRole("button", { name: "Add" }).click();
  await page.getByRole("heading", { name: "Add this lesson to your history?" }).waitFor();
  assert.equal(await page.locator(".vl-sheet .vl-student.on").count(), 2);
  // Charge each student is the default, as before.
  await page.getByText("Each student gets their own lesson at $60.00.").waitFor();
  await page.getByRole("button", { name: "Split the rate" }).click();
  await page.getByText("$60.00 split between 2 students: $30.00 each.").waitFor();
  await page.getByRole("button", { name: "Add 2 lessons" }).click();
  await waitFor(() => fake.rows("lessons").filter((l: any) => l.lesson_type === "Virtual lesson").length === 2, "two lessons saved");
  const added = fake.rows("lessons").filter((l: any) => l.lesson_type === "Virtual lesson");
  assert.deepEqual(added.map((l: any) => l.student_id).sort(), ["student-2", "student-3"]);
  assert.deepEqual(added.map((l: any) => l.rate), [30, 30]);
  assert.deepEqual(added.map((l: any) => l.hourly_rate), [null, null], "split lessons keep only their share, like the Lessons page");
});

test("Buying hours: a Pro coach picks a pack, pays on Stripe and comes back to a thank-you", async () => {
  const fake = seedWorld();
  let returnUrl = "";
  fake.functionResponses["virtual-room"] = () => virtualOverview();
  fake.functionResponses["buy-virtual-hours"] = (body: any) => ({ url: returnUrl.replace("ORIGIN", body.origin) });
  app = await openApp(fake, "/virtual-lessons");
  const { page } = app;
  returnUrl = "ORIGIN/virtual-lessons?hours=bought";
  await page.getByRole("button", { name: "Buy more hours" }).click();
  await page.getByRole("button", { name: /10 hours\s*\$2\.99/ }).waitFor();
  await page.getByRole("button", { name: /30 hours\s*\$7\.99/ }).click();
  await page.getByText("Thanks for your purchase!").waitFor();
  const buy = fake.requests("POST", "fn:buy-virtual-hours")[0];
  assert.equal(buy?.body?.pack, "30");
  assert.ok(!page.url().includes("hours="), "the thank-you isn't repeated on refresh");
});

test("Buying hours: a Free coach sees Free prices and Pro's included hours", async () => {
  const fake = seedWorld();
  fake.functionResponses["virtual-room"] = () => virtualOverview("free");
  app = await openApp(fake, "/virtual-lessons");
  const { page } = app;
  await page.getByRole("button", { name: "Buy hours" }).click();
  await page.getByRole("button", { name: /10 hours\s*\$5\.99/ }).waitFor();
  await page.getByRole("button", { name: /30 hours\s*\$15\.99/ }).waitFor();
  await page.locator(".vl-pro-nudge").getByText("30 hours every month").waitFor();
});

test("A tab left open across a deploy reloads instead of showing an error", async () => {
  const fake = seedWorld();
  fake.functionResponses["virtual-room"] = () => virtualOverview();
  app = await openApp(fake, "/more");
  const { page } = app;
  await page.locator(".more-card", { hasText: "Virtual Lessons" }).waitFor();
  // The page's code file is gone (replaced by a newer deploy), once.
  let failed = 0;
  await page.route(/VirtualLessons\.tsx/, (route) => {
    if (failed++ === 0) return route.fulfill({ status: 404, body: "" });
    return route.fallback();
  });
  await page.locator(".more-card", { hasText: "Virtual Lessons" }).click();
  await page.getByText("This month").waitFor();
  assert.equal(failed, 2, "failed once, then loaded after the reload");
  assert.equal(await page.getByText("Something went wrong").count(), 0);
});

test("Signing out and in as another coach never shows the previous coach's data", async () => {
  const fake = seedWorld();
  // The first coach on this computer is Logan, whose students include Ava Parker.
  fake.db.profiles[0].full_name = "Logan Previous";
  app = await openApp(fake, "/students");
  const { page } = app;
  await page.getByText("Ava Parker").first().waitFor({ state: "attached" });

  // Logan signs out from the sidebar (no page reload)…
  await page.getByRole("button", { name: /Log out/ }).click();
  await page.locator("#email").waitFor();

  // …and a second coach, with no students yet, signs in on the same tab.
  fake.user = { ...fake.user, id: "user-2", email: "second@example.com" };
  fake.db.profiles.push({ ...fake.db.profiles[0], id: "profile-2", user_id: "user-2", full_name: "Second Coach", email: "second@example.com" });
  fake.db.coaches.push({ ...fake.db.coaches[0], id: "coach-2", profile_id: "profile-2", visible_name: "Second Coach" });
  await page.locator("#email").fill("second@example.com");
  await page.locator("#password").fill("password123");
  await page.getByRole("button", { name: "Login" }).click();
  await page.getByText("Second Coach").first().waitFor({ state: "attached" });

  // Into Students inside the app (no reload): the list is the second coach's.
  await page.locator(".desktop-nav-link", { hasText: "Students" }).click();
  await page.locator(".students-body").first().waitFor({ state: "attached" });
  // Give a cached list time to show, if one were (that was the bug).
  await page.waitForTimeout(1500);
  await waitFor(() => fake.requests("GET", "coach_students").some((r: any) => String(r.params.get("coach_id")) === "eq.coach-2"), "loaded the second coach's students");
  assert.equal(
    fake.requests("GET", "coach_students").filter((r: any) => String(r.params.get("coach_id")) === "eq.coach-1").length,
    1,
    "the previous coach's students were only loaded while they were signed in",
  );
  assert.equal(await page.getByText("Ava Parker").count(), 0, "none of the previous coach's students are shown");
});

test("Deleting an archived student goes through the one-step database delete", async () => {
  const fake = seedWorld();
  fake.db.students.find((st: any) => st.id === "student-5")!.active = false;
  app = await openApp(fake, "/students");
  const { page } = app;
  await page.locator(".archived-student-row", { hasText: "Zoe Diaz" }).first().click();
  await page.locator(".students-permanent-delete-btn").first().click();
  await page.getByRole("heading", { name: "Permanently Delete?" }).waitFor();
  await page.locator(".billio-danger-btn").click();
  await waitFor(
    () => fake.requests("RPC", "billio_delete_student").some((r: any) => r.body?.p_student_id === "student-5"),
    "deleted through billio_delete_student",
  );
  // Not the old two steps (they stop working once coaches only see their own students).
  assert.equal(fake.requests("DELETE", "students").length, 0);
});

test("Virtual Lessons and Accept Payments can be pinned to the Dashboard", async () => {
  const fake = seedWorld();
  fake.functionResponses["connect-account"] = () => connectStatus("not_started");
  fake.functionResponses["virtual-room"] = () => virtualOverview();
  app = await openApp(fake, "/more");
  const { page } = app;
  for (const title of ["Virtual Lessons", "Accept Payments"]) {
    await page.locator(".more-card", { hasText: title }).locator(".more-pin-btn").click();
  }
  await waitFor(
    () => {
      const pinned = fake.rows("coaches")[0].dashboard_widgets?.pinned ?? [];
      return pinned.includes("virtual-lessons") && pinned.includes("payments");
    },
    "both pinned",
  );
  await page.locator(".desktop-nav-link", { hasText: "Dashboard" }).click();
  const quick = page.locator(".quick-tools-row").first();
  await quick.locator(".quick-tool-card", { hasText: "Virtual Lessons" }).waitFor({ state: "attached" });
  await quick.locator(".quick-tool-card", { hasText: "Accept Payments" }).waitFor({ state: "attached" });
  assert.equal(await quick.locator('.quick-tool-card[href="/virtual-lessons"]').count(), 1);
  assert.equal(await quick.locator('.quick-tool-card[href="/payments"]').count(), 1);
});

test("A pinned Accept Payments leaves the Dashboard when the coach no longer has payments", async () => {
  const fake = seedWorld();
  fake.db.coaches[0].dashboard_widgets = { pinned: ["payments", "timer"], quickToolsPosition: 3 };
  fake.functionResponses["connect-account"] = () => ({ available: false });
  app = await openApp(fake, "/dashboard");
  const { page } = app;
  const quick = page.locator(".quick-tools-row").first();
  await quick.locator(".quick-tool-card", { hasText: "Timer" }).waitFor({ state: "attached" });
  await waitFor(() => fake.requests("POST", "fn:connect-account").length > 0, "payments status checked");
  await page.waitForTimeout(500);
  assert.equal(await quick.locator('.quick-tool-card[href="/payments"]').count(), 0);
});

