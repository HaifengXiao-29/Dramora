import { FolderKanban } from "lucide-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { EmptyState } from "@/components/dashboard/empty-state";
import { OnboardingGuide } from "@/components/dashboard/onboarding-guide";
import { deriveOnboarding } from "@/lib/onboarding";

const emptyState = (headingLevel?: "h1" | "h2" | "h3") =>
  renderToStaticMarkup(
    createElement(EmptyState, { icon: FolderKanban, title: "No projects yet", description: "Create one.", headingLevel }),
  );

describe("EmptyState", () => {
  it("renders an h2 by default", () => {
    expect(emptyState()).toContain("<h2");
  });

  it.each(["h1", "h3"] as const)("renders an %s when asked, to keep the heading outline", (level) => {
    const html = emptyState(level);
    expect(html).toContain(`<${level}`);
    expect(html).not.toContain("<h2");
  });
});

describe("OnboardingGuide", () => {
  const NEW_USER = {
    hasProject: false,
    hasAnalysis: false,
    draftStoryId: null,
    generatedStoryId: null,
    outlinedStoryId: null,
    hasEpisodeScript: false,
  };

  it("is in the server HTML, so it doesn't pop in (and shift the page) after hydration", () => {
    const html = renderToStaticMarkup(
      createElement(OnboardingGuide, { onboarding: deriveOnboarding(NEW_USER), balance: 100 }),
    );
    expect(html).toContain('<section aria-labelledby="getting-started-heading"');
    expect(html).toMatch(/<h2 id="getting-started-heading" tabindex="-1"[^>]*>Get started<\/h2>/);
    expect(html).toContain("Hide<span class=\"sr-only\"> the getting started guide</span>");
    // The restore button only replaces the guide in a browser that hid it.
    expect(html).not.toContain("Show getting started guide");
  });

  it("renders nothing once the core loop is complete", () => {
    const complete = deriveOnboarding({
      ...NEW_USER,
      hasProject: true,
      generatedStoryId: "s",
      outlinedStoryId: "s",
      hasEpisodeScript: true,
    });
    expect(OnboardingGuide({ onboarding: complete, balance: 0 })).toBeNull();
  });
});
