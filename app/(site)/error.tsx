"use client";

import Link from "next/link";

import { Button } from "@/components/ui/button";
import { useClientMessages, useLocale } from "@/lib/i18n/client";
import { localizedPath } from "@/lib/i18n/config";
import { rich } from "@/lib/i18n/rich";

/**
 * Error boundary for public pages. Shows friendly copy and the error
 * reference (digest) only — never the message or stack trace; the details are
 * in the server log line with the same digest (instrumentation.ts).
 *
 * Also the Chinese site's (app/(site-zh)/error.tsx): the copy comes from the
 * root layout's MessagesProvider (client.ts `site.error`) and the home link
 * goes to the page's language.
 */
export default function RootError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  const m = useClientMessages().site.error;
  const locale = useLocale();

  return (
    <main
      id="main"
      className="flex flex-1 flex-col items-center justify-center gap-6 px-4 py-24 text-center"
    >
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">{m.title}</h1>
        <p className="text-muted-foreground">{m.message}</p>
        {error.digest ? (
          <p className="text-xs text-muted-foreground">
            {/* The digest goes in as a node, never through the template. */}
            {rich(m.reference, { ref: () => <span className="font-mono">{error.digest}</span> })}
          </p>
        ) : null}
      </div>
      <div className="flex gap-2">
        <Button onClick={() => retry()}>{m.retry}</Button>
        <Button asChild variant="outline">
          <Link href={localizedPath(locale, "/")}>{m.home}</Link>
        </Button>
      </div>
    </main>
  );
}
