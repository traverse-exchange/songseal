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
    /** Block Capacitor from opening external in-app browser URLs. */
    allowNavigation: [],
  },
  plugins: {
    /** Built in and on by default: a native HTTP client that ignores the page's own network rules. */
    CapacitorHttp: { disabled: true },
    CapacitorCookies: { disabled: true },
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