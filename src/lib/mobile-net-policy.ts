/**
 * Offline URL policy for Capacitor Android/iOS WebViews.
 * Shared with config tests — production shells enforce the same rules natively.
 */

function parseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function isLocalCapacitorHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
}

/** Subresource loads (fetch/XHR, assets, media). */
export function isAllowedMobileRequestUrl(raw: string): boolean {
  if (raw.startsWith("data:") || raw.startsWith("blob:")) {
    return true;
  }
  const url = parseUrl(raw);
  if (!url) {
    return false;
  }
  if (url.protocol === "file:" || url.protocol === "capacitor:") {
    return true;
  }
  if (url.protocol === "https:" && isLocalCapacitorHost(url.hostname)) {
    return true;
  }
  return false;
}

/** Top-level navigations and window.open targets. */
export function isAllowedMobileNavigationUrl(raw: string): boolean {
  if (raw === "about:blank") {
    return true;
  }
  return isAllowedMobileRequestUrl(raw);
}

/** Strict CSP for packaged mobile shells (no outbound connect). */
export function mobileContentSecurityPolicy(): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self'",
    "connect-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}