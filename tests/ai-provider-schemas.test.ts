import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createAnthropicProvider } from "@/lib/ai/anthropic";
import { AI_OPERATIONS, type AIOperationName } from "@/lib/ai/operations";
import {
  RETENTION_LINE_LISTS,
  dramaAnalysisProviderSchema,
  dramaAnalysisSchema,
  fromProviderAnalysis,
  parseGeneratedAnalysis,
  splitLines,
} from "@/lib/ai/schemas/drama-analysis";
import { PROVIDER_SCHEMAS } from "@/lib/ai/schemas/provider";
import { STORABLE_TEXT_MESSAGE } from "@/lib/ai/schemas/text";
import { sampleAnalysis, toProviderAnalysis } from "@/tests/support/fake-ai";

/**
 * The JSON schema every paid AI operation sends the provider (review item
 * R-13). The provider compiles it into a grammar and refuses one that is too
 * large ("The compiled grammar is too large…", HTTP 400): the Drama
 * Analyzer's full schema was refused on the first real call. No documented
 * number predicts it — 24 bare string arrays compiled while the analysis
 * schema was refused with 13 arrays (and compiled with 12) — so each schema
 * is pinned exactly as the adapter sends it, as it was verified.
 *
 * Verified 2026-10-11 with max_tokens: 1 compile checks through
 * lib/ai/anthropic.ts (accepted = stopped at max_tokens; a refusal is a 400):
 * every operation on every model in SUPPORTED_MODELS (claude-sonnet-5-5,
 * claude-opus-5-5, claude-fable-5-1). The visual bible's looks operations
 * (R-15) were checked the same way on 2026-10-13, and its locations operation
 * (extractLocations) on 2026-10-18.
 *
 * A failure here means a provider schema changed — its zod schema, or the zod
 * or Anthropic SDK version that renders it. Check the new schema against the
 * real API the same way, on every supported model (max_tokens: 1, a few input
 * tokens; never a full generation without the product owner's approval),
 * before updating its pin. A model added to SUPPORTED_MODELS needs the same
 * check of every schema.
 */

type Shape = {
  /** UTF-8 bytes of the JSON sent. */
  bytes: number;
  /** Of the JSON sent: any change at all, descriptions included. */
  sha256: string;
  objects: number;
  properties: number;
  /** Properties not in their object's `required`: documented limit 24 per request. */
  optional: number;
  arrays: number;
  /** anyOf or type lists (e.g. a nullable string): documented limit 16 per request. */
  unions: number;
};

