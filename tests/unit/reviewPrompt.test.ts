import { test } from "node:test";
import assert from "node:assert/strict";
import { DAYS_BETWEEN_ASKS, shouldAsk, WINS_BEFORE_ASKING } from "../../src/lib/reviewPrompt.ts";

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 25);

test("review prompt: asks on the third good moment, then waits 4 months", () => {
  assert.equal(WINS_BEFORE_ASKING, 3);
  assert.equal(shouldAsk(1, null, now), false);
  assert.equal(shouldAsk(2, null, now), false);
  assert.equal(shouldAsk(3, null, now), true);
  assert.equal(shouldAsk(3, now - 10 * DAY, now), false);
  assert.equal(shouldAsk(5, now - (DAYS_BETWEEN_ASKS - 1) * DAY, now), false);
  assert.equal(shouldAsk(3, now - DAYS_BETWEEN_ASKS * DAY, now), true);
});
