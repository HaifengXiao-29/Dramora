import { BookOpen, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/dashboard/empty-state";
import { PageHeader } from "@/components/dashboard/page-header";
import { StoryList } from "@/components/stories/story-list";
import { Button } from "@/components/ui/button";
import { requireUser } from "@/lib/auth/session";
import { episodeOperationCost } from "@/lib/config/episodes";
import { getProjects } from "@/lib/db/projects";
import { listStories } from "@/lib/db/stories";
import { creditsLabel } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";
import { getAppI18n } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";
import { logger } from "@/lib/logger";
import { getStoryService } from "@/lib/stories/service";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = getAppI18n(await getRequestLocale());
  return { title: m.stories.listPage.title };
}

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
  const i18n = getAppI18n(await getRequestLocale());
  const m = i18n.m.stories.listPage;
  // Where episode scripts are written (the Episode Generator starts from a story's outline).
  const scriptCost = creditsLabel(episodeOperationCost("episode"), i18n);
  await settleInterrupted(user.id);

  const [firstPage, projects] = await Promise.all([loadFirstPage(), getProjects()]);
  const projectNames: Record<string, string> = Object.fromEntries(projects.map((p) => [p.id, p.name]));
  const hasStories = Boolean(firstPage && firstPage.items.length > 0);

  const newStoryButton = (
    <Button asChild className="h-11 px-4 lg:h-8 lg:px-2.5">
      <Link href="/dashboard/stories/new">
        <Plus aria-hidden="true" />
        {m.newStory}
      </Link>
    </Button>
  );

  return (
    <div className="space-y-8">
      <PageHeader
        title={m.title}
        description={t(m.description, { scriptCost })}
        actions={hasStories ? newStoryButton : null}
      />

      {!firstPage ? (
        <p className="text-sm text-muted-foreground" role="alert">
          {m.loadFailed}
        </p>
      ) : !hasStories ? (
        <EmptyState
          icon={BookOpen}
          title={m.emptyTitle}
          description={t(m.emptyDescription, { scriptCost })}
          action={newStoryButton}
          className="py-20"
        />
      ) : (
        <section aria-labelledby="stories-list-heading">
          <h2 id="stories-list-heading" className="sr-only">
            {m.listHeading}
          </h2>
          <StoryList initialPage={firstPage} projectNames={projectNames} />
        </section>
      )}
    </div>
  );
}
