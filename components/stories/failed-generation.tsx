import { CircleAlert } from "lucide-react";

import { GenerateDialog } from "@/components/stories/generate-dialog";
import { generatingLabel, generationCreditOutcome, retryCopy } from "@/components/stories/labels";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { StoryVersionSummary } from "@/lib/db/stories";
import { describeStoryFailure } from "@/lib/stories/errors";

/**
 * The story's latest generation attempt failed (and nothing has changed since).
 * With `retryCost`, it offers "Try again": the same generation (operation and
 * target) as a new paid run, prefilled with the failed attempt's direction.
 * The dialog shows the cost and is disabled for the page's usual reasons (no
 * AI provider, a generation running, not enough credits).
 */
export function FailedGeneration({
  version,
  characterNames,
  hasOutline,
  episodeCount,
  retryCost = null,
}: {
  version: StoryVersionSummary;
  characterNames: readonly string[];
  /** The current version has an episode outline (regenerating the story starts a new one). */
  hasOutline: boolean;
  /** Episodes the brief asks for (an outline's size and cost). */
  episodeCount: number;
  /** Server-decided cost of trying again, or null when it can't be retried from here. */
  retryCost?: number | null;
}) {
  const credits = generationCreditOutcome(version);
  const attempted = generatingLabel(version, characterNames);
  const copy = retryCopy(version, characterNames, { hasOutline, episodeCount });
  return (
    // Not role="alert": it describes the page as loaded; the page's status line announces it.
    <Alert role="note" className="border-destructive/30">
      <CircleAlert className="text-destructive" />
      <AlertTitle>The last generation didn&apos;t complete</AlertTitle>
      <AlertDescription>
        <p>
          {/* What was attempted ("Rewriting Victor Shen"), not a completed-version label. */}
          {attempted}: {describeStoryFailure(version.errorCode)} {credits.description} Your story is unchanged — you
          can try again.
        </p>
        {retryCost !== null ? (
          <div className="mt-3">
            <GenerateDialog
              instance="retry"
              fresh
              icon="retry"
              operation={version.kind}
              target={version.target ?? undefined}
              cost={retryCost}
              title={copy.title}
              description={copy.description}
              // The only "Try again" on the page, inside the alert that names the attempt.
              triggerLabel="Try again"
              confirmLabel={copy.confirmLabel}
              directionPlaceholder={copy.directionPlaceholder}
              initialDirection={version.direction}
              size="sm"
              className="w-full justify-center sm:w-auto"
            />
          </div>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
