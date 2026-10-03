import { CircleCheck, FilePlus2, Loader2 } from "lucide-react";

import { episodeStateLabel, type EpisodeState } from "@/components/episodes/labels";
import { Badge } from "@/components/ui/badge";

const VARIANTS: Record<EpisodeState["kind"], React.ComponentProps<typeof Badge>["variant"]> = {
  empty: "outline",
  writing: "outline",
  ready: "secondary",
};

export function EpisodeStatusBadge({ state }: { state: EpisodeState }) {
  return (
    <Badge variant={VARIANTS[state.kind]}>
      {state.kind === "writing" ? (
        <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
      ) : state.kind === "ready" ? (
        <CircleCheck aria-hidden="true" />
      ) : (
        <FilePlus2 aria-hidden="true" />
      )}
      {episodeStateLabel(state)}
    </Badge>
  );
}
