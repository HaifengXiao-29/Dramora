import {
  BookOpen,
  Coins,
  FolderKanban,
  History,
  Plus,
  ScanSearch,
} from "lucide-react";
import Link from "next/link";

import { PageHeader } from "@/components/dashboard/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { requireUser } from "@/lib/auth/session";
import { getCurrentProfile } from "@/lib/db/profiles";
import { countProjects, getProjects } from "@/lib/db/projects";
import { formatDate } from "@/lib/format";

const RECENT_LIMIT = 5;

export default async function DashboardPage() {
  const { user } = await requireUser();
  const [profile, projectCount, recent] = await Promise.all([
    getCurrentProfile(),
    countProjects(),
    getProjects({ limit: RECENT_LIMIT }),
  ]);

  const name = profile?.displayName || user.email?.split("@")[0] || "there";

  return (
    <div className="space-y-8">
      <PageHeader
        title={`Welcome back, ${name}`}
        description="Here's an overview of your workspace."
      />

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardDescription>Credits</CardDescription>
            <CardTitle className="text-3xl font-semibold tabular-nums">0 credits</CardTitle>
            <CardAction>
              <Coins className="size-5 text-muted-foreground" aria-hidden="true" />
            </CardAction>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">
              Credits for AI features arrive with plans and billing in an upcoming release.
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardDescription>Projects</CardDescription>
            <CardTitle className="text-3xl font-semibold tabular-nums">
              {projectCount}
            </CardTitle>
            <CardAction>
              <FolderKanban className="size-5 text-muted-foreground" aria-hidden="true" />
            </CardAction>
          </CardHeader>
          <CardContent>
            <Link
              href="/dashboard/projects"
              className="text-sm font-medium underline-offset-4 hover:underline"
            >
              View all projects
            </Link>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
        <Card>
          <CardHeader>
            <CardTitle>Recent activity</CardTitle>
            <CardDescription>Your most recently updated projects.</CardDescription>
          </CardHeader>
          <CardContent>
            {recent.length === 0 ? (
              <div className="flex flex-col items-center rounded-lg border border-dashed px-4 py-10 text-center">
                <History className="size-5 text-muted-foreground" aria-hidden="true" />
                <p className="mt-3 text-sm font-medium">No activity yet</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Create a project to get started. Analyses and generations will
                  appear here once those features launch.
                </p>
              </div>
            ) : (
              <ul className="divide-y">
                {recent.map((project) => (
                  <li key={project.id}>
                    <Link
                      href={`/dashboard/projects/${project.id}`}
                      className="-mx-2 flex items-center justify-between gap-4 rounded-md px-2 py-3 hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                    >
                      <span className="truncate text-sm font-medium">{project.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        Updated{" "}
                        <time dateTime={project.updatedAt}>{formatDate(project.updatedAt)}</time>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Quick actions</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <Button asChild className="justify-start">
              <Link href="/dashboard/projects/new">
                <Plus aria-hidden="true" />
                Create project
              </Link>
            </Button>
            <Button variant="outline" className="justify-between" disabled>
              <span className="flex items-center gap-1.5">
                <ScanSearch aria-hidden="true" />
                Analyze drama
              </span>
              <Badge variant="secondary">Soon</Badge>
            </Button>
            <Button variant="outline" className="justify-between" disabled>
              <span className="flex items-center gap-1.5">
                <BookOpen aria-hidden="true" />
                Create story
              </span>
              <Badge variant="secondary">Soon</Badge>
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
