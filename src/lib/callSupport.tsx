// Video calls in the iPhone app need App Store build 7 (version 1.0.1) or
// later: earlier builds have no microphone text in Info.plist, and iOS closes
// an app that asks for the microphone without one. Live updates still reach
// those builds, so the call code checks the build instead of trusting it.
// The website can always make calls.
import { useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { APP_STORE_URL, isNativeApp } from "./native";
import { confirmDialog } from "./notify";

export const FIRST_CALLS_BUILD = 7;

let check: Promise<boolean> | null = null;

/** Whether this app (or the website) can use the camera and microphone. */
export function callsSupportedHere(): Promise<boolean> {
  if (!isNativeApp) return Promise.resolve(true);
  check ??= import("@capacitor/app")
    .then(({ App }) => App.getInfo())
    .then((info) => Number(info.build) >= FIRST_CALLS_BUILD)
    .catch(() => false);
  return check;
}

const UPDATE_TITLE = "Update Billio for video calls";
// Also shown before 1.0.1 is out (every coach has video lessons), so it
// names the browser as the way to call until the update arrives.
const UPDATE_MESSAGE =
  "Video calls in the app need the newest version of Billio. Update it from the App Store, or start the call at mybillioapp.com in Safari or on a computer.";

function openAppStore() {
  window.open(APP_STORE_URL, "_blank");
}

/** For "Start call" buttons: true when the call may open; otherwise asks the
 *  coach to update and returns false. */
export async function readyForCalls(): Promise<boolean> {
  if (await callsSupportedHere()) return true;
  const update = await confirmDialog({ title: UPDATE_TITLE, message: UPDATE_MESSAGE, confirmLabel: "Open App Store", cancelLabel: "Not now" });
  if (update) openAppStore();
  return false;
}

/** Wraps the call pages, so an older app never reaches the camera or
 *  microphone, however the page was opened. */
export function CallsSupportGate({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const [supported, setSupported] = useState<boolean | null>(isNativeApp ? null : true);

  useEffect(() => {
    if (supported !== null) return;
    let cancelled = false;
    callsSupportedHere().then((ok) => !cancelled && setSupported(ok));
    return () => {
      cancelled = true;
    };
  }, [supported]);

  if (supported) return <>{children}</>;
  return (
    <div className="vc-scope vc-screen" data-lk-theme="default">
      <img src="/logo-white.png" alt="Billio" className="vc-screen-logo" />
      <div className="vc-card">
        {supported === null ? (
          <div className="vc-spinner" />
        ) : (
          <>
            <h1>{UPDATE_TITLE}</h1>
            <p>{UPDATE_MESSAGE}</p>
            <div className="vc-card-actions">
              <button type="button" className="vc-btn" onClick={() => navigate(-1)}>Back</button>
              <button type="button" className="vc-btn vc-btn-primary" onClick={openAppStore}>Open App Store</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
