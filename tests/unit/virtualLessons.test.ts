import { test } from "node:test";
import assert from "node:assert/strict";
import {
  callMinutes,
  formatHours,
  formatRoomCode,
  matchStudents,
  normalizeRoomCode,
  type PendingCall,
} from "../../src/lib/virtualLessons.ts";

const students = [
  { id: "s-ava", name: "Ava Parker" },
  { id: "s-liam", name: "Liam Chen" },
  { id: "s-mia", name: "Mia Chen" },
  { id: "s-mia2", name: "Mia Lopez" },
];

const call = (extra: Partial<PendingCall>): PendingCall => ({
  id: "call-1",
  started_at: "2026-10-14T16:00:00Z",
  billable_seconds: 3540,
  roomKind: "lesson",
  roomTitle: null,
  roomCode: "ABC234",
  roomStudentIds: [],
  guestNames: [],
  ...extra,
});

test("the room's students are pre-selected", () => {
  assert.deepEqual(matchStudents(call({ roomStudentIds: ["s-liam"] }), students), ["s-liam"]);
});

test("a joined name matching a student's full name picks them, ignoring case and spaces", () => {
  assert.deepEqual(matchStudents(call({ guestNames: ["  ava parker "] }), students), ["s-ava"]);
});

test("a first name only one student has picks them; a shared first name doesn't guess", () => {
  assert.deepEqual(matchStudents(call({ guestNames: ["Liam"] }), students), ["s-liam"]);
  assert.deepEqual(matchStudents(call({ guestNames: ["Mia"] }), students), []);
  assert.deepEqual(matchStudents(call({ guestNames: ["Mia Lopez"] }), students), ["s-mia2"]);
});

test("names that match nobody, and students no longer on the list, are left out", () => {
  assert.deepEqual(matchStudents(call({ guestNames: ["Grandma"], roomStudentIds: ["s-gone"] }), students), []);
});

test("each student is picked once", () => {
  assert.deepEqual(matchStudents(call({ roomStudentIds: ["s-ava"], guestNames: ["Ava", "Ava Parker"] }), students), ["s-ava"]);
});

test("call time is rounded to 5 minutes, at least 5 and at most 3 hours", () => {
  assert.equal(callMinutes(3540), 60);
  assert.equal(callMinutes(76), 5);
  assert.equal(callMinutes(1260), 20);
  assert.equal(callMinutes(5 * 60 * 60), 180);
});

test("codes are shown as ABC-123 and accepted however they're typed", () => {
  assert.equal(formatRoomCode("K7Q4MZ"), "K7Q-4MZ");
  assert.equal(normalizeRoomCode("k7q-4mz"), "K7Q4MZ");
  assert.equal(normalizeRoomCode(" K7Q 4MZ "), "K7Q4MZ");
});

test("hours are shown with at most one decimal", () => {
  assert.equal(formatHours(108000), "30");
  assert.equal(formatHours(9000), "2.5");
  assert.equal(formatHours(-5), "0");
});
