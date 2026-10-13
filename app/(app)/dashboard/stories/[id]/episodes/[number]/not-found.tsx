"use client";

import { FileQuestion } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";

import { EmptyState } from "@/components/dashboard/empty-state";
import { Button } from "@/components/ui/button";
import { useAppI18n } from "@/lib/i18n/app-client";

/** Unknown episode number, an episode that isn't in the story's outline, or a story that isn't the user's. */
export default function EpisodeNotFound() {
  const params = useParams<{ id?: string }>();
  const storyId = typeof params?.id === "string" ? params.id : null;
  const copy = useAppI18n().m.episodes.notFound;

  return (
    <EmptyState
      headingLevel="h1"
      icon={FileQuestion}
      title={copy.title}
      description={copy.description}
      action={
        <Button asChild variant="outline" className="h-11 px-4">
          <Link href={storyId ? `/dashboard/stories/${encodeURIComponent(storyId)}` : "/dashboard/stories"}>
            {storyId ? copy.backToStory : copy.backToStories}
          </Link>
        </Button>
      }
      className="py-20"
    />
  );
}
