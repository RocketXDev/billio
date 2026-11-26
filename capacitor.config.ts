import type { CapacitorConfig } from '@capacitor/cli'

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
  },
}

export default config
