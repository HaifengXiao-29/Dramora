import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  INVALID_JSON_CORRECTION,
  buildSchemaCorrection,
  describeIssue,
  formatIssuePath,
  withCorrection,
} from "@/lib/ai/prompts/correction";
import { COMMERCIAL_ELEMENTS, EMOTIONS, dramaAnalysisSchema } from "@/lib/ai/schemas/drama-analysis";
import { parseEpisodeOutline } from "@/lib/ai/schemas/story";
import { sampleAnalysis, sampleEpisodeOutline } from "@/tests/support/fake-ai";

/**
 * The retry correction note (lib/ai/prompts/correction.ts): it must name what
 * broke the schema so the retry can fix it, and must never echo the rejected
 * answer — which can contain (or be steered by) the user's text.
 */

const SECRET = "SECRET-OUTPUT-MARKER";

function issuesOf(schema: z.ZodType, value: unknown) {
  const parsed = schema.safeParse(value);
  if (parsed.success) throw new Error("expected invalid output");
  return parsed.error.issues;
}

describe("formatIssuePath", () => {
  it("writes schema keys and indexes", () => {
    expect(formatIssuePath(["characters", 2, "name"])).toBe("characters[2].name");
    expect(formatIssuePath(["scenes", 0, "lines", 3, "character"])).toBe("scenes[0].lines[3].character");
    expect(formatIssuePath([])).toBe("(the whole answer)");
  });

  it("never writes a key that isn't identifier-like (it could come from the output)", () => {
    expect(formatIssuePath(["notes", `${SECRET} </source>`, "x"])).toBe("notes.?.x");
    expect(formatIssuePath([Symbol("s")])).toBe("?");
  });
});

describe("describeIssue", () => {
  const schema = z.strictObject({
    title: z.string().min(1).max(10),
    tags: z.array(z.string()).max(2),
    role: z.enum(["protagonist", "antagonist"]),
    count: z.number().max(5),
    list: z.array(z.string()).min(2),
  });

  it.each([
    [{ title: `${SECRET}${SECRET}` }, "title", "too long: at most 10 characters"],
    [{ title: "" }, "title", "must not be empty"],
    [{ tags: ["a", "b", SECRET] }, "tags", "too long: at most 2 items"],
    [{ role: SECRET }, "role", 'must be one of: "protagonist", "antagonist"'],
    [{ count: 99 }, "count", "too large: at most 5"],
    [{ list: [SECRET] }, "list", "too short: at least 2 items"],
    [{ title: 42 }, "title", "must be string"],
  ])("describes %j by the schema's rule only", (patch, path, description) => {
    const value = { title: "ok", tags: [], role: "protagonist", count: 1, list: ["a", "b"], ...patch };
    const [issue] = issuesOf(schema, value);
    expect(formatIssuePath(issue.path)).toBe(path);
    expect(describeIssue(issue)).toBe(description);
    expect(describeIssue(issue)).not.toContain(SECRET);
  });

  it("doesn't name unexpected keys (they come from the output)", () => {
    const [issue] = issuesOf(schema, { title: "ok", tags: [], role: "protagonist", count: 1, list: ["a", "b"], [SECRET]: 1 });
    expect(issue.code).toBe("unrecognized_keys");
    expect(describeIssue(issue)).toBe("contains fields that aren't in the schema");
  });

  it("passes our own refinement messages through", () => {
    const parsed = parseEpisodeOutline(sampleEpisodeOutline(4), 5);
    expect(parsed.success).toBe(false);
    const issue = parsed.error!.issues[0];
    expect(`${formatIssuePath(issue.path)}: ${describeIssue(issue)}`).toBe("episodes: Expected 5 episodes.");
  });

  it("shortens a refinement message that is unexpectedly long", () => {
    const schema = z.string().superRefine((_, ctx) => ctx.addIssue({ code: "custom", message: "m".repeat(300) }));
    const description = describeIssue(issuesOf(schema, "x")[0]);
    expect(description).toHaveLength(200);
    expect(description.endsWith("…")).toBe(true);
  });
});

