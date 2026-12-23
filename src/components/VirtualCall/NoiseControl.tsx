// Noise cancelling for your own microphone in a virtual lesson, in three
// strengths, chosen from the top bar and remembered on this device:
//
//   Off       every sound the mic hears is sent (music lessons: the
//             browser's noise reduction cuts held notes and quiet playing).
//   Standard  the browser's own noise reduction (what calls always had).
//   Strong    Krisp's AI filter (@livekit/krisp-noise-filter): removes
//             typing, traffic, dogs, fans. Included in every LiveKit Cloud
//             plan. Its code (~2 MB) loads only when someone picks it; the
//             model comes from LiveKit on first use. Safari needs 17.4+.
//
// Echo cancellation stays on at every strength.
import { useEffect, useRef, useState } from "react";
import { MdGraphicEq } from "react-icons/md";
import { Track, type AudioCaptureOptions, type LocalAudioTrack } from "livekit-client";
import { useLocalParticipant } from "@livekit/components-react";
import { showWarning } from "../../lib/notify";

export type NoiseLevel = "off" | "standard" | "strong";

const NOISE_KEY = "billio-call-noise";
const KRISP_NAME = "livekit-noise-filter";

const OPTIONS: { level: NoiseLevel; title: string; text: string }[] = [
  { level: "off", title: "Off", text: "Sends every sound. Best for music." },
  { level: "standard", title: "Standard", text: "Your browser's noise reduction." },
  { level: "strong", title: "Strong", text: "Removes typing, traffic, pets and fans." },
];

/** Same rule as the Krisp library (Safari 17.4+, other browsers yes), without loading it. */
export function strongSupported(userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent) {
  if (typeof window !== "undefined" && typeof window.AudioWorkletNode === "undefined") return false;
  const isSafari = /Safari\//.test(userAgent) && !/Chrome|Chromium|CriOS|FxiOS|EdgiOS|Android/.test(userAgent);
  if (!isSafari) return true;
  const match = /Version\/(\d+)(?:\.(\d+))?/.exec(userAgent);
  if (!match) return true;
  const major = Number(match[1]);
  const minor = Number(match[2] ?? 0);
  return major > 17 || (major === 17 && minor >= 4);
}

function savedLevel(): NoiseLevel {
  try {
    const value = localStorage.getItem(NOISE_KEY);
    if (value === "off" || value === "strong") return value;
  } catch {
    // Fall through to the default.
  }
  return "standard";
}

function saveLevel(level: NoiseLevel) {
  try {
    localStorage.setItem(NOISE_KEY, level);
  } catch {
    // Not remembered; still works for this call.
  }
}

/** The browser's noise reduction is wanted at Standard and Strong. */
function browserReductionOn(track: LocalAudioTrack) {
  return (track.constraints as MediaTrackConstraints).noiseSuppression !== false;
}

export default function NoiseControl() {
  const { localParticipant } = useLocalParticipant();
  const [canStrong] = useState(() => strongSupported());
  const [level, setLevel] = useState<NoiseLevel>(() => {
    const saved = savedLevel();
    return saved === "strong" && !canStrong ? "standard" : saved;
  });
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const track = localParticipant.getTrackPublication(Track.Source.Microphone)?.track as LocalAudioTrack | undefined;

  // Keep the microphone in step with the choice, including a new mic track.
  useEffect(() => {
    if (!track) return;
    let cancelled = false;
    (async () => {
      const wantReduction = level !== "off";
      const wantKrisp = level === "strong";
      const hasKrisp = track.getProcessor()?.name === KRISP_NAME;
      const reductionChange = browserReductionOn(track) !== wantReduction;
      if (!reductionChange && wantKrisp === hasKrisp) return;
      setBusy(true);
      try {
        if (hasKrisp && !wantKrisp) await track.stopProcessor();
        if (reductionChange) {
          // The browser only changes its voice processing on a new capture.
          await track.restartTrack({
            ...(track.constraints as AudioCaptureOptions),
            echoCancellation: true,
            noiseSuppression: wantReduction,
            voiceIsolation: wantReduction,
          });
        }
        if (wantKrisp && !hasKrisp) {
          const { KrispNoiseFilter, isKrispNoiseFilterSupported } = await import("@livekit/krisp-noise-filter");
          if (cancelled) return;
          if (!isKrispNoiseFilterSupported()) throw new Error("Krisp isn't supported in this browser");
          await track.setProcessor(KrispNoiseFilter());
        }
      } catch (err) {
        console.log("Noise cancelling error:", err);
        if (cancelled) return;
        if (wantKrisp) {
          setLevel("standard");
          saveLevel("standard");
          showWarning("Strong noise cancelling isn't available on this device. Standard is on instead.", "Strong didn't turn on");
        } else {
          showWarning("Billio couldn't change noise cancelling on this device.", "Noise cancelling didn't change");
        }
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [track, level]);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  if (!track) return null;

  function choose(next: NoiseLevel) {
    setOpen(false);
    if (next === level || busy) return;
    setLevel(next);
    saveLevel(next);
  }

  const current = OPTIONS.find((option) => option.level === level)!;
  return (
    <div className="vc-react-wrap" ref={wrap}>
      <button
        type="button"
        className={`vc-btn${level === "strong" ? " vc-btn-on" : ""}`}
        onClick={() => setOpen((o) => !o)}
        disabled={busy}
        aria-expanded={open}
        aria-label={`Noise cancelling: ${current.title}`}
      >
        <MdGraphicEq />
        <span className="vc-btn-label">{busy ? "Noise…" : "Noise"}</span>
      </button>
      {open && (
        <div className="vc-react-menu vc-noise-menu" role="menu" aria-label="Noise cancelling">
          <div className="vc-noise-title">Noise cancelling</div>
          {OPTIONS.filter((option) => option.level !== "strong" || canStrong).map((option) => (
            <button
              key={option.level}
              type="button"
              role="menuitemradio"
              aria-checked={option.level === level}
              className={`vc-noise-option${option.level === level ? " on" : ""}`}
              onClick={() => choose(option.level)}
            >
              <span className="vc-noise-dot" aria-hidden="true" />
              <span>
                <strong>{option.title}</strong>
                <small>{option.text}</small>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
