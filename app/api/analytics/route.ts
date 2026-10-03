import { trackPageView } from "@/lib/analytics";

/**
 * Anonymous page-view beacon (components/analytics/page-view-beacon.tsx).
 *
 * POST {"path": "/tools/…"} → one aggregate daily count for that path, if it
 * is a public page that exists (exact list: lib/analytics/pages.ts, enforced
 * by trackPageView — made-up paths are never stored). No identifiers are
 * read or stored: no cookies, no IP address, no user agent. Every request gets
 * the same empty 204, so the endpoint reveals nothing about validation.
 */

const MAX_BODY_BYTES = 512;

function noContent(): Response {
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

/** The body as text, or null if it is larger than `limit` bytes (reading stops early). */
async function readBody(request: Request, limit: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) return null;
  if (!request.body) return "";

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

function readPath(body: string): unknown {
  try {
    const data: unknown = JSON.parse(body);
    return data && typeof data === "object" ? (data as Record<string, unknown>).path : undefined;
  } catch {
    return undefined;
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    // Browsers mark requests from other sites; those can't be our own beacon.
    if (request.headers.get("sec-fetch-site") === "cross-site") return noContent();

    const body = await readBody(request, MAX_BODY_BYTES);
    if (body === null) return noContent();

    const path = readPath(body);
    if (typeof path === "string") await trackPageView(path);
  } catch {
    // Analytics never fails a request.
  }
  return noContent();
}
