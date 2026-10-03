import {
  BookOpen,
  FileText,
  FolderKanban,
  ScanSearch,
  type LucideIcon,
} from "lucide-react";

import { Container } from "@/components/layout/container";
import { Badge } from "@/components/ui/badge";

type Feature = {
  icon: LucideIcon;
  title: string;
  description: string;
  available: boolean;
};

const FEATURES: Feature[] = [
  {
    icon: FolderKanban,
    title: "Project workspace",
    description:
      "Organize each short-drama production in its own project, with genre and status tracking.",
    available: true,
  },
  {
    icon: ScanSearch,
    title: "Drama analyzer",
    description:
      "Structured breakdowns of hooks, conflicts, emotional beats, pacing and retention mechanisms.",
    available: false,
  },
  {
    icon: BookOpen,
    title: "Story generator",
    description:
      "Turn an idea into a logline, characters, a season arc and an episode-by-episode outline.",
    available: false,
  },
  {
    icon: FileText,
    title: "Episode scripts",
    description:
      "Draft concise, scene-based scripts for vertical short-form drama, then edit them your way.",
    available: false,
  },
];

export function Features() {
  return (
    <section
      id="features"
      aria-labelledby="features-heading"
      className="scroll-mt-16 border-b"
    >
      <Container className="py-16 sm:py-20">
        <div className="max-w-2xl space-y-2">
          <h2
            id="features-heading"
            className="text-2xl font-semibold tracking-tight sm:text-3xl"
          >
            Core features
          </h2>
          <p className="text-muted-foreground">
            Built for creators who want structure, not guesswork. We&apos;re
            shipping in stages — here&apos;s where things stand.
          </p>
        </div>
        <ul className="mt-10 grid gap-6 sm:grid-cols-2">
          {FEATURES.map(({ icon: Icon, title, description, available }) => (
            <li key={title} className="rounded-xl border bg-card p-6">
              <div className="flex items-center justify-between gap-4">
                <span className="flex size-9 items-center justify-center rounded-lg bg-muted">
                  <Icon className="size-4" aria-hidden="true" />
                </span>
                <Badge variant={available ? "default" : "secondary"}>
                  {available ? "Available" : "Coming soon"}
                </Badge>
              </div>
              <h3 className="mt-4 font-semibold">{title}</h3>
              <p className="mt-2 text-sm text-muted-foreground">{description}</p>
            </li>
          ))}
        </ul>
      </Container>
    </section>
  );
}
