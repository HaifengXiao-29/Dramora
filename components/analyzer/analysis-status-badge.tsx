import { CircleAlert, CircleCheck, Loader2 } from "lucide-react";

import { statusLabels } from "@/components/analyzer/labels";
import { Badge } from "@/components/ui/badge";
import type { AnalysisStatus } from "@/lib/db/analyses";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";

const VARIANTS: Record<AnalysisStatus, React.ComponentProps<typeof Badge>["variant"]> = {
  processing: "outline",
  completed: "secondary",
  failed: "destructive",
};

/** An analysis's status; shared with the dashboard and project pages, which pass their `i18n`. */
export function AnalysisStatusBadge({ status, i18n = EN_APP }: { status: AnalysisStatus; i18n?: AppI18n }) {
  return (
    <Badge variant={VARIANTS[status]}>
      {status === "processing" ? (
        <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
      ) : status === "completed" ? (
        <CircleCheck aria-hidden="true" />
      ) : (
        <CircleAlert aria-hidden="true" />
      )}
      {statusLabels(i18n)[status]}
    </Badge>
  );
}
