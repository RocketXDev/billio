// Page breaks for the two jsPDF invoices (PdfInvoice.tsx and
// generateInvoicePdf.ts). jsPDF doesn't add pages by itself: anything drawn
// below the bottom edge is silently lost. So everything that can grow asks for
// space first (`room`), which starts a new page when it wouldn't fit.
import type { jsPDF } from "jspdf";

type Rgb = { r: number; g: number; b: number };

const FOOTER_LINE = 10.35; // 9pt text
const TEXT_LINE = 11.5; // 10pt text
// A longer footer note (payment terms, say) follows the invoice as normal
// text instead of taking over the bottom of every page.
const MAX_FOOTER_LINES = 5;

export function startPdfPages(
  doc: jsPDF,
  options: { margin: number; accent: Rgb; invoiceNumber: string; footerNote?: string }
) {
  const { margin, accent, invoiceNumber, footerNote } = options;
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const width = pageW - margin * 2;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  const noteLines: string[] = footerNote?.trim() ? doc.splitTextToSize(footerNote.trim(), width) : [];
  const footer = noteLines.length <= MAX_FOOTER_LINES ? noteLines : [];
  // The note's last line stays above the page number.
  const footerY = Math.min(pageH - margin, pageH - 34 - (footer.length - 1) * FOOTER_LINE);
  const bottom = footer.length ? footerY - 24 : pageH - margin;

  function accentBar() {
    doc.setFillColor(accent.r, accent.g, accent.b);
    doc.rect(0, 0, pageW, 10, "F");
  }

  function newPage() {
    doc.addPage();
    accentBar();
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(148, 163, 184);
    doc.text(invoiceNumber, pageW - margin, 32, { align: "right" });
    return margin;
  }

  /**
   * Where to draw something `height` tall: at `y`, or at the top of a new page
   * if it doesn't fit. `onNewPage` draws a repeated heading and returns the y
   * below it. A new page changes the text style, so set it after calling this.
   */
  function room(y: number, height: number, onNewPage?: (y: number) => number) {
    if (y + height <= bottom) return y;
    const top = newPage();
    return onNewPage ? onNewPage(top) : top;
  }

  /** Normal text over as many lines and pages as it needs. Returns the y after it. */
  function paragraph(text: string, y: number) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    for (const line of doc.splitTextToSize(text, width) as string[]) {
      y = room(y, TEXT_LINE);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(10);
      doc.setTextColor(15, 23, 42);
      doc.text(line, margin, y);
      y += TEXT_LINE;
    }
    return y;
  }

  /** Call last: a long footer note, then the footer and page numbers. */
  function finish(y: number) {
    if (noteLines.length > footer.length) paragraph(footerNote!.trim(), room(y + 36, TEXT_LINE));

    const count = doc.getNumberOfPages();
    for (let page = 1; page <= count; page++) {
      doc.setPage(page);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      doc.setTextColor(148, 163, 184);
      if (footer.length) doc.text(footer, margin, footerY);
      if (count > 1) doc.text(`Page ${page} of ${count}`, pageW - margin, pageH - 20, { align: "right" });
    }
  }

  accentBar();
  return { room, paragraph, finish };
}
