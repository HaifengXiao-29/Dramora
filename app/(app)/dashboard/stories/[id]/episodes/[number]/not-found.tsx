"use client";

import { FileQuestion } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";

import { EmptyState } from "@/components/dashboard/empty-state";
import { Button } from "@/components/ui/button";

/** Unknown episode number, an episode that isn't in the story's outline, or a story that isn't the user's. */
export default function EpisodeNotFound() {
  const params = useParams<{ id?: string }>();
  const storyId = typeof params?.id === "string" ? params.id : null;

  return (
    <EmptyState
      headingLevel="h1"
      icon={FileQuestion}
      title="Episode not found"
      description="It isn't in the story's current episode outline, or the story isn't available to you."
      action={
        <Button asChild variant="outline" className="h-11 px-4">
          <Link href={storyId ? `/dashboard/stories/${encodeURIComponent(storyId)}` : "/dashboard/stories"}>
            {storyId ? "Back to the story" : "Back to Stories"}
          </Link>
        </Button>
      }
      className="py-20"
    />
  );
}
