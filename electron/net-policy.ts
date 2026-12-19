/**
 * URL allowlists for the offline-only Electron shell.
 * Exported for unit tests; production main process enforces the same rules.
 */

const LOCALHOST_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

function parseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

export function isDevServerHost(hostname: string): boolean {
  return LOCALHOST_HOSTS.has(hostname);
}

/** Top-level navigations (will-navigate, window.open). */
export function isAllowedNavigationUrl(raw: string, isDev: boolean): boolean {
  if (raw === "about:blank") {
    return true;
  }
  const url = parseUrl(raw);
  if (!url) {
    return false;
  }

  if (url.protocol === "file:") {
    return true;
  }

  if (isDev && url.protocol === "http:" && isDevServerHost(url.hostname)) {
    return url.port === "" || url.port === "43123";
  }

  return false;
}

/** Subresource and XHR/fetch requests (webRequest). */
export function isAllowedRequestUrl(raw: string, isDev: boolean): boolean {
  if (raw.startsWith("data:") || raw.startsWith("blob:")) {
    return true;
  }

  const url = parseUrl(raw);
  if (!url) {
    return false;
  }

  if (url.protocol === "file:") {
    return true;
  }

  if (isDev && url.protocol === "http:" && isDevServerHost(url.hostname)) {
    return url.port === "" || url.port === "43123";
  }

  if (isDev && url.protocol === "ws:" && isDevServerHost(url.hostname)) {
    return url.port === "" || url.port === "43123";
  }

  return false;
}

export function contentSecurityPolicy(isDev: boolean): string {
  const directives = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ];

  if (isDev) {
    const devOrigin = "http://127.0.0.1:43123";
    directives.push(`connect-src 'self' ${devOrigin} ws://127.0.0.1:43123`);
  } else {
    directives.push("connect-src 'self'");
  }

  return directives.join("; ");
}