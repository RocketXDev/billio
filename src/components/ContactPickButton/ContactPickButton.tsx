// "From contacts" button for the student forms (see lib/contactPicker). Shows
// nothing where the phone's contacts can't be reached. A contact with several
// numbers or emails gets a quick "which one?" step.
import { useState } from "react";
import { FaAddressBook } from "react-icons/fa";
import { showError } from "../../lib/notify";
import {
  contactPhoneForForm, contactPickerAvailable, pickContact, preferredPhone, type PickedContact,
} from "../../lib/contactPicker";

// `phone` is digits ("7195551234") for a US number, else as written: the form
// formats it the same way as typing.
export type ContactFill = { name: string; phone: string; email: string };

type Props = {
  label?: string;
  onPick: (fill: ContactFill) => void;
};

export default function ContactPickButton({ label = "From contacts", onPick }: Props) {
  const [available] = useState(contactPickerAvailable);
  const [choosing, setChoosing] = useState<PickedContact | null>(null);
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  if (!available) return null;

  function finish(contact: PickedContact, chosenPhone: string, chosenEmail: string) {
    onPick({
      name: contact.name,
      phone: chosenPhone ? contactPhoneForForm(chosenPhone) : "",
      email: chosenEmail.trim(),
    });
    setChoosing(null);
  }

  async function choose() {
    let contact: PickedContact | null;
    try {
      contact = await pickContact();
    } catch (error) {
      showError("open your contacts", error);
      return;
    }
    if (!contact) return;
    const firstPhone = preferredPhone(contact.phones)?.value ?? "";
    const firstEmail = contact.emails[0]?.value ?? "";
    if (contact.phones.length > 1 || contact.emails.length > 1) {
      setPhone(firstPhone);
      setEmail(firstEmail);
      setChoosing(contact);
      return;
    }
    finish(contact, firstPhone, firstEmail);
  }

  return (
    <>
      <button type="button" className="cp-btn" onClick={choose}>
        <FaAddressBook /> {label}
      </button>

      {choosing && (
        <div className="cp-overlay" onClick={() => setChoosing(null)}>
          <div className="cp-card" role="dialog" aria-label="Choose details" onClick={(e) => e.stopPropagation()}>
            <h3>{choosing.name || "Contact"}</h3>
            {choosing.phones.length > 1 && (
              <fieldset className="cp-group">
                <legend>Phone</legend>
                {choosing.phones.map((p) => (
                  <label key={p.value} className="cp-option">
                    <input type="radio" name="cp-phone" checked={phone === p.value} onChange={() => setPhone(p.value)} />
                    <span>{p.value}{p.label && <small>{p.label}</small>}</span>
                  </label>
                ))}
              </fieldset>
            )}
            {choosing.emails.length > 1 && (
              <fieldset className="cp-group">
                <legend>Email</legend>
                {choosing.emails.map((e) => (
                  <label key={e.value} className="cp-option">
                    <input type="radio" name="cp-email" checked={email === e.value} onChange={() => setEmail(e.value)} />
                    <span>{e.value}{e.label && <small>{e.label}</small>}</span>
                  </label>
                ))}
              </fieldset>
            )}
            <div className="cp-actions">
              <button type="button" className="cp-cancel" onClick={() => setChoosing(null)}>Cancel</button>
              <button type="button" className="cp-use" onClick={() => finish(choosing, phone, email)}>Use these</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
