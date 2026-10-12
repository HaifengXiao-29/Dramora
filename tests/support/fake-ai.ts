/**
 * Scriptable fake AI provider for tests (no network, no API key). Queue the
 * responses or errors each call should produce; it records every request.
 * Also: an in-memory per-user limiter for the AI quota (createFakeQuota).
 */
import { AIError, type AIErrorCode, type AIUsage } from "@/lib/ai/errors";
import { createAIQuota, type AIQuota, type AIQuotaLimiter } from "@/lib/ai/paid-operation";
import type { AIProvider, StructuredRequest, StructuredResponse } from "@/lib/ai/provider";
import { RETENTION_LINE_LISTS, type DramaAnalysis } from "@/lib/ai/schemas/drama-analysis";
import type { EpisodeScript, Scene } from "@/lib/ai/schemas/episode";
import type { EpisodeOutline, OutlineEpisode, StoryBible, StoryCharacter } from "@/lib/ai/schemas/story";
import { RATE_LIMITS } from "@/lib/config/rate-limits";

type Step = { output: unknown } | { error: AIErrorCode; usage?: AIUsage } | { crash: Error };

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

  /** Fails with `code`; `usage` = the provider answered (and billed) before the failure. */
  failWith(code: AIErrorCode, usage?: AIUsage): this {
    this.steps.push({ error: code, usage });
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
    if ("error" in step) throw new AIError(step.error, `fake ${step.error}`, step.usage ? { usage: step.usage } : undefined);
    if ("crash" in step) throw step.crash;
    return { output: step.output, model: this.model, usage: { inputTokens: 1200, outputTokens: 900 } };
  }
}

// ------------------------------------------------------------------ AI quota

/** RATE_LIMITS' numbers, as the fake limiter's defaults. */
const FAKE_LIMITS = {
  aiAttempts: RATE_LIMITS.aiAttempts.limit,
  aiFailures: RATE_LIMITS.aiFailures.limit,
  episodeEdits: RATE_LIMITS.episodeEdits.limit,
};
type LimitName = keyof typeof FAKE_LIMITS;

/** In-memory per-user counters with the same semantics as lib/rate-limit (no windows: nothing expires). */
export class FakeLimiter implements AIQuotaLimiter {
  limits: Record<LimitName, number> = { ...FAKE_LIMITS };
  private counts = new Map<string, number>();

  used(limit: LimitName, userId: string): number {
    return this.counts.get(`${limit}:${userId}`) ?? 0;
  }

  /** Sets how much of a limit a user has used. */
  setUsed(limit: LimitName, userId: string, count: number): this {
    this.counts.set(`${limit}:${userId}`, count);
    return this;
  }

  async isLimited(limit: "aiFailures", userId: string): Promise<boolean> {
    return this.used(limit, userId) >= this.limits[limit];
  }

  async consume(limit: LimitName, userId: string): Promise<boolean> {
    if (this.used(limit, userId) + 1 > this.limits[limit]) return false;
    this.counts.set(`${limit}:${userId}`, this.used(limit, userId) + 1);
    return true;
  }
}

/**
 * The real quota (createAIQuota) over a fake limiter. `countRunning` defaults
 * to "nothing else running"; services' tests pass one that counts their fake rows.
 */
