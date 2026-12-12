// Invoice PDFs with more on them than fits on one page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateInvoicePdf } from "../../src/lib/generateInvoicePdf.ts";

const lessons = (n: number) => Array.from({ length: n }, (_, i) => ({
  lesson_date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
  start_time: "15:00:00", duration_minutes: 60, hourly_rate: 60, rate: 100 + i,
}));

const args = {
  businessName: "Edge Skating", accentColor: "#3b33d9", studentName: "Ava Parker",
  invoiceNumber: "INV-1", issueDate: "2026-10-01", dueDate: "2026-10-08",
};

/** The text on each page, with where it was drawn (jsPDF writes it uncompressed). */
async function pdfPages(blob: Blob) {
  const pdf = Buffer.from(await blob.arrayBuffer()).toString("latin1");
  return [...pdf.matchAll(/stream\r?\n([\s\S]*?)endstream/g)]
    .map(([, body]) => [...body.matchAll(/([\d.-]+) ([\d.-]+) Td\s+\(((?:\\.|[^\\)])*)\) Tj/g)]
      .map(([, , y, text]) => ({ y: Number(y), text: text.replace(/\\(.)/g, "$1") })))
    .filter((page) => page.length > 0);
}

test("a short invoice is still one page, without page numbers", async () => {
  const pages = await pdfPages(await generateInvoicePdf({ ...args, lessons: lessons(4), total: 406, footerNote: "Thank you!" }));
  assert.equal(pages.length, 1);
  const text = pages[0].map((t) => t.text);
  assert.ok(text.includes("Thank you!") && text.includes("$406.00"));
  assert.ok(!text.some((t) => t.startsWith("Page ")));
});

test("every lesson is on the PDF, whatever the number of pages", async () => {
  for (const n of [20, 24, 25, 26, 27, 28, 29, 30, 60, 100]) {
    const pages = await pdfPages(await generateInvoicePdf({
      ...args, lessons: lessons(n), total: 12345, footerNote: "Due in 14 days",
      payment: { venmo_handle: "anna-smith", paypal_handle: null, zelle_contact: "anna@example.com", zelle_name: null },
    }));
    const all = pages.flat();
    for (let i = 0; i < n; i++) assert.equal(all.filter((t) => t.text === `$${100 + i}.00`).length, 1, `${n} lessons: row ${i}`);
    for (const once of ["Total", "$12,345.00", "How to pay", "anna@example.com"]) {
      assert.equal(all.filter((t) => t.text === once).length, 1, `${n} lessons: ${once}`);
    }
    for (const t of all) assert.ok(t.y > 15 && t.y < 842, `${n} lessons: "${t.text}" is off the page at ${t.y}`);
    pages.forEach((page, i) => {
      // Nothing runs into the footer.
      const footer = page.find((t) => t.text === "Due in 14 days")!;
      for (const t of page) {
        if (t !== footer && !t.text.startsWith("Page ")) assert.ok(t.y > footer.y + 9, `${n} lessons, page ${i + 1}: "${t.text}" overlaps the footer`);
      }
      if (pages.length > 1) assert.ok(page.some((t) => t.text === `Page ${i + 1} of ${pages.length}`));
      if (page.some((t) => / min$/.test(t.text))) assert.ok(page.some((t) => t.text === "Duration"), `page ${i + 1} repeats the table heading`);
    });
  }
});

test("a very long footer note is all there", async () => {
  const footerNote = Array.from({ length: 120 }, (_, i) => `Term ${i}.`).join("\n");
  const all = (await pdfPages(await generateInvoicePdf({ ...args, lessons: lessons(10), total: 5, footerNote }))).flat();
  for (let i = 0; i < 120; i++) assert.ok(all.some((t) => t.text === `Term ${i}.`), `term ${i}`);
  for (const t of all) assert.ok(t.y > 15, t.text);
});

test("an Any time lesson (no start time) shows as Any time on the PDF", async () => {
  const all = (await pdfPages(await generateInvoicePdf({
    ...args, total: 160, lessons: [{ ...lessons(1)[0], start_time: null as unknown as string }, lessons(2)[1]],
  }))).flat().map((t) => t.text);
  assert.ok(all.includes("Any time"));
  assert.ok(all.includes("3:00 PM"));
});
