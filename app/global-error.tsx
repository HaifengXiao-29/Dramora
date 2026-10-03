"use client";

import Link from "next/link";

import { Button } from "@/components/ui/button";
import { brand } from "@/lib/config/brand";

import "./globals.css";

/**
 * Last-resort error boundary (errors in the root layout). Replaces the whole
 * document, so it renders its own <html> and <body>. Shows friendly copy and
 * the error reference (digest) only — never the message or stack trace; the
 * details are in the server log line with the same digest (instrumentation.ts).
 */
export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <html lang="en">
      <body className="flex min-h-svh flex-col bg-background font-sans text-foreground antialiased">
        <title>{`Something went wrong · ${brand.productName}`}</title>
        <main
          id="main"
          className="flex flex-1 flex-col items-center justify-center gap-6 px-4 py-24 text-center"
        >
          <div className="space-y-2">
            <p className="text-sm font-medium text-muted-foreground">{brand.productName}</p>
            <h1 className="text-2xl font-semibold tracking-tight">Something went wrong</h1>
            <p className="text-muted-foreground">
              We couldn&apos;t load this page. Please try again. If the problem continues, come back a little later.
            </p>
            {error.digest ? (
              <p className="text-xs text-muted-foreground">
                Reference: <span className="font-mono">{error.digest}</span>
              </p>
            ) : null}
          </div>
          <div className="flex gap-2">
            <Button onClick={() => retry()}>Try again</Button>
            <Button asChild variant="outline">
              <Link href="/">Go home</Link>
            </Button>
          </div>
        </main>
      </body>
    </html>
  );
}
