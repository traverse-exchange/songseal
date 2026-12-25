import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const MAIN_TS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../electron/main.ts",
);

describe("Electron offline hardening (RC-P0-001)", () => {
  const source = readFileSync(MAIN_TS, "utf8");

  it("disables session spellchecking before any BrowserWindow is created", () => {
    const browserWindowIdx = source.indexOf("new BrowserWindow");
    expect(browserWindowIdx).toBeGreaterThan(-1);

    const sessionSpellOff = source.indexOf("setSpellCheckerEnabled(false)");
    expect(sessionSpellOff).toBeGreaterThan(-1);
    expect(sessionSpellOff).toBeLessThan(browserWindowIdx);

    expect(source).toContain("setSpellCheckerLanguages([])");
  });

  it("sends browser traffic to a proxy that cannot exist before the app is ready", () => {
    const proxyOff = source.indexOf('app.commandLine.appendSwitch("proxy-server", "socks5://127.0.0.1:0")');
    expect(proxyOff).toBeGreaterThan(-1);
    expect(proxyOff).toBeLessThan(source.indexOf("app.whenReady()"));
    const lookupsOff = source.indexOf('app.commandLine.appendSwitch("host-resolver-rules", "MAP * ~NOTFOUND, EXCLUDE 127.0.0.1")');
    expect(lookupsOff).toBeGreaterThan(-1);
    expect(lookupsOff).toBeLessThan(source.indexOf("app.whenReady()"));
    expect(source).toContain('setWebRTCIPHandlingPolicy("disable_non_proxied_udp")');
  });

  it("configures spellcheck: false while preserving webPreferences security flags", () => {
    expect(source).toMatch(/spellcheck:\s*false/);
    expect(source).toContain("contextIsolation: true");
    expect(source).toContain("nodeIntegration: false");
    expect(source).toContain("sandbox: true");
    expect(source).toContain("webSecurity: true");
    expect(source).toContain("allowRunningInsecureContent: false");
  });

  it("keeps offline request blocking and navigation guards intact", () => {
    expect(source).toContain('ses.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }');
    expect(source).toContain("ses.webRequest.onHeadersReceived");
    expect(source).toContain("setWindowOpenHandler");
    expect(source).toContain('win.webContents.on("will-navigate"');
  });

  // The packaged app check asks for the microphone and the rest for real.
  it("grants the page only the permissions the app uses", () => {
    expect(source).toContain('ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set(["clipboard-sanitized-write", "persistent-storage"])');
    expect(source).toContain("callback(ALLOWED_PERMISSIONS.has(permission))");
    expect(source).toContain("ses.setPermissionCheckHandler((_contents, permission) => ALLOWED_PERMISSIONS.has(permission))");
  });

  it("installs session hardening before the first main window in app.whenReady", () => {
    const whenReadyIdx = source.indexOf("app.whenReady()");
    expect(whenReadyIdx).toBeGreaterThan(-1);

    const enforceIdx = source.indexOf("enforceOfflineSession()", whenReadyIdx);
    const createWinIdx = source.indexOf("createMainWindow()", whenReadyIdx);
    expect(enforceIdx).toBeGreaterThan(-1);
    expect(createWinIdx).toBeGreaterThan(-1);
    expect(enforceIdx).toBeLessThan(createWinIdx);
  });
});