import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { sceneSchema } from "@/lib/ai/schemas/episode";
import { EPISODE_LIMITS, TIMES_OF_DAY } from "@/lib/config/episodes";
import { STORY_LIMITS } from "@/lib/config/stories";
import { VISUAL_BIBLE_LOCATION_DIGEST, VISUAL_BIBLE_LOCATION_LIMITS } from "@/lib/config/visual-bible";

/**
 * The locations migration (R-15 phase 2) states the configuration's limits
 * as SQL literals: its CHECK constraints, the per-story cap the insert guard
 * counts under the story's lock, and the apply function's input bounds. Read
 * from the migration itself, they must equal lib/config (and the episode
 * schema whose scenes the mappings snapshot).
 */

const DIR = join(process.cwd(), "supabase", "migrations");
const FILES = readdirSync(DIR)
  .filter((file) => file.endsWith(".sql"))
  .sort();
const LOCATION_FILES = FILES.filter((file) => file.endsWith("_media_locations.sql"));
const SQL = LOCATION_FILES.length === 1 ? readFileSync(join(DIR, LOCATION_FILES[0]), "utf8") : "";

/** The body of a function the migration defines. */
function functionBody(name: string, args = ""): string {
  const pattern = new RegExp(String.raw`create or replace function public\.${name}\(${args}[\s\S]*?as \$\$([\s\S]*?)\$\$;`);
  const match = pattern.exec(SQL);
  if (!match) throw new Error(`the migration defines no public.${name}()`);
  return match[1];
}

/** A table's definition (create table … );). */
function tableBody(name: string): string {
  const match = new RegExp(String.raw`create table public\.${name} \(([\s\S]*?)\n\);`).exec(SQL);
  if (!match) throw new Error(`the migration creates no public.${name}`);
  return match[1];
}

/** Every number a pattern captures (its first group), as numbers. */
function numbers(text: string, pattern: RegExp): number[] {
  return [...text.matchAll(pattern)].map((match) => Number(match[1]));
}

/** The longest string the scene's location field accepts. */
function sceneLocationMax(): number {
  const location = sceneSchema.shape.location;
  let max = 0;
  while (location.safeParse("x".repeat(max + 1)).success) max += 1;
  return max;
}

const ANONYMOUS_GUARD =
  "using ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)))\n" +
  "  with check ((select not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)));";

