import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/dashboard/page-header";
import { ProjectForm } from "@/components/projects/project-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/session";
import { getAppI18n } from "@/lib/i18n/messages";
import { getRequestLocale } from "@/lib/i18n/request";
import { createProjectAction } from "@/lib/projects/actions";

export async function generateMetadata(): Promise<Metadata> {
  const { m } = getAppI18n(await getRequestLocale());
  return {
    title: m.projects.new.title,
  };
}

export default async function NewProjectPage() {
  await requireUser();
  const { m } = getAppI18n(await getRequestLocale());
  const copy = m.projects.new;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader title={copy.title} description={copy.description} />
      <Card className="shadow-xs [--card-spacing:--spacing(6)]">
        <CardContent>
          <ProjectForm
            action={createProjectAction}
            submitLabel={copy.submit}
            pendingLabel={copy.pending}
            footer={
              <Button asChild variant="outline">
                <Link href="/dashboard/projects">{copy.cancel}</Link>
              </Button>
            }
          />
        </CardContent>
      </Card>
    </div>
  );
}
