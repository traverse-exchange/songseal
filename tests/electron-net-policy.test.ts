import { describe, expect, it } from "vitest";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { contentSecurityPolicy, isAllowedNavigationUrl, isAllowedRequestUrl } from "../electron/net-policy";

const assets = path.resolve("dist");
const local = (name: string) => pathToFileURL(path.resolve(assets, name)).href;

describe("Electron offline URL boundaries", () => {
  it("loads the packaged entry, worker, fonts and local media", () => {
    expect(isAllowedNavigationUrl(local("index.html") + "#vault", false, assets)).toBe(true);
    for (const resource of ["index.html", "assets/worker.js", "assets/font.woff2"]) {
      expect(isAllowedRequestUrl(local(resource), false, assets)).toBe(true);
    }
    expect(isAllowedRequestUrl("blob:file:///synthetic-media", false, assets)).toBe(true);
    expect(isAllowedRequestUrl("data:image/png;base64,AA==", false, assets)).toBe(true);
  });

  it("rejects network shares, adjacent files and traversal outside the asset directory", () => {
    for (const raw of [
      "file://external.example/share/music.wav",
      local("../private.txt"),
      local("index.html").replace("index.html", "%2e%2e/private.txt"),
      local("index.html").replace("index.html", "..%2fprivate.txt"),
      "https://example.com/track.wav",
      "https://127.0.0.1/",
    ]) {
      expect(isAllowedRequestUrl(raw, false, assets), raw).toBe(false);
      expect(isAllowedNavigationUrl(raw, false, assets), raw).toBe(false);
    }
    expect(isAllowedRequestUrl(local("index.html"), false)).toBe(false);
  });

  it("prevents arbitrary local or data documents from replacing the privileged app", () => {
    for (const raw of [local("assets/example.html"), "about:blank", "data:text/html,hello", "blob:file:///document"]) {
      expect(isAllowedNavigationUrl(raw, false, assets), raw).toBe(false);
    }
  });

  it("allows only the configured development origin and HMR endpoint", () => {
    expect(isAllowedNavigationUrl("http://127.0.0.1:43123/", true, assets)).toBe(true);
    expect(isAllowedRequestUrl("ws://127.0.0.1:43123/?token=synthetic", true, assets)).toBe(true);
    for (const raw of ["http://localhost:43123/", "http://127.0.0.1:80/", "http://user@127.0.0.1:43123/", "https://example.com/"]) {
      expect(isAllowedRequestUrl(raw, true, assets), raw).toBe(false);
    }
  });

  it("disallows outbound connections in the production content policy", () => {
    expect(contentSecurityPolicy(false)).toContain("connect-src 'none'");
    expect(contentSecurityPolicy(false)).not.toMatch(/https?:\/\//);
    expect(contentSecurityPolicy(true)).toContain("ws://127.0.0.1:43123");
  });
});
