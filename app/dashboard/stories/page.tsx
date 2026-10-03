import { BookOpen } from "lucide-react";
import type { Metadata } from "next";

import { FeaturePreview } from "@/components/dashboard/feature-preview";
import { PageHeader } from "@/components/dashboard/page-header";

export const metadata: Metadata = {
  title: "Stories",
};

const CAPABILITIES = [
  { title: "Serialized stories", description: "Turn an idea into a title, logline, premise and season arc." },
  { title: "Episode structures", description: "Plan each episode's hook, conflict, turning point and cliffhanger." },
  { title: "Characters", description: "Develop main characters, relationships and the world they live in." },
  { title: "Scripts", description: "Draft concise, scene-based scripts for vertical short-form drama." },
];

export default function StoriesPage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Stories"
        description="Develop your ideas into serialized short dramas."
      />
      <FeaturePreview
        icon={BookOpen}
        title="Story Generator"
        description="Start from an idea, a genre and an episode count, and build a structured series you can edit and refine."
        capabilities={CAPABILITIES}
      />
    </div>
  );
}
