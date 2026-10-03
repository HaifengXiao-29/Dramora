import { ScanSearch } from "lucide-react";
import type { Metadata } from "next";

import { FeaturePreview } from "@/components/dashboard/feature-preview";
import { PageHeader } from "@/components/dashboard/page-header";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export const metadata: Metadata = {
  title: "Analyzer",
};

const CAPABILITIES = [
  { title: "Hook", description: "What grabs attention in the first few seconds, and why." },
  { title: "Premise & characters", description: "What the story is about and who drives it." },
  { title: "Conflict & structure", description: "Primary and secondary conflicts on a story timeline." },
  { title: "Twists & cliffhangers", description: "Plot reversals and the episode-ending mechanisms." },
  { title: "Emotional beats & pacing", description: "Where the story accelerates, slows down and lands." },
  { title: "Reusable patterns", description: "Observations turned into patterns you can write with." },
];

export default function AnalyzerPage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Drama Analyzer"
        description="Understand why a short drama keeps viewers watching."
      />
      <FeaturePreview
        icon={ScanSearch}
        title="Analyze a short drama"
        description="Analyze a successful short drama and discover its storytelling structure, hooks, twists, emotional beats, and retention patterns."
        capabilities={CAPABILITIES}
      >
        <section aria-labelledby="analyzer-preview-heading" className="rounded-xl border border-dashed p-6">
          <h2 id="analyzer-preview-heading" className="text-sm font-semibold">
            Preview
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            This is where you&apos;ll paste a script or transcript. Input is disabled until the
            analyzer launches.
          </p>
          <div className="mt-4 space-y-2">
            <Label htmlFor="analyzer-source">Script, transcript or story</Label>
            <Textarea
              id="analyzer-source"
              rows={5}
              disabled
              placeholder="Paste your short drama script, transcript, or story here..."
            />
          </div>
        </section>
      </FeaturePreview>
    </div>
  );
}
