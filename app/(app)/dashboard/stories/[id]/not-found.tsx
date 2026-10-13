"use client";

import { FileQuestion } from "lucide-react";
import Link from "next/link";

import { EmptyState } from "@/components/dashboard/empty-state";
import { Button } from "@/components/ui/button";
import { useAppI18n } from "@/lib/i18n/app-client";

/** A story that isn't there or isn't the user's (a client component: it reads the app's strings from the root layout). */
export default function StoryNotFound() {
  const m = useAppI18n().m.stories.notFound;
  return (
    <EmptyState
      headingLevel="h1"
      icon={FileQuestion}
      title={m.title}
      description={m.description}
      action={
        <Button asChild variant="outline" className="h-11 px-4">
          <Link href="/dashboard/stories">{m.back}</Link>
        </Button>
      }
      className="py-20"
    />
  );
}
