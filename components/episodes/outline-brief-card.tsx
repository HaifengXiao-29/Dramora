import { Info } from "lucide-react";
import Link from "next/link";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { OutlineEpisode } from "@/lib/ai/schemas/story";

type OutlineBriefCardProps = {
  storyId: string;
  episodeNumber: number;
  /** The episode in the story's current outline, or null when it isn't there any more. */
  episode: OutlineEpisode | null;
};

/** The story outline's entry for this episode: the brief every script of it is written from. */
export function OutlineBriefCard({ storyId, episodeNumber, episode }: OutlineBriefCardProps) {
  const outlineHref = `/dashboard/stories/${storyId}#story-episodes`;

  return (
    <section aria-labelledby="episode-brief-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id="episode-brief-heading">Brief for this script</h2>
          </CardTitle>
          <CardDescription>
            {episode
              ? `Episode ${episodeNumber} in the story's current outline. Scripts are written from it, with the story's characters and world.`
              : `Episode ${episodeNumber} isn't in the story's current outline any more.`}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {episode ? (
            <>
              <div className="space-y-1">
                <p className="font-medium break-words">{episode.title}</p>
                <p className="text-sm leading-relaxed break-words text-muted-foreground">{episode.summary}</p>
              </div>
              <dl className="space-y-3">
                {[
                  { label: "Hook", value: episode.hook },
                  { label: "Conflict", value: episode.conflict },
                  { label: "Cliffhanger", value: episode.cliffhanger },
                ].map((item) => (
                  <div key={item.label} className="min-w-0 space-y-1">
                    <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{item.label}</dt>
                    <dd className="text-sm leading-relaxed break-words">{item.value}</dd>
                  </div>
                ))}
              </dl>
            </>
          ) : (
            <p className="flex items-start gap-2 text-sm text-muted-foreground">
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>
                Its script is kept: you can still edit it and regenerate scenes. Rewriting the whole episode needs it
                in the outline.
              </span>
            </p>
          )}
          <Link
            href={outlineHref}
            className="inline-flex min-h-11 items-center rounded-md text-sm font-medium underline underline-offset-4 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none lg:min-h-8"
          >
            View the full outline
          </Link>
        </CardContent>
      </Card>
    </section>
  );
}
