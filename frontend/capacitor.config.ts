import type { CapacitorConfig } from "@capacitor/cli";

/**
 * The CreditSetu Android app: every role (applicant, loan officer, researcher and the Platform /
 * Enterprise workspace), each page a lazy chunk. A research prototype:
 * sideloaded from GitHub Releases, never published to Google Play. See docs/ANDROID.md.
 *
 * The web part is `npm run build:native` (dist-native/). It is served from https://localhost
 * inside the app (androidScheme "https"), which the backend allows as a CORS origin; the app
 * signs in with bearer tokens (POST /api/auth/token), not cookies.
 */
const config: CapacitorConfig = {
  appId: "in.creditsetu.app",
  appName: "CreditSetu",
  webDir: "dist-native",
  server: {
    androidScheme: "https",
    // No cleartext and no live-reload URL in a shipped build (network_security_config.xml).
    cleartext: false,
  },
  android: {
    allowMixedContent: false,
    captureInput: false,
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 3000,
      launchAutoHide: true,
      backgroundColor: "#ffffff",
      showSpinner: false,
      androidScaleType: "CENTER_CROP",
    },
  },
};

export default config;
