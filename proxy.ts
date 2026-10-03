import type { NextRequest } from "next/server";

import { updateSession } from "@/lib/supabase/proxy";

export async function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  matcher: [
    // Run on all paths except Next.js internals (static files, image
    // optimization, dev HMR), the Stripe webhook (no session; verified by
    // signature), the anonymous page-view counter (no session or cookies by
    // design) and public assets.
    "/((?!_next/|api/stripe/webhook|api/analytics|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml)$).*)",
  ],
};
