import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/dashboard/page-header";
import { ProjectForm } from "@/components/projects/project-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/session";
import { createProjectAction } from "@/lib/projects/actions";

export const metadata: Metadata = {
  title: "New project",
};

export default async function NewProjectPage() {
  await requireUser();

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader
        title="New project"
        description="Start a new short-drama production. You can change these details later."
      />
      <Card className="shadow-xs [--card-spacing:--spacing(6)]">
        <CardContent>
          <ProjectForm
            action={createProjectAction}
            submitLabel="Create project"
            pendingLabel="Creating…"
            footer={
              <Button asChild variant="outline">
                <Link href="/dashboard/projects">Cancel</Link>
              </Button>
            }
          />
        </CardContent>
      </Card>
    </div>
  );
}
