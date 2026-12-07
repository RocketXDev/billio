// Background blur for your own camera in a virtual lesson.
//
// The blur library (@livekit/track-processors, with Google's MediaPipe model)
// loads only when someone turns blur on, so calls without it download nothing
// extra; the model itself comes from jsDelivr / Google's storage on first use.
// It's heavy work for a phone, so the button only shows on browsers that can
// do it and on devices with enough power; older phones never see it.
import { useEffect, useRef, useState } from "react";
import { MdBlurOn } from "react-icons/md";
import { Track, type LocalVideoTrack } from "livekit-client";
import { useLocalParticipant } from "@livekit/components-react";
import { showWarning } from "../../lib/notify";

const BLUR_KEY = "billio-call-blur";
const BLUR_RADIUS = 12;

/** Browser support (same checks as the library) and enough device power. */
function blurSupported() {
  if (typeof window === "undefined") return false;
  const w = window as unknown as Record<string, unknown>;
  try {
    const webgl2 = !!document.createElement("canvas").getContext("webgl2");
    const processing =
      typeof w.OffscreenCanvas !== "undefined" &&
      typeof w.VideoFrame !== "undefined" &&
      typeof w.createImageBitmap !== "undefined" &&
      webgl2;
    const pipeline =
      (typeof w.MediaStreamTrackGenerator !== "undefined" && typeof w.MediaStreamTrackProcessor !== "undefined") ||
      "captureStream" in HTMLCanvasElement.prototype;
    if (!processing || !pipeline) return false;
  } catch {
    return false;
  }
  const cores = navigator.hardwareConcurrency || 0;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const touch = !!window.matchMedia?.("(pointer: coarse)").matches;
  // Phones and tablets: recent ones only. Computers: anything but the oldest.
  if (touch) return cores >= 6 && (memory === undefined || memory >= 4);
  return cores >= 4;
}

function savedChoice() {
  try {
    return localStorage.getItem(BLUR_KEY) === "1";
  } catch {
    return false;
  }
}

function saveChoice(on: boolean) {
  try {
    localStorage.setItem(BLUR_KEY, on ? "1" : "0");
  } catch {
    // Not remembered; still works for this call.
  }
}

export default function BlurToggle() {
  const { localParticipant, isCameraEnabled } = useLocalParticipant();
  const [supported] = useState(blurSupported);
  const [wanted, setWanted] = useState(savedChoice);
  const [busy, setBusy] = useState(false);
  const failed = useRef(false);
  const track = localParticipant.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined;
  const trackId = track?.mediaStreamTrack?.id;

  // Keep the camera in step with the choice, including a new camera track
  // (turned off and on again, or flipped).
  useEffect(() => {
    if (!supported || !track || !isCameraEnabled || failed.current) return;
    const hasBlur = !!track.getProcessor();
    if (wanted === hasBlur) return;
    let cancelled = false;
    (async () => {
      setBusy(true);
      try {
        if (wanted) {
          const { BackgroundBlur } = await import("@livekit/track-processors");
          if (cancelled) return;
          await track.setProcessor(BackgroundBlur(BLUR_RADIUS));
        } else {
          await track.stopProcessor();
        }
      } catch (err) {
        console.log("Background blur error:", err);
        failed.current = true;
        setWanted(false);
        saveChoice(false);
        showWarning("Background blur isn't available on this device.", "Blur didn't turn on");
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [supported, track, trackId, isCameraEnabled, wanted]);

  if (!supported || !isCameraEnabled) return null;

  function toggle() {
    if (busy) return;
    failed.current = false;
    const next = !wanted;
    setWanted(next);
    saveChoice(next);
  }

  return (
    <button
      type="button"
      className={`vc-btn${wanted ? " vc-btn-on" : ""}`}
      onClick={toggle}
      disabled={busy}
      aria-pressed={wanted}
      aria-label="Blur background"
    >
      <MdBlurOn />
      <span className="vc-btn-label">{busy ? "Blur…" : "Blur"}</span>
    </button>
  );
}
