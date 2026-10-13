"use client";

import { FileQuestion } from "lucide-react";
import Link from "next/link";

import { EmptyState } from "@/components/dashboard/empty-state";
import { Button } from "@/components/ui/button";
import { useAppI18n } from "@/lib/i18n/app-client";

/**
 * A missing analysis. A not-found boundary gets no props and can't wait for
 * the request's language, so it reads the strings the app's root layout
 * provides (AppMessagesProvider).
 */
export default function AnalysisNotFound() {
  const m = useAppI18n().m.analyzer.notFound;
  return (
    <EmptyState
      headingLevel="h1"
      icon={FileQuestion}
      title={m.title}
      description={m.description}
      action={
        <Button asChild variant="outline" className="h-11 px-4">
          <Link href="/dashboard/analyzer">{m.back}</Link>
        </Button>
      }
      className="py-20"
    />
  );
}
