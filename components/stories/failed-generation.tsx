import { CircleAlert } from "lucide-react";

import { generatingLabel, generationCreditOutcome } from "@/components/stories/labels";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { StoryVersionSummary } from "@/lib/db/stories";
import { describeStoryFailure } from "@/lib/stories/errors";

/** The story's latest generation attempt failed (and nothing has changed since). */
export function FailedGeneration({
  version,
  characterNames,
}: {
  version: StoryVersionSummary;
  characterNames: readonly string[];
}) {
  const credits = generationCreditOutcome(version);
  return (
    // Not role="alert": it describes the page as loaded; the page's status line announces it.
    <Alert role="note" className="border-destructive/30">
      <CircleAlert className="text-destructive" />
      <AlertTitle>The last generation didn&apos;t complete</AlertTitle>
      <AlertDescription>
        <p>
          {/* What was attempted ("Rewriting Victor Shen"), not a completed-version label. */}
          {generatingLabel(version, characterNames)}: {describeStoryFailure(version.errorCode)} {credits.description}{" "}
          Your story is unchanged — you can try again.
        </p>
      </AlertDescription>
    </Alert>
  );
}
