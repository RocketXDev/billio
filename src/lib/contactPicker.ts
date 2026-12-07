// "From contacts" on the student forms: pick one person from the phone's
// address book to fill in a name, phone and email.
//
// - iPhone app: Apple's contact picker (ContactPickerPlugin in
//   ios/App/App/BillioViewController.swift). The person chooses one contact
//   and only that one reaches Billio, so iOS asks for no permission. App
//   builds from before the plugin don't have it: the button stays hidden.
// - Android Chrome (website): the browser's Contact Picker.
// - Everywhere else (iPhone Safari, computers): not available, no button.
import { Capacitor, registerPlugin } from "@capacitor/core";
import { isNativeApp } from "./native";

export type ContactValue = { label: string; value: string };
export type PickedContact = { name: string; phones: ContactValue[]; emails: ContactValue[] };

type NativePick =
  | { cancelled: true }
  | { cancelled: false; name: string; phones: { label: string; number: string }[]; emails: { label: string; address: string }[] };

// Never returned from an async function: Capacitor plugins answer `.then`
// (see the iPhone app notes in CLAUDE.md).
const ContactPicker = registerPlugin<{ pick: () => Promise<NativePick> }>("ContactPicker");

type BrowserContacts = {
  select: (props: string[], options?: { multiple?: boolean }) => Promise<{ name?: string[]; email?: string[]; tel?: string[] }[]>;
};

function browserContacts(): BrowserContacts | null {
  if (typeof navigator === "undefined") return null;
  const contacts = (navigator as Navigator & { contacts?: BrowserContacts }).contacts;
  return contacts && typeof contacts.select === "function" && "ContactsManager" in window ? contacts : null;
}

export function contactPickerAvailable() {
  if (isNativeApp) return Capacitor.isPluginAvailable("ContactPicker");
  return browserContacts() !== null;
}

/** The chosen contact, or null if the person backed out. */
export async function pickContact(): Promise<PickedContact | null> {
  if (isNativeApp) {
    const result = await ContactPicker.pick();
    if (result.cancelled || !("name" in result)) return null;
    return {
      name: result.name.trim(),
      phones: result.phones.map((p) => ({ label: p.label, value: p.number })).filter((p) => p.value.trim()),
      emails: result.emails.map((e) => ({ label: e.label, value: e.address })).filter((e) => e.value.trim()),
    };
  }
  const contacts = browserContacts();
  if (!contacts) return null;
  const [picked] = await contacts.select(["name", "tel", "email"], { multiple: false });
  if (!picked) return null;
  return {
    name: (picked.name?.[0] ?? "").trim(),
    phones: (picked.tel ?? []).filter((t) => t.trim()).map((value) => ({ label: "", value })),
    emails: (picked.email ?? []).filter((e) => e.trim()).map((value) => ({ label: "", value })),
  };
}

/** "+1 (719) 555-1234", "17195551234" → "7195551234" digits for the form's formatter; other numbers as written. */
export function contactPhoneForForm(raw: string) {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) return digits.slice(1);
  if (digits.length === 10) return digits;
  return raw.trim();
}

/** The number to suggest first: a mobile one if labelled, else the first. */
export function preferredPhone(phones: ContactValue[]) {
  return phones.find((p) => /mobile|iphone|cell/i.test(p.label)) ?? phones[0] ?? null;
}
