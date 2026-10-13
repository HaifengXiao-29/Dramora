import { FileQuestion } from "lucide-react";
import Link from "next/link";

import { EmptyState } from "@/components/dashboard/empty-state";
import { Button } from "@/components/ui/button";

export default function ProjectNotFound() {
  return (
    <EmptyState
      headingLevel="h1"
      icon={FileQuestion}
      title="Project not found"
      description="It may have been deleted, or you may not have access to it."
      action={
        <Button asChild variant="outline">
          <Link href="/dashboard/projects">Back to Projects</Link>
        </Button>
      }
      className="py-20"
    />
  );
}
