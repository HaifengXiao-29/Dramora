import { CircleCheck, FilePlus2, Loader2 } from "lucide-react";

import { episodeStateLabel, type EpisodeState } from "@/components/episodes/labels";
import { Badge } from "@/components/ui/badge";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";

const VARIANTS: Record<EpisodeState["kind"], React.ComponentProps<typeof Badge>["variant"]> = {
  empty: "outline",
  writing: "outline",
  ready: "secondary",
};

export function EpisodeStatusBadge({ state, i18n = EN_APP }: { state: EpisodeState; i18n?: AppI18n }) {
  return (
    <Badge variant={VARIANTS[state.kind]}>
      {state.kind === "writing" ? (
        <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
      ) : state.kind === "ready" ? (
        <CircleCheck aria-hidden="true" />
      ) : (
        <FilePlus2 aria-hidden="true" />
      )}
      {episodeStateLabel(state, i18n)}
    </Badge>
  );
}
