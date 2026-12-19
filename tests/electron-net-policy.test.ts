import { describe, expect, it } from "vitest";
import {
  contentSecurityPolicy,
  isAllowedNavigationUrl,
  isAllowedRequestUrl,
} from "../electron/net-policy";

describe("Electron offline net policy", () => {
  it("allows file and blob/data URLs for packaged app resources", () => {
    expect(isAllowedRequestUrl("file:///app/dist/index.html", false)).toBe(true);
    expect(isAllowedRequestUrl("blob:file:///fake-uuid", false)).toBe(true);
    expect(isAllowedRequestUrl("data:text/plain,hi", false)).toBe(true);
  });

  it("blocks external HTTP(S) when not in dev", () => {
    expect(isAllowedRequestUrl("https://example.com/track.wav", false)).toBe(false);
    expect(isAllowedNavigationUrl("https://evil.example/", false)).toBe(false);
  });

  it("allows the local Vite dev server and HMR websocket in dev", () => {
    expect(isAllowedNavigationUrl("http://127.0.0.1:43123/", true)).toBe(true);
    expect(isAllowedRequestUrl("http://127.0.0.1:43123/@vite/client", true)).toBe(true);
    expect(isAllowedRequestUrl("ws://127.0.0.1:43123/?token=abc", true)).toBe(true);
    expect(isAllowedRequestUrl("http://127.0.0.1:5173/", true)).toBe(false);
  });

  it("ships a strict CSP without remote hosts in production", () => {
    const csp = contentSecurityPolicy(false);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).not.toMatch(/https?:\/\//);
  });

  it("extends connect-src for local dev only", () => {
    const csp = contentSecurityPolicy(true);
    expect(csp).toContain("http://127.0.0.1:43123");
    expect(csp).toContain("ws://127.0.0.1:43123");
  });
});