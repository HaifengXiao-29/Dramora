"use client";

import { FileQuestion } from "lucide-react";
import Link from "next/link";

import { EmptyState } from "@/components/dashboard/empty-state";
import { Button } from "@/components/ui/button";
import { useAppI18n } from "@/lib/i18n/app-client";

/**
 * A client component so it can read the page's language from the app's
 * strings (AppMessagesProvider in the root layout): a not-found boundary gets
 * no props, and it renders without awaiting anything.
 */
export default function ProjectNotFound() {
  const { m } = useAppI18n();
  const copy = m.projects.notFound;

  return (
    <EmptyState
      headingLevel="h1"
      icon={FileQuestion}
      title={copy.title}
      description={copy.description}
      action={
        <Button asChild variant="outline">
          <Link href="/dashboard/projects">{copy.back}</Link>
        </Button>
      }
      className="py-20"
    />
  );
}
