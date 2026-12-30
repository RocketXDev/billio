// Your own camera in the corner of a 1:1 call (speaker view), like FaceTime:
// drag it anywhere and it snaps to the nearest corner; the small button on it
// hides it, and the round button left in that corner brings it back. Both the
// corner and hidden/shown are remembered on this device.
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { FaEyeSlash, FaUser } from "react-icons/fa";
import { ParticipantTile, type TrackReferenceOrPlaceholder } from "@livekit/components-react";

export type Corner = "tl" | "tr" | "bl" | "br";
const CORNER_KEY = "billio-call-self-corner";
const HIDDEN_KEY = "billio-call-self-hidden";
const DRAG_THRESHOLD = 6;

function load(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not remembered; still works for this call.
  }
}

/** Which corner of `area` the centre point (x, y) is nearest to. */
export function nearestCorner(x: number, y: number, area: { left: number; top: number; width: number; height: number }): Corner {
  const right = x > area.left + area.width / 2;
  const bottom = y > area.top + area.height / 2;
  return `${bottom ? "b" : "t"}${right ? "r" : "l"}` as Corner;
}

export default function SelfView({ trackRef }: { trackRef: TrackReferenceOrPlaceholder }) {
  const [corner, setCorner] = useState<Corner>(() => {
    const saved = load(CORNER_KEY);
    return saved === "tl" || saved === "tr" || saved === "bl" ? saved : "br";
  });
  const [hidden, setHidden] = useState(() => load(HIDDEN_KEY) === "1");
  const [offset, setOffset] = useState<{ x: number; y: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; moving: boolean } | null>(null);

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moving: false };
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moving) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      // Only now take the pointer, so a plain tap still reaches the tile's
      // own buttons.
      d.moving = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    setOffset({ x: dx, y: dy });
  }

  function onPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    const d = drag.current;
    drag.current = null;
    if (!d || d.id !== e.pointerId || !d.moving) return;
    const tile = box.current?.getBoundingClientRect();
    const area = box.current?.parentElement?.getBoundingClientRect();
    if (tile && area) {
      const next = nearestCorner(tile.left + tile.width / 2, tile.top + tile.height / 2, area);
      setCorner(next);
      save(CORNER_KEY, next);
    }
    setOffset(null);
  }

  function setHiddenSaved(next: boolean) {
    setHidden(next);
    save(HIDDEN_KEY, next ? "1" : "0");
  }

  if (hidden) {
    return (
      <button type="button" className={`vc-self-show vc-corner-${corner}`} onClick={() => setHiddenSaved(false)} aria-label="Show your video">
        <FaUser />
      </button>
    );
  }

  return (
    <div
      ref={box}
      className={`vc-self vc-corner-${corner}${offset ? " dragging" : ""}`}
      style={offset ? { transform: `translate(${offset.x}px, ${offset.y}px)` } : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <ParticipantTile trackRef={trackRef} className="vc-speaker-self" />
      <button
        type="button"
        className="vc-self-hide"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => setHiddenSaved(true)}
        aria-label="Hide your video"
      >
        <FaEyeSlash />
      </button>
    </div>
  );
}
