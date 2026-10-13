import { Info } from "lucide-react";
import Link from "next/link";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { OutlineEpisode } from "@/lib/ai/schemas/story";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";

type OutlineBriefCardProps = {
  storyId: string;
  episodeNumber: number;
  /** The episode in the story's current outline, or null when it isn't there any more. */
  episode: OutlineEpisode | null;
  /** The app's strings in the page's language (English by default). */
  i18n?: AppI18n;
};

/** The story outline's entry for this episode: the brief every script of it is written from. */
export function OutlineBriefCard({ storyId, episodeNumber, episode, i18n = EN_APP }: OutlineBriefCardProps) {
  const copy = i18n.m.episodes.outlineBrief;
  const outlineHref = `/dashboard/stories/${storyId}#story-episodes`;

  return (
    <section aria-labelledby="episode-brief-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id="episode-brief-heading">{copy.heading}</h2>
          </CardTitle>
          <CardDescription>{t(episode ? copy.inOutline : copy.notInOutline, { number: episodeNumber })}</CardDescription>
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
                  { key: "hook", label: copy.hook, value: episode.hook },
                  { key: "conflict", label: copy.conflict, value: episode.conflict },
                  { key: "cliffhanger", label: copy.cliffhanger, value: episode.cliffhanger },
                ].map((item) => (
                  <div key={item.key} className="min-w-0 space-y-1">
                    <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{item.label}</dt>
                    <dd className="text-sm leading-relaxed break-words">{item.value}</dd>
                  </div>
                ))}
              </dl>
            </>
          ) : (
            <p className="flex items-start gap-2 text-sm text-muted-foreground">
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{copy.kept}</span>
            </p>
          )}
          <Link
            href={outlineHref}
            className="inline-flex min-h-11 items-center rounded-md text-sm font-medium underline underline-offset-4 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none lg:min-h-8"
          >
            {copy.viewOutline}
          </Link>
        </CardContent>
      </Card>
    </section>
  );
}
