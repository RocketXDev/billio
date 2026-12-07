import { test } from "node:test";
import assert from "node:assert/strict";
import { formatUSPhoneInput } from "../../src/lib/phone.ts";

test("pasted numbers with the +1 country code keep all 10 digits", () => {
  assert.equal(formatUSPhoneInput("+1 (719) 555-0100"), "(719) 555-0100");
  assert.equal(formatUSPhoneInput("17195550100"), "(719) 555-0100");
  assert.equal(formatUSPhoneInput("+1 719-555-0100"), "(719) 555-0100");
  assert.equal(formatUSPhoneInput("1 (719) 555-0100"), "(719) 555-0100");
});

test("numbers without a country code, and typing digit by digit", () => {
  assert.equal(formatUSPhoneInput("719-555-0100"), "(719) 555-0100");
  assert.equal(formatUSPhoneInput("(719) 555-01009"), "(719) 555-0100", "extra digits ignored");
  assert.equal(formatUSPhoneInput("71"), "71");
  assert.equal(formatUSPhoneInput("7195"), "(719) 5");
  assert.equal(formatUSPhoneInput("1"), "", "a lone 1 is the country code");
  assert.equal(formatUSPhoneInput(""), "");
});
