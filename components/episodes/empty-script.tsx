import { CircleAlert, Clapperboard, Coins } from "lucide-react";
import Link from "next/link";

import { GenerateEpisodeDialog } from "@/components/episodes/generate-episode-dialog";
import { creditsLabel, EPISODE_INCLUDES } from "@/components/episodes/labels";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatCredits } from "@/lib/config/credits";

type EmptyScriptProps = {
  episodeNumber: number;
  /** Server-decided cost of writing the script (display only). */
  cost: number;
  /** Current balance, or null when it couldn't be read (the server still checks). */
  balance: number | null;
  /** Why nothing can be written right now (no AI provider, not in the outline), or null. */
  blockedReason: string | null;
};

/** No script yet: what the user gets, what it costs, and the (paid) step to write it. */
export function EmptyScript({ episodeNumber, cost, balance, blockedReason }: EmptyScriptProps) {
  const insufficient = balance !== null && balance < cost;

  return (
    <section aria-labelledby="episode-script-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <div className="mb-2 flex size-10 items-center justify-center rounded-full bg-brand/10 text-brand dark:bg-brand/20">
            <Clapperboard className="size-5" aria-hidden="true" />
          </div>
          <CardTitle>
            <h2 id="episode-script-heading" className="text-lg font-semibold">
              No script yet
            </h2>
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            Turn episode {episodeNumber}&apos;s outline into a production-ready screenplay for short vertical drama,
            written with the story&apos;s characters and world.
          </p>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="rounded-lg border bg-muted/40 p-4 text-sm">
            <p className="font-medium">What you get</p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
              {EPISODE_INCLUDES.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            <p className="mt-3 text-muted-foreground">
              You can then edit the script for free, regenerate single scenes, and copy or download it.
            </p>
          </div>

          <div className="space-y-3">
            <GenerateEpisodeDialog
              operation="episode"
              cost={cost}
              title={`Write episode ${episodeNumber}'s script`}
              description="Writes the screenplay and its production breakdown from the story and this episode's outline."
              includes={EPISODE_INCLUDES}
              disabledReason={blockedReason}
              triggerLabel="Write script"
              confirmLabel="Write script"
              directionPlaceholder="e.g. Open on the wedding toast, and keep the dialogue sharp and short"
              variant="default"
              className="w-full sm:w-auto"
            />
            <p className="flex items-start gap-2 text-sm text-muted-foreground">
              <Coins className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>
                Costs <span className="font-medium text-foreground">{creditsLabel(cost)}</span>
                {" · "}
                {balance === null ? (
                  "Balance unavailable"
                ) : (
                  <>
                    You have{" "}
                    <span className={insufficient ? "font-medium text-destructive" : "font-medium text-foreground"}>
                      {formatCredits(balance)} {balance === 1 ? "credit" : "credits"}
                    </span>
                  </>
                )}
              </span>
            </p>
            {blockedReason ? (
              <p className="flex items-start gap-2 text-sm text-muted-foreground" role="note">
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>{blockedReason}</span>
              </p>
            ) : insufficient ? (
              <p className="flex items-start gap-2 text-sm text-muted-foreground" role="note">
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>
                  Not enough credits to write this script. Add credits with a plan to continue —{" "}
                  <Link
                    href="/dashboard/billing"
                    className="rounded-sm font-medium text-foreground underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                  >
                    view plans
                  </Link>
                  .
                </span>
              </p>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </section>
  );
}
