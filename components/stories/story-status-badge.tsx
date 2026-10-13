import { CircleCheck, Loader2, PenLine } from "lucide-react";

import { storyStateLabel, type StoryState } from "@/components/stories/labels";
import { Badge } from "@/components/ui/badge";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";

const VARIANTS: Record<StoryState["kind"], React.ComponentProps<typeof Badge>["variant"]> = {
  draft: "outline",
  generating: "outline",
  generated: "secondary",
};

export function StoryStatusBadge({ state, i18n = EN_APP }: { state: StoryState; i18n?: AppI18n }) {
  return (
    <Badge variant={VARIANTS[state.kind]}>
      {state.kind === "generating" ? (
        <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
      ) : state.kind === "generated" ? (
        <CircleCheck aria-hidden="true" />
      ) : (
        <PenLine aria-hidden="true" />
      )}
      {storyStateLabel(state, i18n)}
    </Badge>
  );
}
