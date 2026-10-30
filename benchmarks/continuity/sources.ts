import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { parseStoredEpisodeScript } from "@/lib/ai/schemas/episode";
import { parseStoryBible } from "@/lib/ai/schemas/story";
import type { Season } from "@/lib/continuity/season";

/**
 * The real seasons the Script Doctor benchmark starts from: the datasets of
 * earlier live season-benchmark runs (benchmarks/runs/<runId>/datasets/
 * <model>/<genre>/: bible.json, episode-NN.json), re-validated on load. Read
 * only — a case works on its own copy.
 */

export type SourceSeason = { id: string; run: string; model: string; genre: string; season: Season };

export function loadSourceSeasons(outDir: string, runs: readonly string[]): SourceSeason[] {
  const seasons: SourceSeason[] = [];
  for (const run of runs) {
    const root = join(outDir, run, "datasets");
    if (!existsSync(root)) throw new Error(`No datasets in ${root}.`);
    for (const model of readdirSync(root).sort()) {
      for (const genre of readdirSync(join(root, model)).sort()) {
        const dir = join(root, model, genre);
        const bible = parseStoryBible(JSON.parse(readFileSync(join(dir, "bible.json"), "utf8")));
        if (!bible.success) throw new Error(`${dir}: invalid bible`);
        const files = readdirSync(dir).filter((name) => /^episode-\d{2}\.json$/.test(name)).sort();
        const episodes = files.map((name) => {
          const parsed = parseStoredEpisodeScript(JSON.parse(readFileSync(join(dir, name), "utf8")));
          if (!parsed.success) throw new Error(`${dir}/${name}: invalid script`);
          return { number: Number(name.slice(8, 10)), script: parsed.data, userText: null };
        });
        if (episodes.length < 3) continue;
        seasons.push({ id: `${run}/${model}/${genre}`, run, model, genre, season: { bible: bible.data, episodes } });
      }
    }
  }
  return seasons;
}
