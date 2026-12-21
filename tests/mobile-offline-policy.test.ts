import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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