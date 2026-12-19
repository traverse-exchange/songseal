import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Songseal mobile shells load the same Vite `dist/` bundle as web/desktop.
 * No remote server URL — strictly offline after sync.
 */
const config: CapacitorConfig = {
  appId: "app.songseal.mobile",
  appName: "Songseal",
  webDir: "dist",
  server: {
    androidScheme: "https",
    cleartext: false,
  },
  android: {
    allowMixedContent: false,
  },
  ios: {
    contentInset: "automatic",
    scrollEnabled: true,
  },
};

export default config;