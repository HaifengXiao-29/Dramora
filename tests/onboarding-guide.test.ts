import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { OnboardingGuide } from "@/components/dashboard/onboarding-guide";
import { deriveOnboarding, type OnboardingFacts } from "@/lib/onboarding";

// The guide's own markup, without the per-browser hide/show wrapper.
vi.mock("@/components/dashboard/onboarding-visibility", () => ({
  OnboardingVisibility: ({ children }: { children: React.ReactNode }) => children,
  HideGuideButton: () => null,
}));

const STORY = "11111111-1111-4111-8111-111111111111";

const NEW_USER: OnboardingFacts = {
  hasProject: false,
  hasAnalysis: false,
  draftStoryId: null,
  generatedStoryId: null,
  outlinedStoryId: null,
  hasEpisodeScript: false,
};

/** A project and a generated story, no outline yet: the next step is the outline. */
const MID_WAY: OnboardingFacts = { ...NEW_USER, hasProject: true, generatedStoryId: STORY };

const render = (facts: OnboardingFacts, balance: number | null = 120) =>
  renderToStaticMarkup(createElement(OnboardingGuide, { onboarding: deriveOnboarding(facts), balance }));

/** The <li> elements of the step list, in document order. */
const stepItems = (html: string) => html.match(/<li\b[\s\S]*?<\/li>/g) ?? [];

describe("OnboardingGuide markup", () => {
  it("lists the steps in order inside an ordered list", () => {
    const html = render(MID_WAY);
    expect(html).toContain("<ol");
    const items = stepItems(html);
    const titles = ["Create a project", "Analyze a drama", "Generate a story", "Generate the episode outline", "Write an episode script"];
    expect(items).toHaveLength(titles.length);
    items.forEach((item, index) => expect(item).toContain(titles[index]));
  });

  it("marks exactly one step as the current one: the next required step", () => {
    const html = render(MID_WAY);
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    const current = stepItems(html).filter((item) => item.includes('aria-current="step"'));
    expect(current).toHaveLength(1);
    expect(current[0]).toContain("Generate the episode outline");
    expect(html.match(/Next step/g)).toHaveLength(1);
  });

  it("links the next step to where it's done, with the step's action label", () => {
    const [current] = stepItems(render(MID_WAY)).filter((item) => item.includes('aria-current="step"'));
    expect(current).toMatch(new RegExp(`<a [^>]*href="/dashboard/stories/${STORY}#story-episodes"[^>]*>Generate the outline<svg`));
  });

  it("sends a new user to create a project first", () => {
    const [current] = stepItems(render(NEW_USER)).filter((item) => item.includes('aria-current="step"'));
    expect(current).toContain("Create a project");
    expect(current).toMatch(/<a [^>]*href="\/dashboard\/projects\/new"[^>]*>Create a project<svg/);
  });

  it("tells screen readers whether each step is done (not only by icon)", () => {
    const items = stepItems(render(MID_WAY));
    const status = items.map((item) => item.match(/<span class="sr-only"> \((done|not done yet)\)<\/span>/)?.[1]);
    expect(status).toEqual(["done", "not done yet", "done", "not done yet", "not done yet"]);
  });

  it("states progress over the required steps only, and the balance when known", () => {
    expect(render(MID_WAY)).toContain("2 of 4 steps done");
    expect(render(MID_WAY, 120)).toContain("120 credits");
    expect(render(MID_WAY, null)).not.toContain("You have");
  });

  it("gives the heading a focus target for the restore button", () => {
    expect(render(NEW_USER)).toMatch(/<h2 id="getting-started-heading" tabindex="-1"/);
  });
});
