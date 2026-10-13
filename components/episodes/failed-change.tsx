import { CircleAlert } from "lucide-react";

import { CreditTopUpHint } from "@/components/credits/credit-top-up-hint";
import { GenerateEpisodeDialog } from "@/components/episodes/generate-episode-dialog";
import { episodeCreditOutcome, episodeDialogCopy, episodeWorkingLabel, sceneDialogCopy } from "@/components/episodes/labels";
import type { FailedChangeRetry } from "@/components/episodes/retry";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import type { EpisodeVersionSummary } from "@/lib/db/episodes";
import { describeEpisodeFailure } from "@/lib/episodes/errors";
import { creditsLabel, EN_APP, type AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";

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
  /** The app's strings in the page's language (English by default). */
  i18n?: AppI18n;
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
  i18n = EN_APP,
}: FailedChangeProps) {
  const text = i18n.m.episodes.failedChange;
  const credits = episodeCreditOutcome(version, i18n);
  const working = episodeWorkingLabel(version, i18n);
  const operation = version.kind === "edit" ? null : version.kind;
  const target = operation && operation !== "episode" ? version.target : null;
  // A scene change is retried on the same scene (failed edits are reported by the editor instead).
  const copy =
    !retry || !operation
      ? null
      : operation === "episode"
        ? episodeDialogCopy(episodeNumber, hasScript, i18n)
        : target !== null
          ? sceneDialogCopy(operation, target, i18n)
          : null;
  const insufficient = retry !== null && balance !== null && balance < retry.cost;
  const reasonId = `retry-${version.id}-reason`;
  const reason =
    blockedReason ??
    retry?.disabledReason ??
    (insufficient && retry
      ? rich(
          text.insufficient,
          { hint: () => <CreditTopUpHint path={creditPath} i18n={i18n} /> },
          { cost: creditsLabel(retry.cost, i18n), balance: creditsLabel(balance ?? 0, i18n) },
        )
      : null);

  return (
    // Not role="alert": it describes the page as loaded; the page's status line announces it.
    <Alert role="note" className="border-destructive/30">
      <CircleAlert className="text-destructive" />
      <AlertTitle>{text.title}</AlertTitle>
      <AlertDescription>
        <p>
          {/* What was attempted ("Regenerating scene 4"), not a completed-version label. */}
          {t(text.summary, {
            change: working,
            failure: describeEpisodeFailure(version.errorCode),
            outcome: credits.description,
            next: hasScript ? text.unchanged : text.tryAgainHint,
          })}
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
              triggerLabel={text.trigger}
              // English reads "(regenerating scene 4)"; other languages keep the label as written.
              triggerContext={t(text.triggerContext, { change: i18n.locale === "en" ? working.toLowerCase() : working })}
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
