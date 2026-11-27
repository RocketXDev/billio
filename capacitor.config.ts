import type { CapacitorConfig } from '@capacitor/cli'
import { KeyboardResize, KeyboardStyle } from '@capacitor/keyboard'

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
    // The screen shrinks above the keyboard (done in BillioViewController.swift,
    // at the moment the keyboard starts to appear; the plugin's own resizing
    // waited until afterwards, so popups jumped). Light keyboard to match Billio.
    Keyboard: { resize: KeyboardResize.None, style: KeyboardStyle.Light },
    // Kept up until the first screen has drawn (hideSplashWhenReady in
    // src/lib/native.ts), so there's no blank flash on launch.
    SplashScreen: { launchAutoHide: false, launchFadeOutDuration: 200, showSpinner: false, backgroundColor: '#ffffff' },
  },
}

export default config
