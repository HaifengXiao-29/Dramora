import type { Metadata } from "next";

import { ComingSoon } from "@/components/dashboard/coming-soon";
import { PageHeader } from "@/components/dashboard/page-header";

export const metadata: Metadata = {
  title: "Stories",
};

export default function StoriesPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Stories"
        description="Turn your ideas into serialized short dramas."
      />
      <ComingSoon
        title="Story Generator"
        description="Start from an idea, a genre and an episode count."
        plannedItems={[
          "Title, logline and premise",
          "Characters, relationships and setting",
          "Season arc and episode-by-episode outline",
          "Episode scripts for vertical short-form video",
        ]}
      />
    </div>
  );
}