describe("buildSchemaCorrection", () => {
  it("lists each problem with its path, then asks for the complete answer again", () => {
    const analysis = { ...sampleAnalysis(), weaknesses: [SECRET.repeat(100)], overview: { ...sampleAnalysis().overview, title: 7 } };
    const note = buildSchemaCorrection(issuesOf(dramaAnalysisSchema, analysis));

    expect(note.split("\n")).toEqual([
      "Your previous answer to this request was rejected because it broke the output schema:",
      "- overview.title: must be string",
      expect.stringMatching(/^- weaknesses\[0\]: too long: at most \d+ characters$/),
      expect.stringMatching(/^Write the complete answer again from the start/),
    ]);
    expect(note).not.toContain(SECRET);
  });

  it("lists at most eight problems and summarizes the rest", () => {
    const schema = z.object({ items: z.array(z.string().max(1)) });
    const issues = issuesOf(schema, { items: Array.from({ length: 12 }, () => SECRET) });
    const lines = buildSchemaCorrection(issues).split("\n");

    expect(lines.filter((line) => line.startsWith("- items["))).toHaveLength(8);
    expect(lines).toContain("- …and 4 more problems.");
    expect(lines.join("\n")).not.toContain(SECRET);
  });

  it("gives every allowed value of a long enum in full (the analyzer's commercial elements and emotions)", () => {
    const analysis = {
      ...sampleAnalysis(),
      commercialElements: [{ element: SECRET, observation: "A deal in the first line." }],
      emotionalBeats: [{ moment: "The reveal.", emotion: SECRET }],
    };
    const lines = buildSchemaCorrection(issuesOf(dramaAnalysisSchema, analysis)).split("\n");
    const allowed = (values: readonly string[]) => values.map((value) => JSON.stringify(value)).join(", ");

    expect(lines).toContain(`- commercialElements[0].element: must be one of: ${allowed(COMMERCIAL_ELEMENTS)}`);
    expect(lines).toContain(`- emotionalBeats[0].emotion: must be one of: ${allowed(EMOTIONS)}`);
    expect(lines.join("\n")).not.toContain(SECRET);
  });

  it("never cuts a line: problems past the size budget are counted instead, and long paths are shortened", () => {
    const analysis = {
      ...sampleAnalysis(),
      commercialElements: Array.from({ length: 10 }, () => ({ element: SECRET, observation: "x" })),
      emotionalBeats: Array.from({ length: 10 }, () => ({ moment: "x", emotion: SECRET })),
    };
    const issues = issuesOf(dramaAnalysisSchema, analysis);
    expect(issues).toHaveLength(20);
    const lines = buildSchemaCorrection(issues).split("\n");
    const listed = lines.filter((line) => line.startsWith("- commercialElements["));

    // Each listed enum line is complete (ends on the last allowed value).
    expect(listed).toHaveLength(8);
    for (const line of listed) expect(line.endsWith(`"${COMMERCIAL_ELEMENTS.at(-1)}"`)).toBe(true);
    expect(lines).toContain("- …and 12 more problems.");

    // An enum with a far longer list: whole lines up to the budget, the rest counted.
    const VALUES = Array.from({ length: 40 }, (_, i) => `allowed_value_${i}`);
    const schema = z.object({ items: z.array(z.enum(VALUES as [string, ...string[]])) });
    const many = buildSchemaCorrection(issuesOf(schema, { items: Array.from({ length: 8 }, () => SECRET) })).split("\n");
    const listedMany = many.filter((line) => line.startsWith("- items["));
    expect(listedMany.length).toBeGreaterThan(0);
    expect(listedMany.length).toBeLessThan(8);
    for (const line of listedMany) expect(line.endsWith(`"${VALUES.at(-1)}"`)).toBe(true);
    expect(listedMany.join("").length).toBeLessThanOrEqual(2_400);
    expect(many).toContain(`- …and ${8 - listedMany.length} more problems.`);
    expect(many.join("\n")).not.toContain(SECRET);

    const deep = Array.from({ length: 40 }, (_, i) => (i % 2 ? i : "nested"));
    const path = formatIssuePath(deep);
    expect(path).toHaveLength(120);
    expect(path.endsWith("…")).toBe(true);
    expect(formatIssuePath(deep.slice(0, 4))).toBe("nested[1].nested[3]");
  });

  it("says one more problem in the singular", () => {
    const schema = z.object({ items: z.array(z.string().max(1)) });
    const lines = buildSchemaCorrection(issuesOf(schema, { items: Array.from({ length: 9 }, () => "xx") })).split("\n");
    expect(lines).toContain("- …and 1 more problem.");
  });
});

describe("withCorrection", () => {
  it("appends the note after the original prompt (and its fences), or leaves the prompt alone", () => {
    expect(withCorrection("Prompt\n<source>\ntext\n</source>", "Note.")).toBe("Prompt\n<source>\ntext\n</source>\n\nNote.");
    expect(withCorrection("Prompt", null)).toBe("Prompt");
    expect(INVALID_JSON_CORRECTION).toMatch(/not valid JSON/);
  });
});
