import { normalizePageViewPath } from "@/lib/analytics/paths";

/**
 * Browser side of anonymous page-view counting (client-safe). Sends only the
 * pathname of an allow-listed public page — no query string, no referrer, no
 * identifiers — and nothing at all when the visitor opted out.
 */

export const PAGE_VIEW_ENDPOINT = "/api/analytics";

type PrivacySignals = {
  globalPrivacyControl?: unknown;
  doNotTrack?: unknown;
};

/** False when the visitor sends Global Privacy Control or Do Not Track. */
export function isTrackingAllowed(navigatorLike: PrivacySignals | undefined, windowLike?: PrivacySignals): boolean {
  if (!navigatorLike) return false;
  if (navigatorLike.globalPrivacyControl === true) return false;
  const dnt = navigatorLike.doNotTrack ?? windowLike?.doNotTrack;
  return !(dnt === "1" || dnt === "yes" || dnt === true);
}

type Transport = {
  fetch?: typeof fetch;
  sendBeacon?: (url: string, data: BodyInit) => boolean;
};

/**
 * Sends one page view. Uses a keepalive fetch without credentials, so no
 * cookies are sent with it; falls back to sendBeacon. Never throws.
 * Returns whether a request was attempted.
 */
export function sendPageView(path: string, transport: Transport): boolean {
  const counted = normalizePageViewPath(path);
  if (!counted) return false;
  const body = JSON.stringify({ path: counted });
  try {
    if (typeof transport.fetch === "function") {
      void transport
        .fetch(PAGE_VIEW_ENDPOINT, {
          method: "POST",
          body,
          headers: { "Content-Type": "application/json" },
          credentials: "omit",
          keepalive: true,
          cache: "no-store",
          referrerPolicy: "no-referrer",
        })
        .catch(() => undefined);
      return true;
    }
    if (typeof transport.sendBeacon === "function") {
      return transport.sendBeacon(PAGE_VIEW_ENDPOINT, new Blob([body], { type: "application/json" }));
    }
  } catch {
    // Analytics never breaks the page.
  }
  return false;
}
