import { describe, expect, it } from "vitest";

import {
  COMMERCIAL_ELEMENTS,
  EMOTIONS,
  dramaAnalysisSchema,
  parseDramaAnalysis,
  type DramaAnalysis,
} from "@/lib/ai/schemas/drama-analysis";
import { sampleAnalysis } from "@/tests/support/fake-ai";

/** A sample analysis with one change applied (the sample is a fresh object every call). */
function withChange(change: (analysis: Record<string, unknown> & DramaAnalysis) => void): unknown {
  const analysis = sampleAnalysis() as Record<string, unknown> & DramaAnalysis;
  change(analysis);
  return analysis;
}

function issuePaths(value: unknown): string[] {
  const result = parseDramaAnalysis(value);
  expect(result.success).toBe(false);
  return result.error?.issues.map((issue) => issue.path.join(".")) ?? [];
}

const repeat = (count: number, item: string) => Array.from({ length: count }, (_, index) => `${item} ${index + 1}`);

describe("dramaAnalysisSchema", () => {
  it("accepts the sample analysis unchanged", () => {
    const result = parseDramaAnalysis(sampleAnalysis());
    expect(result.success).toBe(true);
    expect(result.data).toEqual(sampleAnalysis());
  });

  it("accepts every supported emotion and commercial element", () => {
    const value = withChange((analysis) => {
      analysis.emotionalBeats = EMOTIONS.slice(0, 10).map((emotion) => ({ moment: `A ${emotion} beat`, emotion }));
      analysis.commercialElements = COMMERCIAL_ELEMENTS.map((element) => ({ element, observation: "Present." }));
    });
    expect(parseDramaAnalysis(value).success).toBe(true);

    const lastEmotion = withChange((analysis) => {
      analysis.emotionalBeats = [{ moment: "The ending", emotion: EMOTIONS[EMOTIONS.length - 1] }];
    });
    expect(parseDramaAnalysis(lastEmotion).success).toBe(true);
  });

  it("trims strings", () => {
    const value = withChange((analysis) => {
      analysis.overview.title = "  Signed in Rain \n";
      analysis.weaknesses = ["  The middle drags.  "];
    });
    const result = parseDramaAnalysis(value);
    expect(result.data?.overview.title).toBe("Signed in Rain");
    expect(result.data?.weaknesses).toEqual(["The middle drags."]);
  });

  it("accepts null for every optional structure beat, but not a missing one", () => {
    const optional = ["midpoint", "majorReversal", "climax", "ending", "cliffhanger"] as const;
    const allNull = withChange((analysis) => {
      for (const field of optional) analysis.structure[field] = null;
    });
    const result = parseDramaAnalysis(allNull);
    expect(result.success).toBe(true);
    for (const field of optional) expect(result.data?.structure[field]).toBeNull();

    for (const field of optional) {
      const missing = withChange((analysis) => {
        delete (analysis.structure as Partial<DramaAnalysis["structure"]>)[field];
      });
      expect(issuePaths(missing)).toContain(`structure.${field}`);
    }
  });

  it("rejects input that is not an analysis object", () => {
    for (const value of [null, undefined, "{}", 42, [], [sampleAnalysis()]]) {
      expect(parseDramaAnalysis(value).success).toBe(false);
    }
  });

  it("rejects missing sections and missing required fields", () => {
    for (const section of [
      "overview",
      "structure",
      "characters",
      "retention",
      "pacing",
      "commercialElements",
      "emotionalBeats",
      "reusablePatterns",
      "weaknesses",
      "limitations",
    ]) {
      const value = withChange((analysis) => {
        delete analysis[section];
      });
      expect(issuePaths(value)).toContain(section);
    }

    expect(
      issuePaths(
        withChange((analysis) => {
          delete (analysis.overview as Partial<DramaAnalysis["overview"]>).premise;
        }),
      ),
    ).toContain("overview.premise");
    expect(
      issuePaths(
        withChange((analysis) => {
          delete (analysis.characters[0] as Partial<DramaAnalysis["characters"][number]>).goal;
        }),
      ),
    ).toContain("characters.0.goal");
    expect(
      issuePaths(
        withChange((analysis) => {
          delete (analysis.structure as Partial<DramaAnalysis["structure"]>).openingHook;
        }),
      ),
    ).toContain("structure.openingHook");
  });

  it("rejects empty or whitespace-only required text", () => {
    expect(
      issuePaths(
        withChange((analysis) => {
          analysis.overview.summary = "   ";
        }),
      ),
    ).toContain("overview.summary");
    expect(
      issuePaths(
        withChange((analysis) => {
          analysis.retention.curiosityGaps = [""];
        }),
      ),
    ).toContain("retention.curiosityGaps.0");
  });

  it("rejects wrong types", () => {
    const cases: Array<[string, (analysis: Record<string, unknown> & DramaAnalysis) => void]> = [
      ["overview.title", (analysis) => ((analysis.overview as Record<string, unknown>).title = 7)],
      ["characters", (analysis) => ((analysis as Record<string, unknown>).characters = { name: "Nora" })],
      ["structure.midpoint", (analysis) => ((analysis.structure as Record<string, unknown>).midpoint = false)],
      ["reusablePatterns", (analysis) => ((analysis as Record<string, unknown>).reusablePatterns = "Open on a choice.")],
      ["pacing.slowSections.0", (analysis) => ((analysis.pacing as Record<string, unknown>).slowSections = [3])],
    ];
    for (const [path, change] of cases) expect(issuePaths(withChange(change))).toContain(path);
  });

  it("rejects extra nesting where plain text is expected", () => {
    expect(
      issuePaths(
        withChange((analysis) => {
          (analysis.overview as Record<string, unknown>).title = { text: "Signed in Rain" };
        }),
      ),
    ).toContain("overview.title");
    expect(
      issuePaths(
        withChange((analysis) => {
          (analysis.retention as Record<string, unknown>).reveals = [["Theo in the back seat"]];
        }),
      ),
    ).toContain("retention.reveals.0");
    expect(
      issuePaths(
        withChange((analysis) => {
          (analysis as Record<string, unknown>).emotionalBeats = [[{ moment: "The signature", emotion: "sympathy" }]];
        }),
      ),
    ).toContain("emotionalBeats.0");
  });

  it("rejects unknown emotions and commercial elements", () => {
    expect(
      issuePaths(
        withChange((analysis) => {
          (analysis.emotionalBeats[0] as Record<string, unknown>).emotion = "rage";
        }),
      ),
    ).toContain("emotionalBeats.0.emotion");
    expect(
      issuePaths(
        withChange((analysis) => {
          (analysis.commercialElements[0] as Record<string, unknown>).element = "virality_score";
        }),
      ),
    ).toContain("commercialElements.0.element");
    expect(
      issuePaths(
        withChange((analysis) => {
          (analysis.emotionalBeats[0] as Record<string, unknown>).emotion = "Sympathy";
        }),
      ),
    ).toContain("emotionalBeats.0.emotion");
  });

  it("rejects oversized strings", () => {
    const cases: Array<[string, (analysis: DramaAnalysis) => void]> = [
      ["overview.title", (analysis) => (analysis.overview.title = "x".repeat(121))],
      ["overview.genre", (analysis) => (analysis.overview.genre = "x".repeat(61))],
      ["overview.summary", (analysis) => (analysis.overview.summary = "x".repeat(1201))],
      ["structure.openingHook", (analysis) => (analysis.structure.openingHook = "x".repeat(601))],
      ["structure.climax", (analysis) => (analysis.structure.climax = "x".repeat(601))],
      ["characters.0.name", (analysis) => (analysis.characters[0].name = "x".repeat(81))],
      ["pacing.summary", (analysis) => (analysis.pacing.summary = "x".repeat(801))],
      ["retention.reveals.0", (analysis) => (analysis.retention.reveals = ["x".repeat(301)])],
      ["emotionalBeats.0.moment", (analysis) => (analysis.emotionalBeats[0].moment = "x".repeat(201))],
    ];
    for (const [path, change] of cases) expect(issuePaths(withChange(change))).toContain(path);

    // Exactly at the limit is fine.
    const atLimit = withChange((analysis) => {
      analysis.overview.title = "x".repeat(120);
      analysis.overview.summary = "x".repeat(1200);
      analysis.retention.reveals = ["x".repeat(300)];
    });
    expect(parseDramaAnalysis(atLimit).success).toBe(true);
  });

  it("rejects oversized lists", () => {
    const character = sampleAnalysis().characters[0];
    const cases: Array<[string, (analysis: DramaAnalysis) => void]> = [
      ["characters", (analysis) => (analysis.characters = Array.from({ length: 9 }, () => character))],
      ["retention.curiosityGaps", (analysis) => (analysis.retention.curiosityGaps = repeat(7, "Gap"))],
      ["pacing.weakSections", (analysis) => (analysis.pacing.weakSections = repeat(6, "Weak"))],
      [
        "commercialElements",
        (analysis) =>
          (analysis.commercialElements = Array.from({ length: 11 }, () => ({
            element: "secret" as const,
            observation: "A secret.",
          }))),
      ],
      [
        "emotionalBeats",
        (analysis) =>
          (analysis.emotionalBeats = Array.from({ length: 11 }, () => ({ moment: "A beat", emotion: "joy" as const }))),
      ],
      ["reusablePatterns", (analysis) => (analysis.reusablePatterns = repeat(7, "Pattern"))],
      ["weaknesses", (analysis) => (analysis.weaknesses = repeat(7, "Weakness"))],
      ["limitations", (analysis) => (analysis.limitations = repeat(5, "Limitation"))],
    ];
    for (const [path, change] of cases) expect(issuePaths(withChange(change))).toContain(path);

    const atLimit = withChange((analysis) => {
      analysis.characters = Array.from({ length: 8 }, () => character);
      analysis.limitations = repeat(4, "Limitation");
    });
    expect(parseDramaAnalysis(atLimit).success).toBe(true);
  });

  it("requires at least one character but allows empty observation lists", () => {
    expect(
      issuePaths(
        withChange((analysis) => {
          analysis.characters = [];
        }),
      ),
    ).toContain("characters");

    const empty = withChange((analysis) => {
      analysis.commercialElements = [];
      analysis.emotionalBeats = [];
      analysis.reusablePatterns = [];
      analysis.weaknesses = [];
      analysis.limitations = [];
      analysis.retention.cliffhangers = [];
    });
    expect(parseDramaAnalysis(empty).success).toBe(true);
  });

  it("strips unknown keys (e.g. scores the model wasn't asked for) instead of storing them", () => {
    const value = withChange((analysis) => {
      analysis.viralityScore = 97;
      (analysis.overview as Record<string, unknown>).predictedViews = "10M";
    });
    const result = parseDramaAnalysis(value);
    expect(result.success).toBe(true);
    expect(result.data).not.toHaveProperty("viralityScore");
    expect(result.data?.overview).not.toHaveProperty("predictedViews");
  });

  it("is the schema the parser uses", () => {
    expect(dramaAnalysisSchema.safeParse(sampleAnalysis()).success).toBe(true);
  });
});