const VERIFIED: Record<AIOperationName, Shape> = {
  analyzeDrama: {
    bytes: 6972,
    sha256: "f86b041026e619f59f0bac9e4f294bd0946a15ccbddfc7169098cb255c539be7",
    objects: 8,
    properties: 51,
    optional: 0,
    arrays: 8,
    unions: 5,
  },
  generateStoryBible: {
    bytes: 4131,
    sha256: "68320dd1c4ac9878278c714ce82fe923530e59b94dfb68a93c8603cab24dbf5f",
    objects: 6,
    properties: 34,
    optional: 0,
    arrays: 5,
    unions: 1,
  },
  generateEpisodeOutline: {
    bytes: 1491,
    sha256: "91da2be939dae7c203c7ac9305c5dade93ceff84b87a70bd5fc8fa05f20b98e8",
    objects: 2,
    properties: 11,
    optional: 0,
    arrays: 2,
    unions: 2,
  },
  regenerateStoryCharacter: {
    bytes: 1364,
    sha256: "932f65318734d561b4c8c58d5ccb6a85b1778076cb1394a287ca24fdef24c930",
    objects: 3,
    properties: 11,
    optional: 0,
    arrays: 1,
    unions: 0,
  },
  regenerateOutlineEpisode: {
    bytes: 1379,
    sha256: "e50f034d8cb563dac84605674fe80d9dde96514473aa5d1d1bc18927a322f00d",
    objects: 2,
    properties: 11,
    optional: 0,
    arrays: 1,
    unions: 2,
  },
  generateEpisodeScript: {
    bytes: 2559,
    sha256: "ba44c06fb681993545e636621eb77a918e151d5eaba2da8fa6cce30f0aaf74fa",
    objects: 3,
    properties: 19,
    optional: 0,
    arrays: 3,
    unions: 4,
  },
  regenerateEpisodeScene: {
    bytes: 1980,
    sha256: "63f90f402cd464bda02f861dca14aea7e92702afe11b80964286089f98f251d1",
    objects: 3,
    properties: 15,
    optional: 0,
    arrays: 2,
    unions: 4,
  },
  regenerateEpisodeDialogue: {
    bytes: 668,
    sha256: "4546ad7632a7f2b3559b9d38dc3e96974b4275a2005976b513d5e2a3038bac1b",
    objects: 2,
    properties: 4,
    optional: 0,
    arrays: 1,
    unions: 1,
  },
  // R-15: both looks operations send the same schema (lib/ai/schemas/visual-bible.ts); checked 2026-10-13.
  draftCastLooks: {
    bytes: 1373,
    sha256: "2c0ff0d84e9caa5418ead58408b7bdecdf6aac8d22904390b87b3b132f52dc6a",
    objects: 2,
    properties: 6,
    optional: 0,
    arrays: 2,
    unions: 0,
  },
  redraftCharacterLook: {
    bytes: 1373,
    sha256: "2c0ff0d84e9caa5418ead58408b7bdecdf6aac8d22904390b87b3b132f52dc6a",
    objects: 2,
    properties: 6,
    optional: 0,
    arrays: 2,
    unions: 0,
  },
  extractLocations: {
    bytes: 2014,
    sha256: "759ad69c32e8926f6c4201e152751b0df742e93ed7db8e871097c5ec5f70fc50",
    objects: 2,
    properties: 8,
    optional: 0,
    arrays: 3,
    unions: 0,
  },
  // The benchmark judge (benchmarks/; not a product operation). Compile-checked 2026-10-29 on every
  // supported model with `npm run bench:compile-check` (benchmarks/compile-checks.ts), all accepted; the
  // runner calls the judge only while benchmarks/compile-checks.json records a pass for this exact hash.
  judgeBenchmarkSeason: {
    bytes: 2196,
    sha256: "cb0de5a11e87aaf63795ca0d58d052002c9b9491788b6d650c811dad9cd7c771",
    objects: 8,
    properties: 24,
    optional: 0,
    arrays: 2,
    unions: 0,
  },
  // Script Doctor V2 (benchmark only; 2026-10-29). PROVISIONAL until `npm run bench:compile-check`
  // records an accepted max_tokens: 1 check of these exact schemas (benchmarks/compile-checks.json);
  // the benchmark refuses to call them before that.
  detectContinuity: { bytes: 2175, sha256: "d79ccf5d93c09eaf8bc1dd99007955a5fae9e9b30af4f3eea5d003f61054a22e", objects: 3, properties: 12, optional: 0, arrays: 2, unions: 0 },
  repairContinuity: { bytes: 1899, sha256: "f0e262bc2b2a14c83f3bd57ea1d9a79ca5b9f453bf6bb8fc158900029933f66c", objects: 3, properties: 11, optional: 0, arrays: 3, unions: 0 },
  // Next-stage benchmark (2026-10-30): compile check accepted on Sonnet 5.5 and Opus 5.5 on 2026-10-31
  // (benchmarks/compile-checks.json); the benchmark refuses it on any other model.
  adjudicateContinuity: { bytes: 1213, sha256: "1ba04ee1849c5716031f4d41b79e4e8e1c9b118e823b3cd572d2bac3324aa6b9", objects: 2, properties: 7, optional: 0, arrays: 1, unions: 0 },
  evaluateContinuity: { bytes: 2719, sha256: "3cfab885e629288a3023efaaa68e8c14b2fa1f24c5ba8f9fbe6d757c7083a106", objects: 5, properties: 19, optional: 0, arrays: 4, unions: 0 },
};

/**
 * Below the 13 arrays with which the analysis schema was refused (it compiled
 * with 12): a guard with some room, not the provider's actual limit.
 */
const MAX_ARRAYS = 10;
/** The provider's documented limit (structured outputs, "Schema complexity limits"; optional properties: 24). */
const MAX_UNIONS = 16;

