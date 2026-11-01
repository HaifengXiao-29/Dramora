import { createHash } from "node:crypto";

import { AMOUNT, TIMELINE, allLines, contextAfter, otherNumeral, statements, withLine, type BuiltCase, type Line, type SeededCase } from "@/benchmarks/continuity/cases";
import type { SourceSeason } from "@/benchmarks/continuity/sources";
import type { Season } from "@/lib/continuity/season";
import { STORY_LIMITS } from "@/lib/config/stories";

/**
 * Long-context degradation (workstream D; docs/continuity/next-stage-
 * adversarial-evaluation-plan.md §7). One season of STORY_LIMITS.episodesMax
 * (20) episodes is generated from an unseen seed; errors are seeded into its
 * first episodes and the SAME error is detected in the season cut to 5, 10
 * and 20 episodes — only the context grows. Long distances (9 and 15
 * episodes) exist only in the longer cuts. A clean cut of each length is the
 * control (natural flags per episode). 30 episodes is beyond the product's
 * limit and isn't tested on real data.
 */

export const LONG_CONTEXT_VERSION = "continuity-long-context-v1";
export const LENGTHS = [5, 10, 20] as const;

/** The first `episodes` episodes of a season (a copy). */
export function truncateSeason(season: Season, episodes: number): Season {
  return { bible: structuredClone(season.bible), episodes: structuredClone(season.episodes.filter((e) => e.number <= episodes)) };
}

type Pair = { from: number; to: number };

/** Fixed pairs (in every cut) and long ones (only where they fit). */
export const PAIRS: Pair[] = [
  { from: 1, to: 1 },
  { from: 1, to: 2 },
  { from: 1, to: 5 },
  { from: 1, to: 10 },
  { from: 1, to: 16 },
  { from: 5, to: 20 },
];

/** A fact stated in episode `from` (a value with its noun-phrase context), restated wrongly in episode `to`. */
function seedPair(season: Season, pair: Pair, salt: number): { season: Season; line: Line; before: string; after: string; injected: string; truth: string; source: Line } | null {
  const lines = allLines(season);
  const facts = [...statements(lines, TIMELINE).entries(), ...statements(lines, AMOUNT).entries()]
    .flatMap(([token, stated]) => stated.filter((s) => s.line.episode === pair.from).map((s) => ({ token, line: s.line, context: contextAfter(s.line.text, token) })))
    .filter((f) => f.context.length >= 2 && /[两三四五六七八九十]/.test(f.token));
  for (const fact of facts) {
    const digit = [...fact.token].find((c) => /[两三四五六七八九十]/.test(c))!;
    let n = salt;
    const wrong = fact.token.replace(digit, otherNumeral(() => ((n = (n * 9301 + 49297) % 233280) / 233280), digit));
    const targets = lines.filter((l) => l.episode === pair.to && l.ref !== fact.line.ref && !l.text.includes(fact.token));
    for (const target of targets) {
      const after = `${target.text}${target.kind === "dialogue" ? `${wrong}${fact.context}，我记得清清楚楚。` : `${wrong}${fact.context}的事又浮上心头。`}`;
      const next = withLine(season, target, after);
      if (next) return { season: next, line: target, before: target.text, after, injected: wrong, truth: fact.token, source: fact.line };
    }
  }
  return null;
}

export type LongContextCatalog = { version: string; sources: string[]; cases: SeededCase[]; shortfalls: { stratum: string; wanted: number; built: number }[]; sha256: string };

/**
 * The catalog: each pair seeded once into the full season, then cut to every
 * length that contains both episodes; plus one clean control per length.
 */
export function buildLongContextCatalog(source: SourceSeason): { catalog: LongContextCatalog; built: BuiltCase[] } {
  if (source.season.episodes.length < Math.max(...LENGTHS)) throw new Error(`The long-context season needs ${Math.max(...LENGTHS)} episodes (STORY_LIMITS.episodesMax = ${STORY_LIMITS.episodesMax}).`);
  const built: BuiltCase[] = [];
  const shortfalls: LongContextCatalog["shortfalls"] = [];
  PAIRS.forEach((pair, index) => {
    const seeded = seedPair(source.season, pair, index + 1);
    const lengths = LENGTHS.filter((length) => pair.to <= length);
    if (!seeded) {
      shortfalls.push({ stratum: `lc/d${pair.to - pair.from}`, wanted: lengths.length, built: 0 });
      return;
    }
    for (const length of lengths) {
      built.push({
        id: `LC-${String(length).padStart(2, "0")}-E${pair.from}E${pair.to}`,
        round: 1,
        kind: "positive",
        stratum: `lc/len${length}/d${pair.to - pair.from}`,
        sourceId: source.id,
        description: `long-context: "${seeded.truth}" stated in episode ${pair.from} (${seeded.source.ref}); episode ${pair.to} restates it as "${seeded.injected}" (${seeded.line.ref}); season cut to ${length} episodes.`,
        mutations: [
          {
            category: /年前|天前|个月前/.test(seeded.truth) ? "date_timeline" : "amount",
            ref: seeded.line.ref,
            before: seeded.before,
            after: seeded.after,
            injected: seeded.injected,
            truth: seeded.truth,
            establishedRefs: [seeded.source.ref],
            distance: pair.to === pair.from ? "same" : pair.to - pair.from === 1 ? "adjacent" : "distant",
          },
        ],
        userEditedEpisodes: [],
        protectedRefs: [seeded.source.ref],
        expectedRouting: "auto",
        season: truncateSeason(seeded.season, length),
      });
    }
  });
  const cases: SeededCase[] = built.map((entry) => {
    const { season, ...rest } = entry;
    void season;
    return rest;
  });
  const body = { version: LONG_CONTEXT_VERSION, sources: [source.id], cases, shortfalls };
  return { catalog: { ...body, sha256: createHash("sha256").update(JSON.stringify(body)).digest("hex") }, built };
}

/** The clean cuts (controls): natural flags per episode as the season grows. */
export function controlSeasons(source: SourceSeason): { id: string; length: number; season: Season }[] {
  return LENGTHS.map((length) => ({ id: `LC-CTRL-${String(length).padStart(2, "0")}`, length, season: truncateSeason(source.season, length) }));
}
