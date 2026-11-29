import type { CapacitorConfig } from '@capacitor/cli'
import { KeyboardResize, KeyboardStyle } from '@capacitor/keyboard'
import { nativeFingerprint } from './scripts/native-fingerprint.mjs'

// The iOS app runs the same build as the website: `npm run ios:sync` copies
// dist/ into ios/. The web deploy on Vercel never reads this file.
const config: CapacitorConfig = {
  // Permanent once the app exists in App Store Connect.
  appId: 'com.mybillioapp.billio',
  appName: 'Billio',
  webDir: 'dist',
  backgroundColor: '#ebebeb',
  ios: {
    // Pages handle the notch and home bar themselves with safe-area insets.
    contentInset: 'never',
  },
  plugins: {
    // Show a notification as a banner even while Billio is open.
    PushNotifications: { presentationOptions: ['badge', 'sound', 'alert'] },
    // The screen doesn't resize: popups and pages move with the keyboard in
    // CSS (src/lib/native.ts). The plugin's resizing waited until the keyboard
    // had finished appearing, so popups jumped. Light keyboard to match Billio.
    Keyboard: { resize: KeyboardResize.None, style: KeyboardStyle.Light },
    // Kept up until the first screen has drawn (hideSplashWhenReady in
    // src/lib/native.ts), so there's no blank flash on launch.
    // Live updates (src/lib/appUpdates.ts): the app downloads new web code
    // published by each website deploy (scripts/build-app-update.mjs) and
    // switches to it on its next fresh start. Self-hosted: automatic checks
    // and Capgo's stats are off, so the plugin never contacts Capgo. `version`
    // identifies this app's native plugins; only matching updates install.
    // An update that doesn't finish loading within 10 s is rolled back.
    CapacitorUpdater: {
      autoUpdate: false,
      statsUrl: '',
      version: nativeFingerprint(),
      appReadyTimeout: 10000,
      keepUrlPathAfterReload: true,
    },
    SplashScreen: { launchAutoHide: false, launchFadeOutDuration: 200, showSpinner: false, backgroundColor: '#ffffff' },
  },
}

export default config
