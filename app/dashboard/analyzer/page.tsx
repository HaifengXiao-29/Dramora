import type { Metadata } from "next";

import { ComingSoon } from "@/components/dashboard/coming-soon";
import { PageHeader } from "@/components/dashboard/page-header";

export const metadata: Metadata = {
  title: "Analyzer",
};

export default function AnalyzerPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        title="Drama Analyzer"
        description="Understand why a short drama keeps viewers watching."
      />
      <ComingSoon
        title="Drama Analyzer"
        description="Paste a script, transcript or story and get a structured breakdown."
        plannedItems={[
          "Hook and core premise",
          "Characters and conflicts",
          "Story structure, twists and cliffhangers",
          "Emotional beats, pacing and retention mechanisms",
          "Reusable writing patterns",
        ]}
      />
    </div>
  );
}
