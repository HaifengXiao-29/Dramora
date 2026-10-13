import { CircleAlert } from "lucide-react";

import { GenerateDialog } from "@/components/stories/generate-dialog";
import { generatingLabel, generationCreditOutcome, retryCopy } from "@/components/stories/labels";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { StoryVersionSummary } from "@/lib/db/stories";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";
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
  i18n = EN_APP,
}: {
  version: StoryVersionSummary;
  characterNames: readonly string[];
  /** The current version has an episode outline (regenerating the story starts a new one). */
  hasOutline: boolean;
  /** Episodes the brief asks for (an outline's size and cost). */
  episodeCount: number;
  /** Server-decided cost of trying again, or null when it can't be retried from here. */
  retryCost?: number | null;
  i18n?: AppI18n;
}) {
  const m = i18n.m.stories.failed;
  const credits = generationCreditOutcome(version, i18n);
  const attempted = generatingLabel(version, characterNames, i18n);
  const copy = retryCopy(version, characterNames, { hasOutline, episodeCount }, i18n);
  return (
    // Not role="alert": it describes the page as loaded; the page's status line announces it.
    <Alert role="note" className="border-destructive/30">
      <CircleAlert className="text-destructive" />
      <AlertTitle>{m.title}</AlertTitle>
      <AlertDescription>
        <p>
          {/* What was attempted ("Rewriting Victor Shen"), not a completed-version label. */}
          {t(m.body, { attempted, failure: describeStoryFailure(version.errorCode), outcome: credits.description })}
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
              triggerLabel={i18n.m.stories.actions.tryAgain}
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
