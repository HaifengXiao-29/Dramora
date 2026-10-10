import { CircleAlert } from "lucide-react";

import { CreditTopUpHint } from "@/components/credits/credit-top-up-hint";
import { GenerateEpisodeDialog } from "@/components/episodes/generate-episode-dialog";
import {
  creditsLabel,
  episodeCreditOutcome,
  episodeDialogCopy,
  episodeWorkingLabel,
  sceneDialogCopy,
} from "@/components/episodes/labels";
import type { FailedChangeRetry } from "@/components/episodes/retry";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import type { EpisodeVersionSummary } from "@/lib/db/episodes";
import { describeEpisodeFailure } from "@/lib/episodes/errors";

export type { FailedChangeRetry };

type FailedChangeProps = {
  version: EpisodeVersionSummary;
  hasScript: boolean;
  episodeNumber: number;
  /** null: nothing to offer (e.g. an attempt without a scene number, or an earlier version on screen) — see failedChangeRetry(). */
  retry: FailedChangeRetry | null;
  /** Current balance, or null when it couldn't be read (the server still checks). */
  balance: number | null;
  /** How this user can get more credits (decided on the server). */
  creditPath: CreditTopUpPath;
  /** Why nothing can be generated right now (no AI provider), or null. */
  blockedReason: string | null;
};

/**
 * The episode's latest AI script change failed (and nothing has changed
 * since). "Try again" opens the same dialog as the original change — same
 * operation and scene, prefilled with the failed attempt's direction — and
 * submits it as a new paid request (a fresh request id, the normal cost).
 */
export function FailedChange({
  version,
  hasScript,
  episodeNumber,
  retry,
  balance,
  creditPath,
  blockedReason,
}: FailedChangeProps) {
  const credits = episodeCreditOutcome(version);
  const operation = version.kind === "edit" ? null : version.kind;
  const target = operation && operation !== "episode" ? version.target : null;
  // A scene change is retried on the same scene (failed edits are reported by the editor instead).
  const copy =
    !retry || !operation
      ? null
      : operation === "episode"
        ? episodeDialogCopy(episodeNumber, hasScript)
        : target !== null
          ? sceneDialogCopy(operation, target)
          : null;
  const insufficient = retry !== null && balance !== null && balance < retry.cost;
  const reasonId = `retry-${version.id}-reason`;
  const reason =
    blockedReason ??
    retry?.disabledReason ??
    (insufficient && retry ? (
      <>
        Trying again costs {creditsLabel(retry.cost)} and you have {creditsLabel(balance ?? 0)}.{" "}
        <CreditTopUpHint path={creditPath} />
      </>
    ) : null);

  return (
    // Not role="alert": it describes the page as loaded; the page's status line announces it.
    <Alert role="note" className="border-destructive/30">
      <CircleAlert className="text-destructive" />
      <AlertTitle>The last change didn&apos;t complete</AlertTitle>
      <AlertDescription>
        <p>
          {/* What was attempted ("Regenerating scene 4"), not a completed-version label. */}
          {episodeWorkingLabel(version)}: {describeEpisodeFailure(version.errorCode)} {credits.description}{" "}
          {hasScript ? "Your script is unchanged — you can try again." : "You can try again."}
        </p>
        {copy && retry && operation ? (
          <div className="mt-3 space-y-2">
            <GenerateEpisodeDialog
              operation={operation}
              target={target ?? undefined}
              // Its own dialog: the scene's (or episode's) button keeps its own unsent direction.
              dialogKey={`retry:${operation}:${target ?? ""}`}
              initialDirection={version.direction ?? ""}
              cost={retry.cost}
              {...copy}
              warning={retry.warning}
              disabledReason={retry.disabledReason}
              describedBy={reason ? reasonId : undefined}
              triggerLabel="Try again"
              triggerContext={`(${episodeWorkingLabel(version).toLowerCase()})`}
              className="w-full sm:w-auto"
            />
            {reason ? (
              <p id={reasonId} className="text-sm text-muted-foreground">
                {reason}
              </p>
            ) : null}
          </div>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
