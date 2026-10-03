import { PenLine } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { episodeLengthLabel, platformLabel } from "@/lib/config/stories";
import type { StoryDetail } from "@/lib/db/stories";
import { genreLabel } from "@/lib/projects/constants";

const LINK_CLASS =
  "rounded-sm font-medium underline underline-offset-4 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

type StoryBriefCardProps = {
  story: StoryDetail;
  project: { id: string; name: string } | null;
  inspiration: { id: string; title: string } | null;
};

/** What the user asked for — their own, editable input (as opposed to the generated story). */
export function StoryBriefCard({ story, project, inspiration }: StoryBriefCardProps) {
  const notSpecified = <span className="text-muted-foreground">Not specified</span>;
  const rows: { label: string; value: React.ReactNode }[] = [
    { label: "Genre", value: genreLabel(story.genre) ?? notSpecified },
    { label: "Tone", value: story.tone ?? notSpecified },
    { label: "Target audience", value: story.targetAudience ?? notSpecified },
    { label: "Platform", value: platformLabel(story.platform) ?? notSpecified },
    {
      label: "Format",
      value: `${story.episodeCount} episodes · ${episodeLengthLabel(story.episodeLengthSeconds).toLowerCase()} each`,
    },
    {
      label: "Project",
      value: project ? (
        <Link href={`/dashboard/projects/${project.id}`} className={LINK_CLASS}>
          {project.name}
        </Link>
      ) : (
        <span className="text-muted-foreground">None</span>
      ),
    },
    {
      label: "Inspiration",
      value: inspiration ? (
        <Link href={`/dashboard/analyzer/${inspiration.id}`} className={LINK_CLASS}>
          <span className="sr-only">Analysis: </span>
          {inspiration.title}
        </Link>
      ) : (
        <span className="text-muted-foreground">None</span>
      ),
    },
  ];

  return (
    <section aria-labelledby="story-brief-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>
              <h2 id="story-brief-heading">Your brief</h2>
            </CardTitle>
            <Badge variant="outline">
              <PenLine aria-hidden="true" />
              Editable
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            What you asked for. It guides the next generation — use Edit brief to change it. Editing is free and
            doesn&apos;t change what&apos;s already generated.
          </p>
        </CardHeader>
        <CardContent>
          <dl className="space-y-4 text-sm">
            <div className="min-w-0 space-y-1">
              <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Working title</dt>
              <dd className="font-medium break-words">{story.title}</dd>
            </div>
            <div className="min-w-0 space-y-1">
              <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Premise</dt>
              <dd>
                <div
                  tabIndex={0}
                  role="region"
                  aria-label="Premise"
                  className="max-h-60 overflow-y-auto rounded-md bg-muted/40 p-3 leading-relaxed break-words whitespace-pre-wrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  {story.premise}
                </div>
              </dd>
            </div>
            {rows.map((row) => (
              <div key={row.label} className="flex min-w-0 justify-between gap-4">
                <dt className="shrink-0 text-muted-foreground">{row.label}</dt>
                <dd className="min-w-0 text-right break-words">{row.value}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
    </section>
  );
}