function shapeOf(schema: unknown): Shape {
  const json = JSON.stringify(schema);
  const shape: Shape = {
    bytes: Buffer.byteLength(json, "utf8"),
    sha256: createHash("sha256").update(json).digest("hex"),
    objects: 0,
    properties: 0,
    optional: 0,
    arrays: 0,
    unions: 0,
  };
  // Counted per use, as the model sees the schema: a $ref is visited where it is used, $defs never on its own.
  const defs = ((schema as { $defs?: Record<string, unknown> }).$defs ?? {}) as Record<string, unknown>;
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (typeof node !== "object" || node === null) return;
    const entry = node as Record<string, unknown>;
    if (typeof entry.$ref === "string") {
      const target = defs[entry.$ref.replace(/^#\/\$defs\//, "")];
      if (target === undefined) throw new Error(`Unresolved $ref ${entry.$ref}`);
      return visit(target);
    }
    if (entry.type === "object") {
      const keys = Object.keys((entry.properties as object | undefined) ?? {});
      const required = new Set((entry.required as string[] | undefined) ?? []);
      shape.objects++;
      shape.properties += keys.length;
      shape.optional += keys.filter((key) => !required.has(key)).length;
    }
    if (entry.type === "array") shape.arrays++;
    if (Array.isArray(entry.anyOf) || Array.isArray(entry.type)) shape.unions++;
    for (const [key, child] of Object.entries(entry)) if (key !== "$defs") visit(child);
  };
  visit(schema);
  return shape;
}

/** The output_config.format schema the Anthropic adapter sends for `schema` (over a fake client). */
async function sentSchema(schema: z.ZodType): Promise<unknown> {
  const create = vi.fn().mockResolvedValue({
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-test-model",
    content: [{ type: "text", text: "{}", citations: null }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  });
  const client = { messages: { create } } as unknown as NonNullable<Parameters<typeof createAnthropicProvider>[1]>;
  const provider = createAnthropicProvider({ provider: "anthropic", model: "claude-test-model", apiKey: "sk-ant-test-key" }, client);
  await provider.generateStructured({
    operation: "test",
    system: "s",
    prompt: "p",
    schema,
    maxOutputTokens: 1,
    temperature: null,
    effort: "low",
    timeoutMs: 1_000,
  });
  return create.mock.calls[0][0].output_config.format.schema;
}

const OPERATIONS = Object.keys(AI_OPERATIONS) as AIOperationName[];

describe("provider schemas", () => {
  it("has one for every paid AI operation, and a verified pin for each", () => {
    expect(Object.keys(PROVIDER_SCHEMAS).sort()).toEqual([...OPERATIONS].sort());
    expect(Object.keys(VERIFIED).sort()).toEqual([...OPERATIONS].sort());
  });

  it.each(OPERATIONS)("%s: the adapter sends exactly the verified JSON schema", async (operation) => {
    const shape = shapeOf(await sentSchema(PROVIDER_SCHEMAS[operation]));
    expect(shape, `${operation}'s provider schema changed: compile-check it against the real API (max_tokens: 1) before updating the pin`).toEqual(
      VERIFIED[operation],
    );
  });

  it.each(OPERATIONS)("%s: stays within the provider's limits and our array guard", async (operation) => {
    const shape = shapeOf(await sentSchema(PROVIDER_SCHEMAS[operation]));
    // Every field required: each optional one roughly doubles part of the grammar.
    expect(shape.optional).toBe(0);
    expect(shape.unions).toBeLessThanOrEqual(MAX_UNIONS);
    expect(shape.arrays).toBeLessThanOrEqual(MAX_ARRAYS);
  });

  it("would catch the schema the provider refused: the full analysis schema has 15 arrays", async () => {
    const shape = shapeOf(await sentSchema(dramaAnalysisSchema));
    expect(shape.arrays).toBe(15);
    expect(shape.arrays).toBeGreaterThan(MAX_ARRAYS);
    expect(shape.sha256).not.toBe(VERIFIED.analyzeDrama.sha256);
  });
});

describe("the Drama Analyzer's provider schema", () => {
  const full = dramaAnalysisSchema.shape;
  const provider = dramaAnalysisProviderSchema.shape;

  it("is the full schema except the retention lists, which are text", () => {
    expect(Object.keys(provider)).toEqual(Object.keys(full));
    for (const key of Object.keys(full) as (keyof typeof full)[]) {
      if (key !== "retention") expect(provider[key], key).toBe(full[key]);
    }
    const retention = provider.retention.shape;
    expect(Object.keys(retention)).toEqual(Object.keys(full.retention.shape));
    expect(RETENTION_LINE_LISTS).toEqual([
      "curiosityGaps",
      "emotionalPeaks",
      "conflictEscalation",
      "reveals",
      "reversals",
      "cliffhangers",
      "episodeEndingHooks",
    ]);
    for (const key of Object.keys(retention) as (keyof typeof retention)[]) {
      if ((RETENTION_LINE_LISTS as readonly string[]).includes(key)) {
        expect(z.toJSONSchema(retention[key]), key).toMatchObject({ type: "string" });
        // The stored list's limits, which the model only reads (the provider doesn't enforce lengths).
        const stored = z.toJSONSchema(full.retention.shape[key as keyof typeof full.retention.shape]) as {
          maxItems: number;
          items: { maxLength: number };
        };
        expect(stored.maxItems, key).toBe(6);
        expect(retention[key].description, key).toContain(
          `at most ${stored.maxItems} lines of at most ${stored.items.maxLength} characters each`,
        );
      } else {
        expect(retention[key], key).toBe(full.retention.shape[key as keyof typeof full.retention.shape]);
      }
    }
  });

  it("decodes an answer in the provider's shape into the stored analysis", () => {
    const result = parseGeneratedAnalysis(toProviderAnalysis(sampleAnalysis()));
    expect(result.success).toBe(true);
    expect(result.data).toEqual(sampleAnalysis());
  });

  it("splits lines: trimmed, blank lines dropped, any line break, empty text = no items", () => {
    expect(splitLines("  one \r\ntwo\rthree\n\n   \nfour  ")).toEqual(["one", "two", "three", "four"]);
    expect(splitLines("five\u2028six\u2029seven\u0085eight")).toEqual(["five", "six", "seven", "eight"]);
    expect(splitLines("")).toEqual([]);
    expect(splitLines(" \n \r\n")).toEqual([]);
  });

  it("drops one leading list marker the model may write despite the description", () => {
    expect(splitLines("- one\n* two\n• three\n1. four\n2) five\n– six")).toEqual(["one", "two", "three", "four", "five", "six"]);
    // Only a marker followed by a space, only one, and a line that is only a marker is no item.
    expect(splitLines("-1 point\n3.5 seconds in\n- - nested\n-\n- \n2.")).toEqual(["-1 point", "3.5 seconds in", "- nested"]);
    expect(splitLines("Episode 2. The reveal")).toEqual(["Episode 2. The reveal"]);
  });

  it("decodes only the line lists, only when they are text, and leaves everything else to the full schema", () => {
    const answer = toProviderAnalysis(sampleAnalysis());
    (answer.retention as Record<string, unknown>).reveals = ["already a list"];
    const decoded = fromProviderAnalysis(answer) as { retention: Record<string, unknown>; weaknesses: unknown };
    expect(decoded.retention.reveals).toEqual(["already a list"]);
    expect(decoded.retention.curiosityGaps).toEqual(sampleAnalysis().retention.curiosityGaps);
    expect(decoded.retention.openingMechanism).toBe(sampleAnalysis().retention.openingMechanism);
    expect(decoded.weaknesses).toEqual(sampleAnalysis().weaknesses);
    // Not an analysis at all: unchanged, and refused by the full schema.
    for (const value of [null, "text", [], 3, { retention: "text" }, { retention: [] }]) {
      expect(fromProviderAnalysis(value)).toEqual(value);
      expect(parseGeneratedAnalysis(value).success).toBe(false);
    }
  });

  it("never weakens validation: the decoded lists keep the full schema's limits", () => {
    const issuesFor = (key: (typeof RETENTION_LINE_LISTS)[number], text: string) => {
      const answer = toProviderAnalysis(sampleAnalysis());
      (answer.retention as Record<string, unknown>)[key] = text;
      return parseGeneratedAnalysis(answer).error?.issues ?? [];
    };

    // At most 6 items.
    expect(issuesFor("reversals", Array.from({ length: 7 }, (_, i) => `Reversal ${i + 1}`).join("\n"))).toEqual([
      expect.objectContaining({ code: "too_big", path: ["retention", "reversals"] }),
    ]);
    expect(issuesFor("reversals", Array.from({ length: 6 }, (_, i) => `Reversal ${i + 1}`).join("\n"))).toEqual([]);
    // At most 300 characters an item.
    expect(issuesFor("cliffhangers", `short\n${"x".repeat(301)}`)).toEqual([
      expect.objectContaining({ code: "too_big", path: ["retention", "cliffhangers", 1] }),
    ]);
    expect(issuesFor("cliffhangers", "x".repeat(300))).toEqual([]);
    // Storable text only.
    expect(issuesFor("reveals", "fine\nnot\u0000fine")).toEqual([
      expect.objectContaining({ code: "custom", path: ["retention", "reveals", 1], message: STORABLE_TEXT_MESSAGE }),
    ]);
    // Text that isn't a list's items stays invalid: a list where the full schema wants text, a missing field.
    const answer = toProviderAnalysis(sampleAnalysis());
    (answer.retention as Record<string, unknown>).openingMechanism = ["a list"];
    delete (answer.retention as Record<string, unknown>).episodeEndingHooks;
    expect(parseGeneratedAnalysis(answer).error?.issues.map((issue) => issue.path)).toEqual([
      ["retention", "openingMechanism"],
      ["retention", "episodeEndingHooks"],
    ]);
  });
});
