/** Offline URL boundaries for the Electron shell. */
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEV_ORIGIN = "http://127.0.0.1:43123";

function parseUrl(raw: string): URL | null {
  try { return new URL(raw); } catch { return null; }
}

export function isDevServerHost(hostname: string): boolean {
  return hostname === "127.0.0.1";
}

function isPackagedAsset(url: URL, assetRoot?: string): boolean {
  if (!assetRoot || url.protocol !== "file:" || url.hostname || url.username || url.password) return false;
  try {
    const relative = path.relative(path.resolve(assetRoot), fileURLToPath(url));
    return relative !== "" && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
  } catch { return false; }
}

/** Only the app's own entry point may become a privileged top-level document. */
export function isAllowedNavigationUrl(raw: string, isDev: boolean, assetRoot?: string): boolean {
  const url = parseUrl(raw);
  if (!url) return false;
  if (isDev && url.origin === DEV_ORIGIN && !url.username && !url.password) return true;
  if (!isPackagedAsset(url, assetRoot)) return false;
  return path.relative(path.resolve(assetRoot!), fileURLToPath(url)) === "index.html";
}

/** Packaged assets stay inside dist; remote file authorities (UNC/SMB) are rejected. */
export function isAllowedRequestUrl(raw: string, isDev: boolean, assetRoot?: string): boolean {
  const url = parseUrl(raw);
  if (!url) return false;
  if (url.protocol === "data:" || url.protocol === "blob:") return true;
  if (isPackagedAsset(url, assetRoot)) return true;
  if (!isDev || url.username || url.password) return false;
  return url.origin === DEV_ORIGIN || (url.protocol === "ws:" && url.hostname === "127.0.0.1" && url.port === "43123");
}

export function contentSecurityPolicy(isDev: boolean): string {
  return [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:", "media-src 'self' blob:", "font-src 'self'",
    "frame-src 'none'", "object-src 'none'", "base-uri 'self'", "form-action 'none'", "frame-ancestors 'none'",
    isDev ? "connect-src 'self' http://127.0.0.1:43123 ws://127.0.0.1:43123" : "connect-src 'none'",
  ].join("; ");
}
