import { CircleAlert } from "lucide-react";

import { episodeCreditOutcome, episodeWorkingLabel } from "@/components/episodes/labels";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { EpisodeVersionSummary } from "@/lib/db/episodes";
import { describeEpisodeFailure } from "@/lib/episodes/errors";

/** The episode's latest AI script change failed (and nothing has changed since). */
export function FailedChange({ version, hasScript }: { version: EpisodeVersionSummary; hasScript: boolean }) {
  const credits = episodeCreditOutcome(version);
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
      </AlertDescription>
    </Alert>
  );
}
