// Buying Pro through Apple when the connection drops (App Review, Dec 14 2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isConnectionError, PurchaseConnectionError, purchaseWithRecovery, type ProCheck,
} from "../../src/lib/purchaseRecovery.ts";

// Exactly what the App Review iPad showed.
const LOST = { code: "10", message: "A network error has occurred. The network connection was lost." };
const CANCELLED = { code: "1", message: "Purchase was cancelled.", userCancelled: true };

/** Each purchase() / checkPro() call takes the next result from its list. */
function run(purchases: unknown[], checks: ProCheck[]) {
  const calls = { purchase: 0, check: 0 };
  const outcome = purchaseWithRecovery({
    purchase: async () => {
      const result = purchases[calls.purchase++];
      if (result) throw result;
    },
    checkPro: async () => checks[calls.check++] ?? "unreachable",
    wait: async () => undefined,
  });
  return { outcome, calls };
}

test("a normal purchase goes straight through", async () => {
  const { outcome, calls } = run([null], []);
  assert.equal(await outcome, "purchased");
  assert.deepEqual(calls, { purchase: 1, check: 0 });
});

test("connection lost before Apple sold anything: tries once more", async () => {
  const { outcome, calls } = run([LOST, null], ["none"]);
  assert.equal(await outcome, "purchased");
  assert.equal(calls.purchase, 2);
});

test("connection lost after Apple confirmed: finds the subscription, never asks to buy again", async () => {
  const { outcome, calls } = run([LOST], ["unreachable", "active"]);
  assert.equal(await outcome, "purchased");
  assert.equal(calls.purchase, 1);
});

test("no connection at all: one clear error, without a second purchase sheet", async () => {
  const { outcome, calls } = run([LOST], ["unreachable", "unreachable", "unreachable"]);
  await assert.rejects(outcome, PurchaseConnectionError);
  assert.deepEqual(calls, { purchase: 1, check: 3 });
});

test("it keeps failing: gives up after the second try", async () => {
  const { outcome, calls } = run([LOST, LOST, null], ["none", "none"]);
  await assert.rejects(outcome, PurchaseConnectionError);
  assert.equal(calls.purchase, 2);
});

test("cancelling isn't an error and isn't retried, unless Pro is already active", async () => {
  const cancelled = run([CANCELLED], ["none"]);
  assert.equal(await cancelled.outcome, "cancelled");
  assert.equal(cancelled.calls.purchase, 1);
  assert.equal(await run([CANCELLED], ["active"]).outcome, "purchased");
  // Cancelled on the second sheet, after a dropped first try.
  assert.equal(await run([LOST, CANCELLED], ["none", "none"]).outcome, "cancelled");
});

test("the App Store's check failing before the sheet (sandbox, Dec 14): tries once more by itself", async () => {
  const missing = { code: "8", message: "The receipt is not valid. The purchased product was missing in the receipt. This is typically due to a bug in StoreKit." };
  const { outcome, calls } = run([missing, null], ["none"]);
  assert.equal(await outcome, "purchased");
  assert.equal(calls.purchase, 2);
  // Twice in a row: a clear "try again", no third sheet.
  const twice = run([missing, missing, null], ["none", "none"]);
  await assert.rejects(twice.outcome, PurchaseConnectionError);
  assert.equal(twice.calls.purchase, 2);
});

test("other errors are passed on, not retried", async () => {
  const notAllowed = { code: "3", message: "The device or user is not allowed to make the purchase." };
  const { outcome, calls } = run([notAllowed], []);
  await assert.rejects(outcome, (error) => error === notAllowed);
  assert.equal(calls.purchase, 1);
  assert.equal(isConnectionError(notAllowed), false);
  assert.equal(isConnectionError({ code: 35, message: "offline" }), true);
});
