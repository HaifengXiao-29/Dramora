import { FileText, Loader2 } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTime } from "@/lib/format";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";

/** An episode of the story with a script (or one being written). */
export type ListedEpisodeScript = {
  episodeNumber: number;
  /** From the outline shown, when the episode is in it. */
  title: string | null;
  hasScript: boolean;
  processing: boolean;
  updatedAt: string;
};

/** Why these scripts are listed here rather than reached from the outline's rows. */
export type EpisodeScriptListReason = "no-outline" | "not-in-outline" | "read-only" | "unreadable";

/**
 * Episode scripts the outline on screen doesn't reach — the current version
 * has no outline (e.g. after regenerating the story), the outline no longer
 * has those episodes, or an earlier version is shown read-only — so every
 * script stays one click away. Rendered by the story page (data from the
 * user's RLS client, lib/db/episodes.ts).
 */
export function EpisodeScriptList({
  storyId,
  scripts,
  reason,
  i18n = EN_APP,
}: {
  storyId: string;
  scripts: readonly ListedEpisodeScript[];
  reason: EpisodeScriptListReason;
  i18n?: AppI18n;
}) {
  if (scripts.length === 0) return null;
  const m = i18n.m.stories.scripts;
  return (
    <section aria-labelledby="story-episode-scripts-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <CardTitle>
            <h2 id="story-episode-scripts-heading" className="text-base font-semibold">
              {m.heading}
            </h2>
          </CardTitle>
          <CardDescription>{m.descriptions[reason]}</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="-mx-2 divide-y" aria-label={m.heading}>
            {scripts.map((script) => (
              <li key={script.episodeNumber}>
                <Link
                  href={`/dashboard/stories/${storyId}/episodes/${script.episodeNumber}`}
                  className="flex min-h-11 items-center justify-between gap-4 rounded-md px-2 py-2.5 hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                >
                  <span className="min-w-0">
                    <span className="block text-sm font-medium break-words">
                      {script.title
                        ? t(m.episodeTitled, { number: script.episodeNumber, title: script.title })
                        : t(m.episode, { number: script.episodeNumber })}
                    </span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {rich(
                        m.updated,
                        { time: (date) => <time dateTime={script.updatedAt}>{date}</time> },
                        { date: formatDateTime(script.updatedAt, i18n.locale) },
                      )}
                    </span>
                  </span>
                  <Badge variant={script.processing ? "outline" : "secondary"} className="shrink-0">
                    {script.processing ? (
                      <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                    ) : (
                      <FileText aria-hidden="true" />
                    )}
                    {script.processing ? m.writingScript : m.script}
                  </Badge>
                </Link>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </section>
  );
}

/**
 * The scripts the outline shown doesn't link to: all of them unless the
 * current version's outline is shown editable, then the ones not in it.
 */
export function scriptsOutsideOutline(
  scripts: readonly Omit<ListedEpisodeScript, "title">[],
  shown: {
    /** The shown version's content was readable. */
    readable: boolean;
    /** Episode number → title of the shown version's outline, or null without one. */
    outlineTitles: ReadonlyMap<number, string> | null;
    /** The current version is shown (its outline rows link to scripts). */
    editable: boolean;
  },
): { scripts: ListedEpisodeScript[]; reason: EpisodeScriptListReason } {
  const titled = scripts
    .filter((script) => script.hasScript || script.processing)
    .map((script) => ({ ...script, title: shown.outlineTitles?.get(script.episodeNumber) ?? null }))
    .sort((a, b) => a.episodeNumber - b.episodeNumber);
  if (!shown.editable) return { scripts: titled, reason: "read-only" };
  if (!shown.readable) return { scripts: titled, reason: "unreadable" };
  if (!shown.outlineTitles) return { scripts: titled, reason: "no-outline" };
  return {
    scripts: titled.filter((script) => !shown.outlineTitles?.has(script.episodeNumber)),
    reason: "not-in-outline",
  };
}
