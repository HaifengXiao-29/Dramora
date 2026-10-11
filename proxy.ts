import type { NextRequest } from "next/server";

import { updateSession } from "@/lib/supabase/proxy";

export async function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  matcher: [
    // Run on all paths except Next.js internals (static files, image
    // optimization, dev HMR), the Stripe webhook and the media provider
    // callbacks (no session; verified by signature), the anonymous page-view
    // counter (no session or cookies by design) and public assets.
    "/((?!_next/|api/stripe/webhook|api/media/callback/|api/analytics|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml)$).*)",
    // Protected pages always pass through the proxy, whatever their last
    // segment looks like: a dynamic route such as /dashboard/projects/x.png
    // still renders the dashboard, and its session check (with the refresh
    // budget) must run first (tests/proxy-matcher.test.ts).
    "/dashboard/:path*",
    "/billing/:path*",
  ],
};
