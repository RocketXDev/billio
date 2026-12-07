// US phone numbers as they're typed or pasted into the app: "(719) 555-1234".
//
// A pasted number often starts with the country code ("+1 (719) 555-0100"
// from Contacts or Messages, "17195550100"). US area codes never start with 0
// or 1, so a leading 1 is always the country code and is dropped; keeping it
// pushed the real last digit out of the 10.
export function formatUSPhoneInput(value: string) {
  let digits = value.replace(/\D/g, "");
  if (digits.startsWith("1")) digits = digits.slice(1);
  digits = digits.slice(0, 10);

  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}
