import { CircleAlert, CircleCheck, Loader2 } from "lucide-react";

import { STATUS_LABELS } from "@/components/analyzer/labels";
import { Badge } from "@/components/ui/badge";
import type { AnalysisStatus } from "@/lib/db/analyses";

const VARIANTS: Record<AnalysisStatus, React.ComponentProps<typeof Badge>["variant"]> = {
  processing: "outline",
  completed: "secondary",
  failed: "destructive",
};

export function AnalysisStatusBadge({ status }: { status: AnalysisStatus }) {
  return (
    <Badge variant={VARIANTS[status]}>
      {status === "processing" ? (
        <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
      ) : status === "completed" ? (
        <CircleCheck aria-hidden="true" />
      ) : (
        <CircleAlert aria-hidden="true" />
      )}
      {STATUS_LABELS[status]}
    </Badge>
  );
}
