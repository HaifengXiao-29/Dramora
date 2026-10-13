import { PenLine } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { StoryDetail } from "@/lib/db/stories";
import { EN_APP, episodeLengthDisplay, genreDisplay, platformDisplay, type AppI18n } from "@/lib/i18n/app";
import { formatNumber, t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";

const LINK_CLASS =
  "rounded-sm font-medium underline underline-offset-4 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

type StoryBriefCardProps = {
  story: StoryDetail;
  project: { id: string; name: string } | null;
  inspiration: { id: string; title: string } | null;
  i18n?: AppI18n;
};

/** What the user asked for — their own, editable input (as opposed to the generated story). */
export function StoryBriefCard({ story, project, inspiration, i18n = EN_APP }: StoryBriefCardProps) {
  const m = i18n.m.stories.briefCard;
  const notSpecified = <span className="text-muted-foreground">{m.notSpecified}</span>;
  const length = episodeLengthDisplay(story.episodeLengthSeconds, i18n);
  const rows: { key: string; label: string; value: React.ReactNode }[] = [
    { key: "genre", label: m.genre, value: genreDisplay(story.genre, i18n) ?? notSpecified },
    { key: "tone", label: m.tone, value: story.tone ?? notSpecified },
    { key: "audience", label: m.audience, value: story.targetAudience ?? notSpecified },
    { key: "platform", label: m.platform, value: platformDisplay(story.platform, i18n) ?? notSpecified },
    {
      key: "format",
      label: m.format,
      value: t(m.formatValue, {
        count: formatNumber(story.episodeCount, i18n.locale),
        // "about 1½ minutes each": English lower-cases the length's label mid-sentence.
        length: i18n.locale === "en" ? length.toLowerCase() : length,
      }),
    },
    {
      key: "project",
      label: m.project,
      value: project ? (
        <Link href={`/dashboard/projects/${project.id}`} className={LINK_CLASS}>
          {project.name}
        </Link>
      ) : (
        <span className="text-muted-foreground">{m.none}</span>
      ),
    },
    {
      key: "inspiration",
      label: m.inspiration,
      value: inspiration ? (
        <Link href={`/dashboard/analyzer/${inspiration.id}`} className={LINK_CLASS}>
          {rich(m.inspirationLink, {
            sr: (text) => <span className="sr-only">{text}</span>,
            title: () => inspiration.title,
          })}
        </Link>
      ) : (
        <span className="text-muted-foreground">{m.none}</span>
      ),
    },
  ];

  return (
    <section aria-labelledby="story-brief-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>
              <h2 id="story-brief-heading">{m.heading}</h2>
            </CardTitle>
            <Badge variant="outline">
              <PenLine aria-hidden="true" />
              {m.editable}
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">{m.description}</p>
        </CardHeader>
        <CardContent>
          <dl className="space-y-4 text-sm">
            <div className="min-w-0 space-y-1">
              <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{m.workingTitle}</dt>
              <dd className="font-medium break-words">{story.title}</dd>
            </div>
            <div className="min-w-0 space-y-1">
              <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{m.premise}</dt>
              <dd>
                <div
                  tabIndex={0}
                  role="region"
                  aria-label={m.premise}
                  className="max-h-60 overflow-y-auto rounded-md bg-muted/40 p-3 leading-relaxed break-words whitespace-pre-wrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  {story.premise}
                </div>
              </dd>
            </div>
            {rows.map((row) => (
              <div key={row.key} className="flex min-w-0 justify-between gap-4">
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
