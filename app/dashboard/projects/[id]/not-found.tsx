import { FileQuestion } from "lucide-react";
import Link from "next/link";

import { EmptyState } from "@/components/dashboard/empty-state";
import { Button } from "@/components/ui/button";
import { ERROR_MESSAGES } from "@/lib/errors";

export default function ProjectNotFound() {
  return (
    <EmptyState
      icon={FileQuestion}
      title={ERROR_MESSAGES.NOT_FOUND}
      description="It may have been deleted, or you may not have access to it."
      action={
        <Button asChild variant="outline">
          <Link href="/dashboard/projects">Back to projects</Link>
        </Button>
      }
    />
  );
}