describe("the locations migration", () => {
  it("exists once and sorts after the visual bible's runs (Phase 1)", () => {
    expect(LOCATION_FILES).toHaveLength(1);
    const file = LOCATION_FILES[0];
    expect(file).toMatch(/^\d{14}_media_locations\.sql$/);
    expect(file > "20261013183208_visual_bible_runs.sql").toBe(true);
    // It is the newest migration of this phase: nothing else sorts after it yet.
    expect(FILES.indexOf(file)).toBeGreaterThan(FILES.indexOf("20261013183208_visual_bible_runs.sql"));
  });

  it("caps a story at VISUAL_BIBLE_LOCATION_LIMITS.perStory locations, under the story's lock", () => {
    expect(VISUAL_BIBLE_LOCATION_LIMITS.perStory).toBe(40);
    const guard = functionBody("media_locations_guard");
    expect(numbers(guard, /v_limit constant integer := (\d+);/g)).toEqual([VISUAL_BIBLE_LOCATION_LIMITS.perStory]);
    expect(guard).toMatch(/hint = 'media_location_limit'/);
    // The count follows the lock, and every insert takes it.
    const lock = guard.indexOf("pg_advisory_xact_lock(hashtextextended('public.media_locations:' || new.story_id::text, 0))");
    const count = guard.indexOf("select 1 from public.media_locations l where l.story_id = new.story_id limit v_limit");
    expect(lock).toBeGreaterThan(-1);
    expect(count).toBeGreaterThan(lock);
    // The trigger runs it on insert and update.
    expect(SQL).toMatch(
      /create trigger media_locations_guard\s+before insert or update on public\.media_locations\s+for each row execute function public\.media_locations_guard\(\);/,
    );
  });

  it("bounds a location's text by VISUAL_BIBLE_LOCATION_LIMITS (name, description, notes)", () => {
    expect(VISUAL_BIBLE_LOCATION_LIMITS).toMatchObject({ nameMax: 80, descriptionMax: 800, notesMax: 300 });
    const table = tableBody("media_locations");
    expect(numbers(table, /check \(char_length\(name\) between 1 and (\d+) and btrim\(name\) <> ''\)/g)).toEqual([
      VISUAL_BIBLE_LOCATION_LIMITS.nameMax,
    ]);
    // Lower-casing can lengthen a name: its key gets twice the bound.
    expect(numbers(table, /check \(char_length\(name_key\) between 1 and (\d+)/g)).toEqual([
      2 * VISUAL_BIBLE_LOCATION_LIMITS.nameMax,
    ]);
    expect(numbers(table, /check \(char_length\(description\) <= (\d+)\)/g)).toEqual([VISUAL_BIBLE_LOCATION_LIMITS.descriptionMax]);
    expect(numbers(table, /check \(char_length\(day_notes\) <= (\d+)\)/g)).toEqual([VISUAL_BIBLE_LOCATION_LIMITS.notesMax]);
    expect(numbers(table, /check \(char_length\(night_notes\) <= (\d+)\)/g)).toEqual([VISUAL_BIBLE_LOCATION_LIMITS.notesMax]);
    // What an extraction drafts fits what a user may type.
    expect(VISUAL_BIBLE_LOCATION_LIMITS.draftDescriptionMax).toBeLessThanOrEqual(VISUAL_BIBLE_LOCATION_LIMITS.descriptionMax);
    expect(VISUAL_BIBLE_LOCATION_LIMITS.draftNotesMax).toBeLessThanOrEqual(VISUAL_BIBLE_LOCATION_LIMITS.notesMax);
    // The key is the Phase 1 key: lower(btrim(name)), computed by the guard.
    expect(functionBody("media_locations_guard").match(/new\.name_key := lower\(btrim\(new\.name\)\);/g)).toHaveLength(2);
  });

  it("pins scene mappings to the episode schema's scenes (number, location text, time of day)", () => {
    const table = tableBody("media_location_scenes");
    expect(EPISODE_LIMITS.scenesMax).toBe(12);
    expect(numbers(table, /scene_number\s+integer not null check \(scene_number between 1 and (\d+)\)/g)).toEqual([
      EPISODE_LIMITS.scenesMax,
    ]);
    expect(sceneSchema.shape.number.safeParse(EPISODE_LIMITS.scenesMax).success).toBe(true);
    expect(sceneSchema.shape.number.safeParse(EPISODE_LIMITS.scenesMax + 1).success).toBe(false);

    // scene.location is text(120).
    expect(sceneLocationMax()).toBe(120);
    expect(numbers(table, /check \(char_length\(source_location\) <= (\d+)\)/g)).toEqual([sceneLocationMax()]);

    const times = /check \(source_time_of_day in \(([^)]*)\)\)/.exec(table)?.[1];
    expect(times, "the time-of-day check").toBeTruthy();
    const values = [...(times as string).matchAll(/'([^']*)'/g)].map((match) => match[1]);
    expect(values).toEqual(TIMES_OF_DAY.map((time) => time.value));
    expect(sceneSchema.shape.timeOfDay.options).toEqual(TIMES_OF_DAY.map((time) => time.value));
  });

  it("bounds the apply function's input by the configuration", () => {
    const apply = functionBody("media_apply_location_extraction");
    expect(numbers(apply, /v_new_max constant integer := (\d+);/g)).toEqual([VISUAL_BIBLE_LOCATION_LIMITS.newPerRun]);
    // Every scene of an outline: 20 episodes × 12 scenes, the digest's group bound.
    const scenesMax = STORY_LIMITS.episodesMax * EPISODE_LIMITS.scenesMax;
    expect(scenesMax).toBe(VISUAL_BIBLE_LOCATION_DIGEST.groupsMax);
    expect(numbers(apply, /v_scenes_max constant integer := (\d+);/g)).toEqual([scenesMax]);
    expect(numbers(apply, /not between 1 and (\d+)/g)).toEqual([EPISODE_LIMITS.scenesMax]);
    // Mapped and unplaced scenes together are at most a story's scenes, so the stored
    // counts always fit locationsRunResultSchema (validated again on read).
    expect(apply).toContain("or p_unplaced_scenes > v_scenes_max - jsonb_array_length(p_scenes) then");
  });

  it("orders its locks so a merge, a rename, a removal and an extraction never deadlock", () => {
    // scripts/db/media-concurrency.sh tests 9 and 10 race them.
    const merge = functionBody("media_merge_locations");
    // A rename locks its row and then takes the story's advisory lock: a merge must not hold
    // that lock while it waits for a row.
    expect(merge).not.toMatch(/pg_advisory/);
    // Its two rows in id order: the source FOR UPDATE, the target FOR KEY SHARE.
    expect(merge).toContain("if p_source_id < p_target_id then");
    expect(merge.match(/for update;/g)).toHaveLength(2);
    expect(merge.match(/for key share;/g)).toHaveLength(2);
    // The rename's advisory lock comes after its row lock (the trigger runs on the locked row).
    expect(functionBody("media_locations_guard")).toMatch(
      /if new\.name_key is distinct from old\.name_key then[\s\S]*?pg_advisory_xact_lock/,
    );

    const apply = functionBody("media_apply_location_extraction");
    // The location a reused name finds is locked like the saved ones: a removal in progress is
    // waited for (then a new location is made) instead of failing the scene rows' foreign key.
    expect(apply).toMatch(/where l\.story_id = v_run\.story_id and l\.name_key = v_key\s+for key share of l;/);
    // Scene rows go in (script version, scene) order.
    expect(apply).toMatch(
      /select s from jsonb_array_elements\(p_scenes\) s\s+order by \(s ->> 'episodeVersionId'\)::uuid, \(s ->> 'sceneNumber'\)::integer/,
    );
  });

  it("adds the run kind 'locations' and keeps a target only for a character redraft", () => {
    expect(SQL).toMatch(/drop constraint visual_bible_runs_kind_check;/);
    expect(SQL).toMatch(/check \(kind in \('cast_looks', 'character_look', 'locations'\)\)/);
    // visual_bible_runs_target_matches_kind stays as Phase 1 made it (a locations run has no target).
    expect(SQL).not.toMatch(/(drop|add) constraint visual_bible_runs_target_matches_kind/);
  });

  it("gives every new table RLS, an owner read policy, the byte-identical anonymous guard and no user writes", () => {
    const phaseOne = readFileSync(join(DIR, "20261013183208_visual_bible_runs.sql"), "utf8");
    expect(phaseOne).toContain(ANONYMOUS_GUARD);
    for (const table of ["media_locations", "media_location_scenes"]) {
      expect(SQL).toContain(`alter table public.${table} enable row level security;`);
      expect(SQL).toContain(`revoke all on table public.${table} from public, anon, authenticated;`);
      expect(SQL).toContain(`grant select, insert, update, delete on table public.${table} to service_role;`);
      expect(SQL).toContain(`create policy "Anonymous sessions have no access"\n  on public.${table}\n  as restrictive\n  for all\n  to authenticated\n  ${ANONYMOUS_GUARD}`);
      expect(SQL).toMatch(new RegExp(String.raw`grant select \([^)]*\) on public\.${table} to authenticated;`));
      expect(SQL).not.toMatch(new RegExp(String.raw`grant (insert|update|delete)[^;]*on (table )?public\.${table} to authenticated`));
    }
  });

  it("makes both functions server-only SECURITY DEFINER functions with an empty search_path", () => {
    const signatures = {
      media_apply_location_extraction: "uuid, uuid, jsonb, jsonb, integer, text, integer, integer, integer",
      media_merge_locations: "uuid, uuid, uuid, integer",
    };
    for (const [name, args] of Object.entries(signatures)) {
      const definition = new RegExp(
        String.raw`create or replace function public\.${name}\([\s\S]*?\)\s+returns jsonb\s+language plpgsql\s+security definer\s+set search_path = ''\s+as \$\$`,
      );
      expect(SQL, name).toMatch(definition);
      expect(SQL, name).toContain(`revoke all on function public.${name}(${args})`);
      expect(SQL, name).toMatch(new RegExp(String.raw`revoke all on function public\.${name}\(${args}\)\s+from public, anon, authenticated;`));
      expect(SQL, name).toMatch(new RegExp(String.raw`grant execute on function public\.${name}\(${args}\)\s+to service_role;`));
    }
  });

  it("names the refusals the service maps (distinct P0001 hints)", () => {
    const merge = functionBody("media_merge_locations");
    for (const hint of ["media_location_changed", "media_location_not_found", "media_location_merge_story", "media_location_merge_input"]) {
      expect(merge, hint).toContain(`hint = '${hint}'`);
    }
    const apply = functionBody("media_apply_location_extraction");
    for (const hint of ["media_location_apply_input", "media_location_apply_run", "media_location_apply_settled"]) {
      expect(apply, hint).toContain(`hint = '${hint}'`);
    }
    // A saved location's text is never changed by an extraction: the function never updates a location.
    expect(apply).not.toMatch(/update public\.media_locations/);
    // A row written meanwhile wins.
    expect(apply).toContain("on conflict (episode_version_id, scene_number) do nothing;");
    const scenes = functionBody("media_location_scenes_guard");
    for (const hint of [
      "media_location_scene_version",
      "media_location_scene_scene",
      "media_location_scene_snapshot",
      "media_location_scene_immutable",
      "media_location_scene_no_location",
      "media_location_run",
    ]) {
      expect(scenes, hint).toContain(`hint = '${hint}'`);
    }
    expect(functionBody("media_locations_guard")).toContain("hint = 'media_location_immutable'");
  });
});
