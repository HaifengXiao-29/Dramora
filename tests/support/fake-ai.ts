/**
 * Scriptable fake AI provider for tests (no network, no API key). Queue the
 * responses or errors each call should produce; it records every request.
 */
import { AIError, type AIErrorCode } from "@/lib/ai/errors";
import type { AIProvider, StructuredRequest, StructuredResponse } from "@/lib/ai/provider";
import type { DramaAnalysis } from "@/lib/ai/schemas/drama-analysis";

type Step = { output: unknown } | { error: AIErrorCode } | { crash: Error };

export class FakeAIProvider implements AIProvider {
  readonly name = "fake";
  readonly model = "fake-model-1";
  requests: StructuredRequest[] = [];
  private steps: Step[] = [];
  /** Delay (ms) before answering, to let concurrent requests overlap. */
  latencyMs = 0;

  respondWith(output: unknown): this {
    this.steps.push({ output });
    return this;
  }

  failWith(code: AIErrorCode): this {
    this.steps.push({ error: code });
    return this;
  }

  crashWith(error: Error): this {
    this.steps.push({ crash: error });
    return this;
  }

  async generateStructured(request: StructuredRequest): Promise<StructuredResponse> {
    this.requests.push(request);
    if (this.latencyMs) await new Promise((resolve) => setTimeout(resolve, this.latencyMs));
    const step = this.steps.shift() ?? { output: sampleAnalysis() };
    if ("error" in step) throw new AIError(step.error, `fake ${step.error}`);
    if ("crash" in step) throw step.crash;
    return { output: step.output, model: this.model, usage: { inputTokens: 1200, outputTokens: 900 } };
  }
}

/** A complete, schema-valid analysis of a fictional drama. */
export function sampleAnalysis(): DramaAnalysis {
  return {
    overview: {
      title: "Signed in Rain",
      genre: "Romance / revenge",
      premise: "A courier signs a marriage contract to clear her father's debt, then learns who it was really for.",
      targetAudience: "Viewers of contract-marriage and revenge short dramas.",
      summary: "The analysis suggests the story relies on a forced deal in the first seconds and a reveal in the final shot.",
    },
    structure: {
      openingHook: "A forced deal in the first line: she is cornered before we learn her name.",
      setup: "Her father's debt and a stranger's offer.",
      incitingIncident: "She signs on the wet hood of the car.",
      centralConflict: "Her need to save her father against a contract she doesn't understand.",
      escalation: "The stranger's lawyer reveals the debt is larger than she was told.",
      midpoint: null,
      majorReversal: "The passenger is her ex-fiancé.",
      climax: null,
      ending: null,
      cliffhanger: "“Hello, Nora.”",
    },
    characters: [
      {
        name: "Nora",
        role: "Protagonist",
        goal: "Clear her father's debt",
        motivation: "Family loyalty",
        conflict: "Trapped by a contract",
        relationships: "Signed to Vance; formerly engaged to Theo",
        arc: "From cornered to suspicious",
      },
    ],
    retention: {
      openingMechanism: "A likely retention mechanism is the unanswered question of why the stranger chose her.",
      curiosityGaps: ["Who is the contract really for?"],
      emotionalPeaks: ["The signature in the rain"],
      conflictEscalation: ["The debt grows"],
      reveals: ["Theo in the back seat"],
      reversals: ["The ex-fiancé returns"],
      cliffhangers: ["The window lowers"],
      episodeEndingHooks: ["“Hello, Nora.”"],
    },
    pacing: {
      summary: "Fast open, slower middle, accelerating ending.",
      sceneDensity: "Three scenes in under two minutes.",
      informationDensity: "High in the opening.",
      conflictFrequency: "Conflict in every scene.",
      emotionalProgression: "Sympathy, curiosity, anger, anticipation.",
      slowSections: ["The office scene"],
      weakSections: ["The office scene repeats the opening's information"],
    },
    commercialElements: [{ element: "high_concept", observation: "A contract marriage under duress." }],
    emotionalBeats: [{ moment: "The signature", emotion: "sympathy" }],
    reusablePatterns: ["Open on a forced choice before introducing the character."],
    weaknesses: ["The middle scene repeats exposition."],
    limitations: ["The excerpt ends before the climax."],
  };
}
