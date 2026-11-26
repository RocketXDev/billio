import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";

// A short first-visit walkthrough: dims the page, spotlights the real button or
// card a step is about, and shows a small tip next to it. Shared by every page
// (see useFirstVisitTour in lib/tours.ts for when it opens).

export type TourStep = {
  /** CSS selector of what to highlight; the first VISIBLE match is used (the
   *  phone and desktop layouts both exist in the page). Omit for a centered tip. */
  target?: string;
  title: string;
  text: string;
};

const GAP = 12; // between the highlight and the tip
const EDGE = 16; // minimum distance from the screen edge
const PAD = 8; // highlight padding around the element

function findVisible(selector?: string): HTMLElement | null {
  if (!selector) return null;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden") return el;
  }
  return null;
}

export default function PageTour({ steps, onDone }: { steps: TourStep[]; onDone: () => void }) {
  // Steps whose element isn't on screen (e.g. a hidden Dashboard card) are skipped.
  const shown = useMemo(() => steps.filter((s) => !s.target || findVisible(s.target)), [steps]);
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [cardSize, setCardSize] = useState({ width: 320, height: 150 });
  const [viewport, setViewport] = useState({ width: window.innerWidth, height: window.innerHeight, safeTop: 0 });
  const cardRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const safeTopRef = useRef<HTMLDivElement>(null);
  const step = shown[index];
  const last = index === shown.length - 1;

  // Nothing to show: count it as seen.
  useEffect(() => {
    if (shown.length === 0) onDone();
  }, [shown.length, onDone]);

  // Follow the highlighted element as it scrolls into place or the screen resizes.
  useLayoutEffect(() => {
    if (!step) return;
    const el = findVisible(step.target);
    if (el) el.scrollIntoView({ block: "center", inline: "nearest" });
    const measure = () => {
      setRect(el ? el.getBoundingClientRect() : null);
      // The iPhone app reports the notch height through --safe-top (styles/native.css).
      const probe = safeTopRef.current;
      const safeTop = probe ? parseFloat(getComputedStyle(probe).paddingTop) || 0 : 0;
      setViewport({ width: window.innerWidth, height: window.innerHeight, safeTop });
    };
    measure();
    const settle = setTimeout(measure, 300);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      clearTimeout(settle);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [step]);

  // The tip's real size (it depends on the text), for placing it.
  useLayoutEffect(() => {
    if (!cardRef.current) return;
    const { offsetWidth, offsetHeight } = cardRef.current;
    setCardSize((size) =>
      size.width === offsetWidth && size.height === offsetHeight ? size : { width: offsetWidth, height: offsetHeight },
    );
  }, [step, viewport.width]);

  useEffect(() => {
    nextRef.current?.focus({ preventScroll: true });
  }, [index]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDone();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDone]);

  if (!step) return null;

  const minTop = EDGE + viewport.safeTop;

  let cardStyle: CSSProperties;
  let arrow: { side: "top" | "bottom"; left: number } | null = null;
  if (rect) {
    const below = viewport.height - rect.bottom - PAD - GAP;
    const above = rect.top - PAD - GAP - minTop;
    const placeBelow = below >= cardSize.height || below >= above;
    const top = placeBelow
      ? Math.min(rect.bottom + PAD + GAP, viewport.height - EDGE - cardSize.height)
      : Math.max(rect.top - PAD - GAP - cardSize.height, minTop);
    const center = rect.left + rect.width / 2;
    const left = Math.min(Math.max(center - cardSize.width / 2, EDGE), viewport.width - EDGE - cardSize.width);
    cardStyle = { top, left };
    arrow = { side: placeBelow ? "top" : "bottom", left: Math.min(Math.max(center - left, 22), cardSize.width - 22) };
  } else {
    cardStyle = {
      top: Math.max((viewport.height - cardSize.height) / 2, minTop),
      left: Math.max((viewport.width - cardSize.width) / 2, EDGE),
    };
  }

  return (
    <div className="page-tour" role="dialog" aria-modal="true" aria-labelledby="page-tour-title">
      <div ref={safeTopRef} className="page-tour-safe-probe" aria-hidden="true" />
      {/* Blocks the page while the tour is open; the dim comes from the spotlight's shadow. */}
      <div className={`page-tour-blocker${rect ? "" : " page-tour-blocker-dim"}`} />
      {rect && (
        <div
          className="page-tour-spotlight"
          style={{
            top: rect.top - PAD,
            left: rect.left - PAD,
            width: rect.width + PAD * 2,
            height: rect.height + PAD * 2,
          }}
        />
      )}

      <div ref={cardRef} className="page-tour-card" style={cardStyle}>
        {arrow && (
          <span className={`page-tour-arrow page-tour-arrow-${arrow.side}`} style={{ left: arrow.left }} />
        )}
        <h2 id="page-tour-title" className="page-tour-title">{step.title}</h2>
        <p className="page-tour-text">{step.text}</p>
        <div className="page-tour-footer">
          <span className="page-tour-count">
            {shown.length > 1 ? `${index + 1} of ${shown.length}` : ""}
          </span>
          {!last && (
            <button type="button" className="page-tour-skip" onClick={onDone}>
              Skip
            </button>
          )}
          <button
            ref={nextRef}
            type="button"
            className="page-tour-next"
            onClick={() => (last ? onDone() : setIndex((i) => i + 1))}
          >
            {last ? "Got it" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}
