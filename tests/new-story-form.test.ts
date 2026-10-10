import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { StoryFormState } from "@/lib/stories/actions";

/*
 * NewStoryForm's request id: one id per brief, kept across retries of a
 * submission whose answer was lost, so the server replays the story it
 * already created instead of creating another. The button's intent (Save /
 * Create & generate) isn't part of what identifies the submission.
 */

const mocks = vi.hoisted(() => ({
  /** The form's action, as passed to useActionState. */
  action: null as null | ((previous: StoryFormState, formData: FormData) => Promise<StoryFormState>),
  createStoryAction: vi.fn(),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useActionState: (action: typeof mocks.action, initial: StoryFormState) => {
      mocks.action = action;
      return [initial, vi.fn(), false];
    },
  };
});
vi.mock("next/navigation", () => ({
  unstable_rethrow: (error: unknown) => {
    if ((error as { digest?: string })?.digest === "NEXT_REDIRECT") throw error;
  },
}));
vi.mock("@/lib/stories/actions", () => ({ createStoryAction: mocks.createStoryAction }));

const { NewStoryForm } = await import("@/components/stories/new-story-form");
const { BRIEF_FIELD_ORDER, EMPTY_BRIEF, briefFingerprint } = await import("@/components/stories/brief-values");

const BRIEF = {
  ...EMPTY_BRIEF,
  title: "The Last Ferry",
  premise: "A ferry captain finds a stowaway who knows how the crossing ends.",
  genre: "Thriller",
};

/** Renders the form and returns its action plus the intent the hidden field submits. */
function renderForm(balance: number) {
  const html = renderToStaticMarkup(
    createElement(NewStoryForm, {
      projects: [],
      analyses: [],
      defaults: BRIEF,
      balance,
      available: true,
      creditPath: { kind: "upgrade" },
      cancelHref: "/dashboard/stories",
    }),
  );
  if (!mocks.action) throw new Error("NewStoryForm passed no action to useActionState");
  const intent = /<input type="hidden" name="intent" value="([a-z]+)"\/>/.exec(html)?.[1];
  return { action: mocks.action, intent, html };
}

function submission(intent: string, overrides: Partial<typeof BRIEF> = {}): FormData {
  const data = new FormData();
  for (const [field, value] of Object.entries({ ...BRIEF, ...overrides })) data.set(field, value);
  data.set("intent", intent);
  return data;
}

/** The request id each createStoryAction call received. */
const sentRequestIds = () =>
  mocks.createStoryAction.mock.calls.map(([, formData]) => (formData as FormData).get("requestId"));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.action = null;
  // The answer never arrives (dropped connection): the form keeps the id for a retry.
  mocks.createStoryAction.mockRejectedValue(new TypeError("Failed to fetch"));
});

describe("NewStoryForm request id", () => {
  it("submits the button's intent from the hidden field", () => {
    expect(renderForm(10_000).intent).toBe("generate");
    expect(renderForm(0).intent).toBe("save");
  });

  it("keeps the request id when a lost 'Save' is retried as 'Create & generate', and back", async () => {
    const { action } = renderForm(10_000);
    const first = await action({ status: "idle" }, submission("save"));
    expect(first.status).toBe("error");
    await action(first, submission("generate"));
    await action(first, submission("save"));

    const ids = sentRequestIds();
    expect(ids).toHaveLength(3);
    expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(new Set(ids).size).toBe(1);
  });

  it("uses a new request id once the brief changes, whatever the intent", async () => {
    const { action } = renderForm(10_000);
    await action({ status: "idle" }, submission("generate"));
    await action({ status: "idle" }, submission("generate", { title: "The Last Ferry, Part Two" }));
    await action({ status: "idle" }, submission("save", { title: "The Last Ferry, Part Two" }));
    await action({ status: "idle" }, submission("save", { episodeCount: "12" }));

    const [a, b, c, d] = sentRequestIds();
    expect(b).not.toBe(a);
    expect(c).toBe(b);
    expect(d).not.toBe(c);
  });
});

describe("briefFingerprint", () => {
  it("covers every brief field and nothing else", () => {
    const base = briefFingerprint(submission("save"));
    expect(briefFingerprint(submission("generate"))).toBe(base);
    const withRequestId = submission("save");
    withRequestId.set("requestId", "00000000-0000-4000-8000-000000000001");
    expect(briefFingerprint(withRequestId)).toBe(base);
    for (const field of BRIEF_FIELD_ORDER) {
      expect(briefFingerprint(submission("save", { [field]: `${BRIEF[field]}x` })), field).not.toBe(base);
    }
  });
});