export function createFakeQuota(
  options: { countRunning?: (userId: string, cap: number) => Promise<number>; maxRunning?: number; limiter?: FakeLimiter } = {},
): { quota: AIQuota; limiter: FakeLimiter } {
  const limiter = options.limiter ?? new FakeLimiter();
  const quota = createAIQuota({
    countRunning: options.countRunning ?? (async () => 0),
    limiter,
    maxRunning: options.maxRunning ?? RATE_LIMITS.aiInFlight.limit,
  });
  return { quota, limiter };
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

/**
 * An analysis as the provider writes it (PROVIDER_SCHEMAS.analyzeDrama): the
 * retention lists as text, one item per line.
 */
export function toProviderAnalysis(analysis: DramaAnalysis): Record<string, unknown> {
  const retention: Record<string, unknown> = { ...analysis.retention };
  for (const key of RETENTION_LINE_LISTS) retention[key] = analysis.retention[key].join("\n");
  return { ...analysis, retention };
}

// ------------------------------------------------------------- Story Generator

/** A schema-valid character (lib/ai/schemas/story.ts). */
export function sampleCharacter(name = "Mara Quinn"): StoryCharacter {
  return {
    name,
    role: "protagonist",
    personality: "Dry-witted, stubborn, quietly generous.",
    motivation: "Prove her late mother's lighthouse wasn't sold through fraud.",
    goal: "Win back the lighthouse before the auction at the end of the season.",
    weakness: "She trusts paperwork more than people.",
    relationships: [
      { name: "Elias Venn", relationship: "The developer who bought the lighthouse; her former mentor." },
      { name: "Juno Park", relationship: "Her best friend and the town's only notary." },
    ],
    arc: "From a loner who fights alone to a leader who lets the town fight with her.",
  };
}

/** A complete, schema-valid story bible of an original story (no names shared with sampleAnalysis()). */
export function sampleStoryBible(): StoryBible {
  return {
    overview: {
      title: "The Lighthouse Ledger",
      logline: "A stubborn archivist must expose her mentor's forged deed before the town's lighthouse is auctioned off.",
      genre: "Mystery / drama",
      tone: "Tense, warm, bittersweet",
      targetAudience: "Viewers of small-town mystery and family-secret short dramas.",
      premise: "Mara returns home to find the lighthouse her mother kept sold under a deed she knows is forged.",
      coreConflict: "Mara's need for the truth against the man who taught her everything she knows about records.",
      centralQuestion: "Will Mara save the lighthouse without destroying the town that depends on its buyer?",
    },
    characters: [
      sampleCharacter("Mara Quinn"),
      {
        name: "Elias Venn",
        role: "antagonist",
        personality: "Charming, patient, never raises his voice.",
        motivation: "Keep the town's future in his own hands.",
        goal: "Close the lighthouse sale before anyone checks the deed.",
        weakness: "He cannot admit he was ever wrong.",
        relationships: [{ name: "Mara Quinn", relationship: "His former apprentice, now his opponent." }],
        arc: "From respected benefactor to a man exposed by his own records.",
      },
      {
        name: "Juno Park",
        role: "ally",
        personality: "Cheerful, nosy, fiercely loyal.",
        motivation: "Keep her friend from leaving town again.",
        goal: "Find the original deed in the notary archive.",
        weakness: "She notarized a page she never read.",
        relationships: [{ name: "Mara Quinn", relationship: "Childhood best friend." }],
        arc: "From a bystander to the witness who turns the case.",
      },
    ],
    world: {
      setting: "A fog-bound fishing town on a northern coast, present day.",
      socialEnvironment: "Everyone owes Elias a favour; the lighthouse is the last thing the town owns together.",
      rules: ["A deed is valid only with the notary's seal and the keeper's signature."],
      context: null,
    },
    arc: {
      beginning: "Mara arrives for her mother's funeral and finds the lighthouse padlocked.",
      turningPoints: ["Mara finds her mother's signature traced in pencil.", "Juno admits she sealed the deed."],
      escalation: "Elias offers Mara a job that would bury the case; the town turns against her.",
      midpoint: "The original logbook proves the keeper never signed.",
      majorReversal: "Elias reveals Mara's mother asked him to sell.",
      climax: "At the auction, Mara reads the logbook's last entry aloud.",
      resolution: "The town buys the lighthouse back together; Elias leaves on the last ferry.",
      unresolvedThreads: ["Who sent Mara the anonymous letter?"],
    },
  };
}

/** A schema-valid outline episode with the given number. */
export function sampleOutlineEpisode(number: number): OutlineEpisode {
  return {
    number,
    title: `Episode ${number}: The Ledger Turns`,
    summary: `Mara follows the paper trail one step further in episode ${number}.`,
    hook: "A door slams on the lighthouse stairs.",
    conflict: "Elias blocks Mara's access to the archive.",
    majorEvents: ["Mara finds a torn receipt.", "Juno lies to protect her."],
    turningPoint: null,
    reveal: "The receipt is dated after her mother's death.",
    emotionalObjective: "Suspicion",
    cliffhanger: "Someone has been reading Mara's notes.",
  };
}

/** A schema-valid outline of `count` episodes numbered 1…count. */
export function sampleEpisodeOutline(count: number): EpisodeOutline {
  return { episodes: Array.from({ length: count }, (_, index) => sampleOutlineEpisode(index + 1)) };
}

/*
 * Story parts as large as they get: CJK text (3 UTF-8 bytes a character) at
 * `fill` (0…1) of every limit of lib/ai/schemas/story.ts, and every list at
 * its maximum count. Schema-valid at any fill; character names stay unique.
 */

const cjk = (max: number, fill: number) => "中".repeat(Math.max(1, Math.floor(max * fill)));
const cjkList = (count: number, max: number, fill: number) => Array.from({ length: count }, () => cjk(max, fill));

export function cjkCharacter(index: number, fill = 1): StoryCharacter {
  const name = `C${index}`;
  return {
    name: name + cjk(80 - name.length, fill),
    role: "ally",
    personality: cjk(300, fill),
    motivation: cjk(300, fill),
    goal: cjk(300, fill),
    weakness: cjk(300, fill),
    relationships: Array.from({ length: 6 }, () => ({ name: cjk(80, fill), relationship: cjk(200, fill) })),
    arc: cjk(400, fill),
  };
}

export function cjkStoryBible(fill = 1): StoryBible {
  return {
    overview: {
      title: cjk(120, fill),
      logline: cjk(300, fill),
      genre: cjk(60, fill),
      tone: cjk(120, fill),
      targetAudience: cjk(300, fill),
      premise: cjk(1000, fill),
      coreConflict: cjk(600, fill),
      centralQuestion: cjk(300, fill),
    },
    characters: Array.from({ length: 8 }, (_, index) => cjkCharacter(index, fill)),
    world: { setting: cjk(600, fill), socialEnvironment: cjk(600, fill), rules: cjkList(5, 300, fill), context: cjk(600, fill) },
    arc: {
      beginning: cjk(800, fill),
      turningPoints: cjkList(5, 400, fill),
      escalation: cjk(800, fill),
      midpoint: cjk(600, fill),
      majorReversal: cjk(600, fill),
      climax: cjk(600, fill),
      resolution: cjk(600, fill),
      unresolvedThreads: cjkList(5, 300, fill),
    },
  };
}

export function cjkOutlineEpisode(number: number, fill = 1): OutlineEpisode {
  return {
    number,
    title: cjk(120, fill),
    summary: cjk(600, fill),
    hook: cjk(300, fill),
    conflict: cjk(300, fill),
    majorEvents: cjkList(4, 240, fill),
    turningPoint: cjk(300, fill),
    reveal: cjk(300, fill),
    emotionalObjective: cjk(200, fill),
    cliffhanger: cjk(300, fill),
  };
}

export function cjkEpisodeOutline(count: number, fill = 1): EpisodeOutline {
  return { episodes: Array.from({ length: count }, (_, index) => cjkOutlineEpisode(index + 1, fill)) };
}

// ------------------------------------------------------------ Episode Generator

/**
 * A schema-valid scene with the given number (lib/ai/schemas/episode.ts), with
 * the characters of sampleStoryBible(): action lines have no speaker or
 * delivery, dialogue lines name their speaker.
 */
export function sampleScene(number: number): Scene {
  return {
    number,
    location: number % 2 === 1 ? "Lighthouse stairwell" : "Town archive",
    timeOfDay: number % 2 === 1 ? "night" : "day",
    characters: ["Mara Quinn", "Elias Venn"],
    summary: `Mara pushes one step closer to the forged deed in scene ${number}.`,
    lines: [
      { kind: "action", character: null, text: "Fog presses against the cracked window.", direction: null },
      { kind: "dialogue", character: "Mara Quinn", text: "You signed it after she died.", direction: "quiet, certain" },
      { kind: "dialogue", character: "Elias Venn", text: "Paper remembers what people forget.", direction: null },
    ],
    visualDirection: "Handheld close-up on Mara's hands turning the ledger page.",
    audioDirection: "Low foghorn under a ticking clock.",
    transition: number % 2 === 1 ? "Cut to" : null,
    sceneHook: `A light flickers on at the top of the stairs (scene ${number}).`,
  };
}

/** A schema-valid episode script of `sceneCount` scenes numbered 1…sceneCount. */
export function sampleEpisodeScript(sceneCount = 3): EpisodeScript {
  return {
    title: "The Ledger Turns",
    objective: "Mara proves the deed was signed after her mother's death.",
    openingHook: "A door slams on the lighthouse stairs.",
    scenes: Array.from({ length: sceneCount }, (_, index) => sampleScene(index + 1)),
    endingCliffhanger: "Someone has been reading Mara's notes.",
  };
}
