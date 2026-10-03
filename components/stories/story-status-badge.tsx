import { CircleCheck, Loader2, PenLine } from "lucide-react";

import { storyStateLabel, type StoryState } from "@/components/stories/labels";
import { Badge } from "@/components/ui/badge";

const VARIANTS: Record<StoryState["kind"], React.ComponentProps<typeof Badge>["variant"]> = {
  draft: "outline",
  generating: "outline",
  generated: "secondary",
};

export function StoryStatusBadge({ state }: { state: StoryState }) {
  return (
    <Badge variant={VARIANTS[state.kind]}>
      {state.kind === "generating" ? (
        <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
      ) : state.kind === "generated" ? (
        <CircleCheck aria-hidden="true" />
      ) : (
        <PenLine aria-hidden="true" />
      )}
      {storyStateLabel(state)}
    </Badge>
  );
}
