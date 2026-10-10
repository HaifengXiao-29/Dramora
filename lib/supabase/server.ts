import "server-only";

import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

import { sessionUnverified } from "@/lib/auth/session-cookies";
import { isSessionCookie, sessionCookieName } from "@/lib/auth/stored-session";
import { requireSupabaseConfig } from "@/lib/env";
import { authCookieOptions } from "@/lib/supabase/cookies";
import type { Database } from "@/types/database";

/**
 * Supabase client for Server Components, Server Actions and Route Handlers.
 *
 * Acts as the signed-in user (anon key + session cookie), so all queries are
 * subject to Row Level Security. Create a new client per request. Session
 * cookies get the shared attributes from lib/supabase/cookies.ts (HttpOnly,
 * Secure in production), the same as the proxy's.
 *
 * When the request proxy passed this request on without verifying its
 * session (lib/supabase/proxy.ts: a cookie that isn't a session, over this
 * client's refresh budget, or past the deadline), auth-js doesn't see that
 * session and the client works signed out: just creating a client loads the
 * stored session, and refreshes it when it is about to expire — the call the
 * proxy held back. The cookies stay in the browser until a session is
 * written here (sign-in, sign-up, an auth link); that write also deletes
 * every one of them it doesn't overwrite, so no stale chunk of the old
 * session survives next to the new one. Sign-out paths delete them directly
 * (lib/auth/session-cookies.ts).
 */
export async function createClient() {
  const { url, anonKey } = requireSupabaseConfig();
  const cookieStore = await cookies();
  const sessionCookie = sessionCookieName(url);
  // The session cookies this request came with, while auth-js mustn't see them.
  const hidden = new Set(
    (await sessionUnverified())
      ? cookieStore
          .getAll()
          .map(({ name }) => name)
          .filter((name) => isSessionCookie(name, sessionCookie))
      : [],
  );

  return createServerClient<Database>(url, anonKey, {
    cookieOptions: authCookieOptions(),
    cookies: {
      getAll() {
        const all = cookieStore.getAll();
        return hidden.size > 0 ? all.filter(({ name }) => !hidden.has(name)) : all;
      },
      setAll(cookiesToSet) {
        const writes = [...cookiesToSet];
        const replacesSession = hidden.size > 0 && cookiesToSet.some(({ name }) => isSessionCookie(name, sessionCookie));
        if (replacesSession) {
          // A new session (or its removal): the hidden cookies it doesn't overwrite go.
          const written = new Set(cookiesToSet.map(({ name }) => name));
          for (const name of hidden) {
            if (!written.has(name)) writes.push({ name, value: "", options: { ...authCookieOptions(), maxAge: 0 } });
          }
        }
        try {
          writes.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options),
          );
          if (replacesSession) hidden.clear();
        } catch {
          // Called from a Server Component, where cookies are read-only.
          // Safe to ignore: proxy.ts refreshes the session on every request.
        }
      },
    },
  });
}
