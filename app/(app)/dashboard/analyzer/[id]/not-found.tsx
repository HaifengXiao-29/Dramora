import { FileQuestion } from "lucide-react";
import Link from "next/link";

import { EmptyState } from "@/components/dashboard/empty-state";
import { Button } from "@/components/ui/button";

export default function AnalysisNotFound() {
  return (
    <EmptyState
      headingLevel="h1"
      icon={FileQuestion}
      title="Analysis not found"
      description="It may have been removed, or you may not have access to it."
      action={
        <Button asChild variant="outline" className="h-11 px-4">
          <Link href="/dashboard/analyzer">Back to Analyzer</Link>
        </Button>
      }
      className="py-20"
    />
  );
}
