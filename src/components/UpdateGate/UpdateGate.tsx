import { useEffect, useState } from "react";
import { checkForAppUpdate, requiredAppUpdate, type UpdateRequirement } from "../../lib/appUpdates";
import { isNativeApp } from "../../lib/native";
import "./UpdateGate.css";

// App Store app only (renders nothing on the website). On launch and each time
// the app comes back to the screen:
// - looks for a live update (lib/appUpdates.ts) to install on the next start;
// - checks the minimum build in /app-config.json and, when this build is
//   older, covers the app with an "Update Billio" screen until it's updated.
export default function UpdateGate() {
  const [required, setRequired] = useState<UpdateRequirement | null>(null);

  useEffect(() => {
    if (!isNativeApp) return;
    let removed = false;
    let removeListener: (() => void) | undefined;

    const check = () => {
      requiredAppUpdate().then((result) => {
        if (!removed) setRequired(result);
      });
      checkForAppUpdate();
    };
    check();

    import("@capacitor/app")
      .then(({ App }) => App.addListener("appStateChange", ({ isActive }) => isActive && check()))
      .then((handle) => {
        if (removed) handle.remove();
        else removeListener = () => handle.remove();
      })
      .catch(() => undefined);

    return () => {
      removed = true;
      removeListener?.();
    };
  }, []);

  if (!required) return null;

  return (
    <div className="update-gate" role="alertdialog" aria-modal="true" aria-labelledby="update-gate-title">
      <div className="update-gate-card">
        <img className="update-gate-logo" src="/logo.png" alt="" />
        <h1 id="update-gate-title">Update Billio</h1>
        <p>{required.message}</p>
        <button type="button" onClick={() => window.open(required.appStoreUrl, "_blank")}>
          Update
        </button>
      </div>
    </div>
  );
}
