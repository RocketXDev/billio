// src/components/InstallGuide/InstallGuide.tsx
import { useInstallPrompt, type Platform } from "../../hooks/useInstallPrompt";
import { APP_STORE_URL } from "../../lib/native";
import "./InstallGuide.css";

interface InstallGuideProps {
  onClose: () => void;
}

const ANDROID_STEPS = [
  {
    icon: "⋮",
    title: "Tap the menu",
    desc: "In Chrome, tap the three-dot menu in the top right corner.",
  },
  {
    icon: "➕",
    title: 'Tap "Add to Home screen"',
    desc: 'Tap "Add to Home screen" or "Install app" from the menu.',
  },
  {
    icon: "✅",
    title: "Tap Install",
    desc: "Confirm by tapping Install or Add. Billio will appear on your home screen.",
  },
];

export function InstallGuide({ onClose }: InstallGuideProps) {
  const { platform, triggerAndroidInstall, deferredPrompt } = useInstallPrompt();

  // iPhone and iPad: Billio is on the App Store, so send them there.
  if (platform === "ios") {
    return (
      <div className="install-overlay" onClick={onClose}>
        <div className="install-sheet" onClick={(e) => e.stopPropagation()}>
          <div className="install-sheet-header">
            <img src="/logo.png" alt="Billio" className="install-logo" />
            <button type="button" className="install-close-btn" onClick={onClose}>×</button>
          </div>

          <h2 className="install-title">Get the Billio iPhone app</h2>
          <p className="install-subtitle">
            Free on the App Store. Sign in with the same account: your students, lessons and invoices are all there,
            plus notifications on your phone.
          </p>

          <a
            className="install-app-store-link"
            href={APP_STORE_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={onClose}
          >
            <img src="/app-store-badge.svg" alt="Download on the App Store" />
          </a>

          <button type="button" className="install-dismiss-btn" onClick={onClose}>
            Not now
          </button>
        </div>
      </div>
    );
  }

  const steps = ANDROID_STEPS;

  return (
    <div className="install-overlay" onClick={onClose}>
      <div className="install-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="install-sheet-header">
          <img src="/logo.png" alt="Billio" className="install-logo" />
          <button type="button" className="install-close-btn" onClick={onClose}>×</button>
        </div>

        <h2 className="install-title">Add Billio to your Home Screen</h2>
        <p className="install-subtitle">
          Get the full app experience — faster access, no browser bar, works like a native app.
        </p>

        <div className="install-steps">
          {steps.map((step, i) => (
            <div key={i} className="install-step">
              <div className="install-step-num">{i + 1}</div>
              <div className="install-step-icon">{step.icon}</div>
              <div>
                <strong>{step.title}</strong>
                <p>{step.desc}</p>
              </div>
            </div>
          ))}
        </div>

        {platform === "android" && deferredPrompt && (
          <button
            type="button"
            className="install-cta-btn"
            onClick={() => { triggerAndroidInstall(); onClose(); }}
          >
            Install Billio
          </button>
        )}

        <button type="button" className="install-dismiss-btn" onClick={onClose}>
          Got it
        </button>
      </div>
    </div>
  );
}

// ── Banner shown on dashboard ──────────────────────────────────
interface InstallBannerProps {
  platform: Platform;
  onOpenGuide: () => void;
  onDismiss: () => void;
}

export function InstallBanner({ platform, onOpenGuide, onDismiss }: InstallBannerProps) {
  if (platform === "ios") {
    return (
      <div className="install-banner">
        <div className="install-banner-left">
          <img src="/b-logo.png" alt="Billio" className="install-banner-logo" />
          <div>
            <strong>Get the Billio iPhone app</strong>
            <p>Free on the App Store. Same account.</p>
          </div>
        </div>
        <div className="install-banner-actions">
          <a className="install-banner-cta" href={APP_STORE_URL} target="_blank" rel="noopener noreferrer">
            Get
          </a>
          <button type="button" className="install-banner-dismiss" onClick={onDismiss}>
            Later
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="install-banner">
      <div className="install-banner-left">
        <img src="/b-logo.png" alt="Billio" className="install-banner-logo" />
        <div>
          <strong>Add Billio to your Home Screen</strong>
          <p>Tap to set up the app in 3 quick steps.</p>
        </div>
      </div>
      <div className="install-banner-actions">
        <button type="button" className="install-banner-cta" onClick={onOpenGuide}>
          Set up
        </button>
        <button type="button" className="install-banner-dismiss" onClick={onDismiss}>
          Later
        </button>
      </div>
    </div>
  );
}