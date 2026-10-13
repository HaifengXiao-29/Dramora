import { BookOpen, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/dashboard/empty-state";
import { PageHeader } from "@/components/dashboard/page-header";
import { creditsLabel } from "@/components/stories/labels";
import { StoryList } from "@/components/stories/story-list";
import { Button } from "@/components/ui/button";
import { requireUser } from "@/lib/auth/session";
import { episodeOperationCost } from "@/lib/config/episodes";
import { getProjects } from "@/lib/db/projects";
import { listStories } from "@/lib/db/stories";
import { logger } from "@/lib/logger";
import { getStoryService } from "@/lib/stories/service";

export const metadata: Metadata = {
  title: "Stories",
};

/** Where episode scripts are written (the Episode Generator starts from a story's outline). */
const SCRIPT_COST = creditsLabel(episodeOperationCost("episode"));

async function settleInterrupted(userId: string) {
  // Fails and refunds generations that were interrupted mid-run, so balances
  // and stories are accurate. Idempotent; never blocks the page.
  try {
    await getStoryService().settleUnfinished(userId);
  } catch (error) {
    logger.error("stories.list_settle_failed", { userId, error });
  }
}

async function loadFirstPage() {
  try {
    return await listStories();
  } catch (error) {
    logger.error("stories.list_page_failed", { error });
    return null;
  }
}

export default async function StoriesPage() {
  const { user } = await requireUser();
  await settleInterrupted(user.id);

  const [firstPage, projects] = await Promise.all([loadFirstPage(), getProjects()]);
  const projectNames: Record<string, string> = Object.fromEntries(projects.map((p) => [p.id, p.name]));
  const hasStories = Boolean(firstPage && firstPage.items.length > 0);

  const newStoryButton = (
    <Button asChild className="h-11 px-4 lg:h-8 lg:px-2.5">
      <Link href="/dashboard/stories/new">
        <Plus aria-hidden="true" />
        New story
      </Link>
    </Button>
  );

  return (
    <div className="space-y-8">
      <PageHeader
        title="Stories"
        description={`Turn an idea into a structured short-drama series: overview, characters, world, season arc and episode outline. Episode scripts are written from a story's outline — open a story and pick an episode (${SCRIPT_COST} each).`}
        actions={hasStories ? newStoryButton : null}
      />

      {!firstPage ? (
        <p className="text-sm text-muted-foreground" role="alert">
          We couldn&apos;t load your stories. Please refresh to try again.
        </p>
      ) : !hasStories ? (
        <EmptyState
          icon={BookOpen}
          title="No stories yet"
          description={`Start from a premise — or one of your analyses — and generate a story you can refine part by part. Then outline its episodes and write each episode's script from the outline (${SCRIPT_COST} each).`}
          action={newStoryButton}
          className="py-20"
        />
      ) : (
        <section aria-labelledby="stories-list-heading">
          <h2 id="stories-list-heading" className="sr-only">
            Your stories
          </h2>
          <StoryList initialPage={firstPage} projectNames={projectNames} />
        </section>
      )}
    </div>
  );
}
