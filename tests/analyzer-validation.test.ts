import { describe, expect, it } from "vitest";

import { ANALYZER_LIMITS, SOURCE_KINDS, sourceKindLabel } from "@/lib/config/analyzer";
import { GENRE_VALUES } from "@/lib/projects/constants";
import { analysisIdSchema, analyzeFormSchema } from "@/lib/validation/analyzer";
import { SAMPLE_SOURCE } from "@/tests/support/drama-source";

const REQUEST_ID = "7d0e9c2a-4b1f-4c3e-9a8d-2f6b5e1c0a93";
const PROJECT_ID = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";

const form = (overrides: Record<string, unknown> = {}) => ({
  requestId: REQUEST_ID,
  projectId: "",
  title: "Signed in Rain",
  sourceKind: "transcript",
  genre: "",
  sourceText: SAMPLE_SOURCE,
  ...overrides,
});

function errorsFor(input: Record<string, unknown>) {
  const result = analyzeFormSchema.safeParse(input);
  expect(result.success).toBe(false);
  const errors: Record<string, string[]> = {};
  for (const issue of result.error?.issues ?? []) {
    const key = String(issue.path[0]);
    (errors[key] ??= []).push(issue.message);
  }
  return errors;
}

describe("analyzeFormSchema", () => {
  it("parses a valid submission, trimming text and turning blank optional fields into null", () => {
    const result = analyzeFormSchema.parse(
      form({ title: "  Signed in Rain  ", sourceText: `\n  ${SAMPLE_SOURCE}  \n`, projectId: "   ", genre: "  " }),
    );
    expect(result).toEqual({
      requestId: REQUEST_ID,
      projectId: null,
      title: "Signed in Rain",
      sourceKind: "transcript",
      genre: null,
      sourceText: SAMPLE_SOURCE,
    });
  });

  it("counts a CRLF line break (as form posts send it) once, and stores LF", () => {
    const sourceText = Array.from({ length: 1500 }, () => "y".repeat(19)).join("\r\n"); // 29,999 as LF, 31,498 as CRLF
    const result = analyzeFormSchema.parse(form({ sourceText }));
    expect(result.sourceText).not.toContain("\r");
    expect(result.sourceText).toHaveLength(29_999);
  });

  it("keeps a valid project id and genre", () => {
    const result = analyzeFormSchema.parse(form({ projectId: ` ${PROJECT_ID} `, genre: " revenge " }));
    expect(result.projectId).toBe(PROJECT_ID);
    expect(result.genre).toBe("revenge");
  });

  it("drops fields the client must not control (user, cost, model)", () => {
    const result = analyzeFormSchema.parse(
      form({ userId: PROJECT_ID, creditCost: "0", amount: "1", model: "cheap-model", provider: "other" }),
    );
    expect(Object.keys(result).sort()).toEqual(
      ["genre", "projectId", "requestId", "sourceKind", "sourceText", "title"].sort(),
    );
  });

  it("requires a request id in GUID form", () => {
    for (const requestId of ["", "abc", "7d0e9c2a4b1f4c3e9a8d2f6b5e1c0a93", `${REQUEST_ID}x`, undefined]) {
      expect(errorsFor(form({ requestId })).requestId).toEqual(["Please reload the page and try again."]);
    }
    expect(analyzeFormSchema.safeParse(form({ requestId: crypto.randomUUID() })).success).toBe(true);
  });

  it("rejects a malformed project id", () => {
    for (const projectId of ["not-a-project", "1", "'; drop table projects; --"]) {
      expect(errorsFor(form({ projectId })).projectId).toEqual(["Choose a valid project."]);
    }
  });

  it("requires a title of at most the title limit (after trimming)", () => {
    expect(errorsFor(form({ title: "" })).title).toEqual(["Give the drama a title."]);
    expect(errorsFor(form({ title: "    " })).title).toEqual(["Give the drama a title."]);
    expect(errorsFor(form({ title: "x".repeat(ANALYZER_LIMITS.titleMax + 1) })).title).toEqual([
      `Keep the title under ${ANALYZER_LIMITS.titleMax} characters.`,
    ]);
    expect(analyzeFormSchema.parse(form({ title: "x".repeat(ANALYZER_LIMITS.titleMax) })).title).toHaveLength(120);
    expect(analyzeFormSchema.parse(form({ title: `  ${"x".repeat(ANALYZER_LIMITS.titleMax)}  ` })).title).toHaveLength(
      120,
    );
  });

  it("accepts every source kind, defaults to other, and rejects unknown kinds", () => {
    for (const { value } of SOURCE_KINDS) expect(analyzeFormSchema.parse(form({ sourceKind: value })).sourceKind).toBe(value);
    expect(analyzeFormSchema.parse(form({ sourceKind: undefined })).sourceKind).toBe("other");
    for (const sourceKind of ["screenplay", "Script", ""]) {
      expect(errorsFor(form({ sourceKind })).sourceKind).toHaveLength(1);
    }
  });

  it("accepts only project genre values", () => {
    for (const genre of GENRE_VALUES) expect(analyzeFormSchema.parse(form({ genre })).genre).toBe(genre);
    for (const genre of ["Romance", "horror", "romance, revenge", "x".repeat(500)]) {
      expect(errorsFor(form({ genre })).genre).toHaveLength(1);
    }
  });

  it("enforces the source length bounds after trimming", () => {
    const { sourceMin, sourceMax } = ANALYZER_LIMITS;
    expect(sourceMin).toBe(200);
    expect(sourceMax).toBe(30_000);

    expect(errorsFor(form({ sourceText: "x".repeat(sourceMin - 1) })).sourceText).toEqual([
      `Paste at least ${sourceMin} characters so there's a story to analyze.`,
    ]);
    expect(errorsFor(form({ sourceText: `${" ".repeat(50)}${"x".repeat(sourceMin - 1)}${" ".repeat(50)}` })).sourceText).toHaveLength(1);
    expect(errorsFor(form({ sourceText: "x".repeat(sourceMax + 1) })).sourceText).toEqual([
      "Keep the text under 30,000 characters.",
    ]);
    expect(errorsFor(form({ sourceText: "" })).sourceText).toHaveLength(1);

    expect(analyzeFormSchema.parse(form({ sourceText: "x".repeat(sourceMin) })).sourceText).toHaveLength(sourceMin);
    expect(analyzeFormSchema.parse(form({ sourceText: "x".repeat(sourceMax) })).sourceText).toHaveLength(sourceMax);
    expect(analyzeFormSchema.parse(form({ sourceText: ` ${"x".repeat(sourceMax)} ` })).sourceText).toHaveLength(sourceMax);
  });

  it("reports every invalid field at once", () => {
    const errors = errorsFor({ requestId: "nope", projectId: "nope", title: "", sourceKind: "nope", genre: "nope", sourceText: "short" });
    expect(Object.keys(errors).sort()).toEqual(["genre", "projectId", "requestId", "sourceKind", "sourceText", "title"]);
  });

  it("rejects non-string values", () => {
    const errors = errorsFor(form({ title: 42, sourceText: ["a"], projectId: null, genre: null }));
    expect(Object.keys(errors).sort()).toEqual(["genre", "projectId", "sourceText", "title"]);
  });
});

describe("analysisIdSchema", () => {
  it("accepts GUIDs only", () => {
    expect(analysisIdSchema.safeParse(PROJECT_ID).success).toBe(true);
    for (const id of ["", "123", "../projects", `${PROJECT_ID}/edit`]) expect(analysisIdSchema.safeParse(id).success).toBe(false);
  });
});

describe("sourceKindLabel", () => {
  it("labels known kinds and falls back to Other", () => {
    expect(sourceKindLabel("script")).toBe("Script");
    expect(sourceKindLabel("synopsis")).toBe("Synopsis");
    expect(sourceKindLabel("unknown")).toBe("Other");
  });
});
