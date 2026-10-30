import type { AIProvider, StructuredRequest, StructuredResponse } from "@/lib/ai/provider";
import type { SeasonJudgement } from "@/lib/ai/schemas/benchmark";
import { sampleEpisodeOutline, sampleEpisodeScript, sampleStoryBible } from "@/tests/support/fake-ai";

/**
 * The demo provider (BENCH_DEMO=true): answers every benchmark operation with
 * the test fixtures (tests/support/fake-ai.ts), so the whole chain — files,
 * checks, report — runs without a key, a network call or any cost. It is how
 * the sample report and the pipeline tests are made; its scores mean nothing.
 */

const usage = (output: unknown) => ({ inputTokens: 4_000, outputTokens: Math.ceil(JSON.stringify(output).length / 3) });

function judgement(episodes: number): SeasonJudgement {
  const dimension = (score: number, reason: string) => ({ score, reason });
  return {
    coherence: dimension(4, "Demo judgement: the fixtures repeat one episode."),
    characters: dimension(4, "Demo judgement."),
    dialogue: dimension(3, "Demo judgement."),
    tension: dimension(3, "Demo judgement."),
    hooks: dimension(4, "Demo judgement."),
    transitions: Array.from({ length: Math.max(0, episodes - 1) }, (_, index) => ({
      fromEpisode: index + 1,
      pickedUp: index % 3 === 2 ? ("partial" as const) : ("yes" as const),
      note: "Demo transition.",
    })),
    issues: [{ episode: 1, dimension: "dialogue", quote: "Paper remembers what people forget.", problem: "Demo issue." }],
  };
}

export function createDemoProvider(model: string): AIProvider {
  return {
    name: "demo",
    model,
    async generateStructured(request: StructuredRequest): Promise<StructuredResponse> {
      let output: unknown;
      switch (request.operation) {
        case "generateStoryBible":
          output = sampleStoryBible();
          break;
        case "generateEpisodeOutline":
          output = sampleEpisodeOutline(Number(/exactly (\d+) episodes/.exec(request.prompt)?.[1] ?? 10));
          break;
        case "generateEpisodeScript":
          output = sampleEpisodeScript(3);
          break;
        case "draftCastLooks": {
          const cast = Number(/each of the (\d+) characters/.exec(request.prompt)?.[1] ?? 1);
          output = {
            characters: Array.from({ length: cast }, (_, index) => ({
              number: index + 1,
              appearance: "An adult in their thirties with a steady gaze.",
              wardrobe: "A weathered wool coat over dark clothes.",
              consistentTraits: "A brass key on a cord.",
            })),
            skipped: [],
          };
          break;
        }
        case "judgeBenchmarkSeason":
          output = judgement(Number(/review the (\d+) episode script/.exec(request.prompt)?.[1] ?? 1));
          break;
        default:
          throw new Error(`demo provider: no answer for ${request.operation}`);
      }
      return { output, model, usage: usage(output) };
    },
  };
}
