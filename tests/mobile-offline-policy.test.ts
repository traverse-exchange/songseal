import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import config from "../capacitor.config";
import {
  isAllowedMobileNavigationUrl,
  isAllowedMobileRequestUrl,
  mobileContentSecurityPolicy,
} from "../src/lib/mobile-net-policy";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("mobile offline network lock-down", () => {
  it("exposes strict URL rules for local Capacitor hosts only", () => {
    expect(isAllowedMobileRequestUrl("https://localhost/")).toBe(true);
    expect(isAllowedMobileRequestUrl("blob:https://localhost/fake")).toBe(true);
    expect(isAllowedMobileRequestUrl("data:text/plain,hi")).toBe(true);
    expect(isAllowedMobileRequestUrl("https://example.com/x")).toBe(false);
    expect(isAllowedMobileRequestUrl("http://example.com/x")).toBe(false);
    expect(isAllowedMobileNavigationUrl("https://evil.test/")).toBe(false);
  });

  it("ships connect-src none in the mobile CSP helper", () => {
    const csp = mobileContentSecurityPolicy();
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toMatch(/https?:\/\/[^\s']/);
  });

  it("locks Capacitor server navigation and cleartext", () => {
    expect(config.server?.cleartext).toBe(false);
    expect(config.server?.allowNavigation).toEqual([]);
  });

  it("embeds the CSP meta tag in the built HTML shell", () => {
    const html = readFileSync(join(repoRoot, "index.html"), "utf8");
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain("default-src 'self'");
  });

  it("uses one page policy for the page, the phone helper and the web host", () => {
    const html = readFileSync(join(repoRoot, "index.html"), "utf8");
    const page = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1];
    const headers = JSON.parse(readFileSync(join(repoRoot, "docs/web-headers.json"), "utf8"));
    expect(page).toBe(mobileContentSecurityPolicy());
    expect(headers).toEqual({ "Content-Security-Policy": page, "Connection-Allowlist": "(response-origin)" });
    expect(page).toContain("frame-src 'none'");
  });

  it("sends the page policy with every file of the iPhone app, so that worker scripts have it too", () => {
    const swift = readFileSync(join(repoRoot, "ios/App/App/OfflineIsolation.swift"), "utf8");
    expect(/enum OfflineResponsePolicy \{\s+static let value = "([^"]+)"/.exec(swift)?.[1]).toBe(mobileContentSecurityPolicy());
    expect(readFileSync(join(repoRoot, "ios/App/App/SceneDelegate.swift"), "utf8"))
      .toContain("OfflineWebViewConfiguration(like: super.webViewConfiguration(for: instanceConfiguration))");
  });

  it("removes WebRTC before any other page code runs", () => {
    const html = readFileSync(join(repoRoot, "index.html"), "utf8");
    expect(/<script[^>]*>/.exec(html)?.[0]).toBe('<script src="./offline-guard.js">');
    const scope: Record<string, unknown> = { RTCPeerConnection: class {} };
    runInNewContext(readFileSync(join(repoRoot, "public/offline-guard.js"), "utf8"), scope);
    expect(runInNewContext("typeof RTCPeerConnection", scope)).toBe("undefined");
    expect(runInNewContext("globalThis.RTCPeerConnection = 1; delete globalThis.RTCPeerConnection; typeof RTCPeerConnection", scope)).toBe("undefined");
  });

  it("keeps typed text away from browser spelling and writing services", () => {
    const html = readFileSync(join(repoRoot, "index.html"), "utf8");
    expect(html).toContain('<body spellcheck="false" writingsuggestions="false">');
  });

  it("turns off Capacitor's native HTTP client", () => {
    expect(config.plugins?.CapacitorHttp).toEqual({ disabled: true });
    expect(config.plugins?.CapacitorCookies).toEqual({ disabled: true });
  });

  it("allows the iPhone page exactly the native calls the app makes", () => {
    const swift = readFileSync(join(repoRoot, "ios/App/App/OfflineIsolation.swift"), "utf8");
    const save = readFileSync(join(repoRoot, "src/lib/mobile-save.ts"), "utf8");
    const allowed = (plugin: string) =>
      [...new RegExp(`"${plugin}": \\[([^\\]]*)\\]`).exec(swift)![1]!.matchAll(/"(\w+)"/g)].map((m) => m[1]).sort();
    const used = (object: string) => [...new Set([...save.matchAll(new RegExp(`deps\\.${object}\\s*\\.(\\w+)\\(`, "g"))].map((m) => m[1]))].sort();
    expect(allowed("Filesystem")).toEqual(used("filesystem"));
    expect(allowed("Share")).toEqual(used("share"));
  });

  it("configures Android network security without cleartext or user CAs", () => {
    const xml = readFileSync(
      join(repoRoot, "android/app/src/main/res/xml/network_security_config.xml"),
      "utf8",
    );
    expect(xml).toContain('cleartextTrafficPermitted="false"');
    expect(xml).toContain('certificates src="system"');
    expect(xml).not.toContain('certificates src="user"');
  });

  it("blocks external HTTPS in Android MainActivity intercept hooks", () => {
    const java = readFileSync(
      join(repoRoot, "android/app/src/main/java/app/songseal/mobile/OfflineGuardPlugin.java"),
      "utf8",
    );
    expect(java).toContain("shouldInterceptRequest");
    expect(java).toContain("shouldOverrideUrlLoading");
    expect(java).toContain("OfflineUrlPolicy");
  });

  it("locks iOS ATS and WKWebView navigation policy", () => {
    const plist = readFileSync(join(repoRoot, "ios/App/App/Info.plist"), "utf8");
    expect(plist).toContain("<key>NSAllowsArbitraryLoads</key>");
    expect(plist).toContain("<false/>");
    expect(plist).toContain("NSAllowsArbitraryLoadsInWebContent");

    const swift = readFileSync(join(repoRoot, "ios/App/App/OfflineWebViewNavigation.swift"), "utf8");
    expect(swift).toContain("WKNavigationDelegate");
    expect(swift).toContain("isAllowedOfflineUrl");
  });
});