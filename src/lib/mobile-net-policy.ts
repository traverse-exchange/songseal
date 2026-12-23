/** URL rules mirrored by the native WebViews. Local assets have one configured origin. */
function isAppOrigin(raw: string): boolean {
  try {
    const url = new URL(raw);
    return !url.username && !url.password && url.hostname === "localhost" &&
      ((url.protocol === "https:" && (url.port === "" || url.port === "443")) ||
       (url.protocol === "capacitor:" && url.port === ""));
  } catch { return false; }
}
export function isAllowedMobileRequestUrl(raw: string): boolean {
  if (raw.startsWith("data:")) return true;
  if (raw.startsWith("blob:")) return isAppOrigin(raw.slice(5));
  return isAppOrigin(raw);
}
export function isAllowedMobileNavigationUrl(raw: string): boolean { return isAppOrigin(raw); }
export function mobileContentSecurityPolicy(): string {
  return [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:", "media-src 'self' blob:", "font-src 'self'",
    "connect-src 'none'", "frame-src 'none'", "object-src 'none'", "base-uri 'self'", "form-action 'none'", "frame-ancestors 'none'",
  ].join("; ");
}
