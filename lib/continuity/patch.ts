import { SCREENPLAY_MAX, parseEpisodeScript, type EpisodeScript } from "@/lib/ai/schemas/episode";
import { EPISODE_LIMITS } from "@/lib/config/episodes";
import { renderScreenplay } from "@/lib/episodes/screenplay";
import { bibleStrings, episodeEntries, foldWidth, lineRef, sceneRef, episodeRef, textRef, type Season, type SeasonEntry } from "@/lib/continuity/season";

/**
 * Applying the Script Doctor's patches — deterministic, no model. A patch
 * replaces the exact words `original` with `replacement` inside ONE
 * patchable place (a ref). It is applied only when every guard holds:
 *
 * - the ref exists and may be patched (never BIBLE, a scene's location, a
 *   title, a speaker or a structure);
 * - no other patch in the batch targets the same place (conflict → none of them);
 * - it doesn't need approval, or was approved: an episode's opening hook,
 *   objective or ending, a patch the model marked major, a patch that
 *   removes a cast member's name (it would change who does or owns
 *   something), and the guards of guardReason() — a fix toward the
 *   less-stated (or equally stated) wording, a deletion, a user-edited episode,
 *   a flashback or memory;
 * - after the batch, its removed words no longer stand elsewhere in its
 *   episode (otherwise it is incomplete: taken back, needs approval);
 * - `original` occurs exactly once in the place as it is NOW (zero → stale:
 *   the text changed since the patch was made; more → ambiguous) — compared
 *   with punctuation width folded (foldWidth: "，" and "," match), the words exactly;
 * - applying it again changes nothing (already applied → no-op);
 * - the episode still validates and fits its limits afterwards.
 *
 * Nothing else changes: scenes, lines, speakers, order and every other field
 * stay byte-for-byte the same, which diffSeasons() verifies on every
 * application (any change outside an applied patch's place is "collateral").
 * In a user-edited episode only the matched words of that one text line change.
 */

/**
 * The version of the guards below, recorded with every benchmark result.
 * Bump it whenever a guard's rule changes. guards-v2 (2026-10-30): the
 * less-stated value, deletion, rewrite, user-edited episode, story bible and
 * incomplete-fix guards of benchmarks/continuity/findings-2026-10-30.md.
 * guards-v3 (2026-11-01): also a value fix between two values the season
 * states equally often (G-1, benchmarks/continuity/findings-2026-11-01-workstream-c.md).
 * guards-v4 (2026-11-01): such a tie is not held when the story bible breaks
 * it (states the new value and not the old one).
 * guards-v5 (2026-11-01): a patch into a flashback or memory — its own text or
 * its scene marked 闪回 / 回忆 / flashback — needs approval (ADV-11).
 */
export const GUARD_VERSION = "guards-v5";

export type PatchRisk = "minor" | "major";

export type Patch = {
  id: string;
  issueId: string;
  targetRef: string;
  original: string;
  replacement: string;
  reason: string;
  evidenceRefs: string[];
  risk: PatchRisk;
};

export type PatchStatus =
  | "applied"
  | "already_applied"
  | "stale"
  | "ambiguous"
  | "conflict"
  | "unknown_ref"
  | "not_patchable"
  | "needs_approval"
  | "invalid"
  | "invalid_result";

export type PatchDecision = { patchId: string; targetRef: string; status: PatchStatus; detail: string | null };

export type FieldChange = { ref: string; field: string; before: string; after: string };

export type ApplyResult = {
  season: Season;
  decisions: PatchDecision[];
  /** Every field that changed. */
  changes: FieldChange[];
  /** Changes outside the places of applied patches (must always be empty). */
  collateral: FieldChange[];
};

/** The longest text each kind of place may hold (the script schema's limits). */
const FIELD_MAX: Record<string, number> = { opening: 300, objective: 300, ending: 300, summary: 300, visual: 400, hook: 240, line: 400, text: 2_000 };

function occurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) count += 1;
  return count;
}

/** Cast names in `text` (the bible's characters). */
function castIn(text: string, cast: readonly string[]): Set<string> {
  return new Set(cast.filter((name) => name && text.includes(name)));
}

function entryIndex(season: Season): Map<string, SeasonEntry> {
  const index = new Map<string, SeasonEntry>();
  for (const episode of season.episodes) for (const entry of episodeEntries(episode)) index.set(entry.ref, entry);
  return index;
}

/** Writes `value` into the place `entry` names, in a working copy of the season. */
function writeEntry(season: Season, entry: SeasonEntry, value: string): void {
  const episode = season.episodes.find((e) => e.number === entry.episode)!;
  if (entry.kind === "text") {
    const lines = episode.userText!.split("\n");
    lines[entry.line! - 1] = value;
    episode.userText = lines.join("\n");
    return;
  }
  const script = episode.script;
  const scene = entry.scene === null ? null : script.scenes.find((s) => s.number === entry.scene)!;
  switch (entry.kind) {
    case "opening":
      script.openingHook = value;
      break;
    case "objective":
      script.objective = value;
      break;
    case "ending":
      script.endingCliffhanger = value;
      break;
    case "summary":
      scene!.summary = value;
      break;
    case "visual":
      scene!.visualDirection = value;
      break;
    case "hook":
      scene!.sceneHook = value;
      break;
    case "line":
      scene!.lines[entry.line! - 1].text = value;
      break;
    default:
      throw new Error(`not patchable: ${entry.ref}`);
  }
}

/** Whether an episode is still valid after patching (the script schema and the stored limits). */
function episodeValid(script: EpisodeScript, userText: string | null): boolean {
  if (userText !== null) return userText.trim().length > 0 && userText.length <= EPISODE_LIMITS.scriptTextMax;
  return parseEpisodeScript(script).success && renderScreenplay(script).length <= SCREENPLAY_MAX;
}

/** Characters of a value ("八千万", "四年前", "三十五岁"): a changed digit is widened to the whole value. */
const VALUE_CHAR = /[零〇一二两三四五六七八九十百千万亿0-9年月天日岁前后个半点分]/;
/** Characters a value may start with: widening to the left stops at anything else ("今年三十七岁" → "三十七岁"). */
const NUMERAL_CHAR = /[零〇一二两三四五六七八九十百千万亿0-9]/;
const NUMERAL = /[零〇一二两三四五六七八九十百千0-9]/;
/** Taking out this many characters or more rewrites a passage rather than fixing it (a value is far shorter). */
const REWRITE_MIN = 10;

export type ChangedWords = {
  removed: string;
  added: string;
  /** Up to two unchanged characters after the change (context for a word that isn't a value). */
  after: string;
};

/**
 * The words a patch takes out and puts in: what differs between original and
 * replacement once their common start and end are set aside (width folded),
 * widened to whole values ("八"→"九" in "八千万的" is "八千万"→"九千万").
 */
export function changedWords(original: string, replacement: string): ChangedWords {
  const a = foldWidth(original);
  const b = foldWidth(replacement);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  while (start > 0 && NUMERAL_CHAR.test(a[start - 1])) start -= 1;
  while (end > 0 && VALUE_CHAR.test(a[a.length - end])) end -= 1;
  return { removed: a.slice(start, a.length - end), added: b.slice(start, b.length - end), after: a.slice(a.length - end, a.length - end + 2) };
}

const DIGITS: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

/** A run of Chinese numerals as a number ("三十五" → 35, "八千" → 8000); 万 and 亿 stay as written. */
function chineseNumber(run: string): number {
  let total = 0;
  let digit = 0;
  for (const char of run) {
    if (char in DIGITS) digit = DIGITS[char];
    else {
      total += (digit || 1) * UNITS[char];
      digit = 0;
    }
  }
  return total + digit;
}

/** Text with every Chinese numeral run written in digits, so "二十八岁" and "28岁" count as the same value. */
export function normalizeNumbers(text: string): string {
  return text.replace(/[零〇一二两三四五六七八九十百千]+/g, (run) => String(chineseNumber(run)));
}

/** How often `words` occur in the season: every place's text and the bible, width folded, numbers as digits. */
function seasonCount(season: Season, words: string): number {
  if (!words) return 0;
  const needle = normalizeNumbers(words);
  const texts = [...season.episodes.flatMap(episodeEntries).map((entry) => entry.text), ...bibleStrings(season.bible)];
  return texts.reduce((sum, text) => sum + occurrences(normalizeNumbers(foldWidth(text)), needle), 0);
}

/** Words that mark a flashback or a memory, where an older or different version of a fact is the point. */
const FLASHBACK = /闪回|回忆|flashback/i;

/**
 * Whether a place is told as a flashback or memory: its own text says so, or
 * its scene does (location, summary or visual direction). A "contradiction"
 * there may be the story's past, not an error (ADV-11, workstream C).
 */
function inFlashback(season: Season, entry: SeasonEntry): boolean {
  if (FLASHBACK.test(entry.text)) return true;
  if (entry.episode === null || entry.scene === null) return false;
  const scene = season.episodes.find((e) => e.number === entry.episode)?.script.scenes.find((s) => s.number === entry.scene);
  return scene ? FLASHBACK.test(`${scene.location}\n${scene.summary}\n${scene.visualDirection}`) : false;
}

/**
 * Why a patch needs the user's approval before it is applied, or null. The
 * guards added after the 2026-10-30 run (benchmarks/continuity/findings-2026-10-30.md):
 * a patch into an episode the user edited; one into a flashback or memory (ADV-11); one that deletes a sentence or
 * most of its text (a twist's lie deleted — K-111), or rewrites a passage of
 * ten characters or more (the rerun's K-111, rewritten instead of deleted); a value fix toward the
 * value the season states less often (it may be "fixing" the established fact
 * to match the error — K-087) or exactly as often (a tie is no evidence — G-1 — unless the bible states the new value and not the old); and one that takes out wording the story bible
 * states for wording it doesn't (K-096).
 */
function guardReason(season: Season, entry: SeasonEntry, patch: Patch): string | null {
  if (entry.kind === "text") return "the episode is the user's own edited text";
  if (inFlashback(season, entry)) return "the place is told as a flashback or memory";
  const { removed, added } = changedWords(patch.original, patch.replacement);
  const bible = normalizeNumbers(foldWidth(bibleStrings(season.bible).join("\n")));
  if (added.length === 0 || (removed.length >= 6 && added.length < removed.length / 3)) return "deletes a sentence or most of the text";
  // A local fix changes a value or a few words; replacing a whole passage with other words rewrites the scene
  // (the rerun's K-111, K-022, K-105: a lie or a setup rewritten instead of deleted).
  if (removed.length >= REWRITE_MIN) return `rewrites a passage (${removed.length} characters)`;
  // Values only (amounts, dates, ages, counts): a numeral on both sides. Any other rewording is new wording by nature.
  if (removed.length > 0 && removed.length <= 12 && added.length <= 12 && NUMERAL.test(removed) && NUMERAL.test(added)) {
    const before = seasonCount(season, removed);
    const after = seasonCount(season, added);
    if (after < before) return `moves toward the less-stated wording ("${removed}" ×${before} → "${added}" ×${after})`;
    // A tie is no evidence either way (G-1, workstream C) — unless the story bible breaks it: it states the
    // new value and not the old one (the guards side with the bible, like the bible-wording guard below).
    if (after === before && !(bible.includes(normalizeNumbers(added)) && !bible.includes(normalizeNumbers(removed)))) {
      return `neither value is stated more often ("${removed}" ×${before}, "${added}" ×${after})`;
    }
  }
  if (removed.length >= 2 && bible.includes(normalizeNumbers(removed)) && !bible.includes(normalizeNumbers(added))) return `takes out wording the story bible states ("${removed}")`;
  return null;
}

/**
 * Places of an episode still holding what a patch took out (width folded,
 * numbers as digits). A value is looked for as it is; other words with the
 * unchanged characters that follow them, so a name used elsewhere for
 * another reason ("沈砚" in every scene) doesn't count, but "沈砚的账" does.
 */
function residuals(season: Season, episode: number, words: ChangedWords): string[] {
  const needle = normalizeNumbers(NUMERAL.test(words.removed) ? words.removed : `${words.removed}${words.after}`);
  if (words.removed.length < 2 && !NUMERAL.test(words.removed)) return [];
  if (needle.length < 2) return [];
  const target = season.episodes.find((e) => e.number === episode);
  return target ? episodeEntries(target).filter((entry) => normalizeNumbers(foldWidth(entry.text)).includes(needle)).map((entry) => entry.ref) : [];
}

export function applyPatches(season: Season, patches: readonly Patch[], options: { approved?: ReadonlySet<string> } = {}): ApplyResult {
  const working: Season = structuredClone(season);
  const index = entryIndex(season);
  const cast = season.bible.characters.map((character) => character.name.trim());
  const decisions = new Map<string, PatchDecision>();
  const decide = (patch: Patch, status: PatchStatus, detail: string | null = null) =>
    decisions.set(patch.id, { patchId: patch.id, targetRef: patch.targetRef, status, detail });

  // 1. Shape: the place exists, may be patched, and the patch says something.
  const candidates: Patch[] = [];
  for (const patch of patches) {
    const entry = index.get(patch.targetRef.trim());
    if (patch.targetRef.trim() === "BIBLE") decide(patch, "not_patchable", "the story bible is never patched");
    else if (!entry) decide(patch, "unknown_ref");
    else if (!entry.patchable) decide(patch, "not_patchable", entry.kind);
    else if (!patch.original || !patch.replacement.trim() || patch.original === patch.replacement) decide(patch, "invalid", "empty or unchanged");
    else if (/[\r\n]/.test(patch.replacement) || /[\r\n]/.test(patch.original)) decide(patch, "invalid", "a patch stays on one line");
    else candidates.push(patch);
  }

  // 2. Conflicts: two patches for one place are never applied (a person decides).
  const byRef = new Map<string, Patch[]>();
  for (const patch of candidates) byRef.set(patch.targetRef.trim(), [...(byRef.get(patch.targetRef.trim()) ?? []), patch]);
  const unique = candidates.filter((patch) => {
    const group = byRef.get(patch.targetRef.trim())!;
    if (group.length > 1) decide(patch, "conflict", `${group.length} patches target ${patch.targetRef}`);
    return group.length === 1;
  });

  // 3. Approval, then the text as it is now.
  const applied: { patch: Patch; entry: SeasonEntry }[] = [];
  for (const patch of unique) {
    const entry = index.get(patch.targetRef.trim())!;
    const removesCast = [...castIn(patch.original, cast)].some((name) => !patch.replacement.includes(name));
    const approvalReason = entry.needsApproval
      ? `${entry.kind} of the episode`
      : patch.risk === "major"
        ? "marked major"
        : removesCast
          ? "removes a cast member's name"
          : guardReason(season, entry, patch);
    if (approvalReason && !options.approved?.has(patch.id)) {
      decide(patch, "needs_approval", approvalReason);
      continue;
    }
    // Matched with punctuation width folded (，/, ？/? “/"): one character for one, so the span is the same in the text.
    const current = entryIndex(working).get(entry.ref)!.text;
    const [text, original, replacement] = [current, patch.original, patch.replacement].map(foldWidth);
    const originals = occurrences(text, original);
    const alreadyThere = text.includes(replacement) && (originals === 0 || replacement.includes(original));
    if (alreadyThere) decide(patch, "already_applied");
    else if (originals === 0) decide(patch, "stale", "the original words are no longer there");
    else if (originals > 1) decide(patch, "ambiguous", `the original words occur ${originals} times`);
    else {
      const at = text.indexOf(original);
      const next = current.slice(0, at) + patch.replacement + current.slice(at + patch.original.length);
      if (next.length > (FIELD_MAX[entry.kind] ?? 400)) decide(patch, "invalid", "too long for its place");
      else {
        writeEntry(working, entry, next);
        applied.push({ patch, entry });
        decide(patch, "applied");
      }
    }
  }

  // 4. Completeness: an unapproved patch whose removed words still stand elsewhere in its episode
  //    leaves the contradiction half-fixed (the 2026-10-30 run's 16 incomplete patches). It is taken
  //    back and needs approval; repeated until nothing changes (taking one back can expose another).
  for (let changed = true; changed; ) {
    changed = false;
    for (const item of [...applied]) {
      if (options.approved?.has(item.patch.id)) continue;
      const words = changedWords(item.patch.original, item.patch.replacement);
      const left = residuals(working, item.entry.episode!, words);
      if (left.length === 0) continue;
      writeEntry(working, item.entry, entryIndex(season).get(item.entry.ref)!.text);
      applied.splice(applied.indexOf(item), 1);
      decide(item.patch, "needs_approval", `incomplete: "${words.removed}" still stands at ${left.slice(0, 4).join(", ")}`);
      changed = true;
    }
  }

  // 5. Every patched episode must still be valid; otherwise none of its patches stay.
  for (const episode of working.episodes) {
    const mine = applied.filter(({ entry }) => entry.episode === episode.number);
    if (mine.length === 0 || episodeValid(episode.script, episode.userText)) continue;
    const original = season.episodes.find((e) => e.number === episode.number)!;
    episode.script = structuredClone(original.script);
    episode.userText = original.userText;
    for (const { patch } of mine) decide(patch, "invalid_result", "the episode would no longer validate");
  }

  const changes = diffSeasons(season, working);
  const appliedRefs = new Set([...decisions.values()].filter((d) => d.status === "applied").map((d) => d.targetRef.trim()));
  return {
    season: working,
    decisions: patches.map((patch) => decisions.get(patch.id)!),
    changes,
    // Only the words of an applied patch's own place may change; a speaker, a structure or anything elsewhere is collateral.
    collateral: changes.filter((change) => !(appliedRefs.has(change.ref) && isPatchableChange(change))),
  };
}

// ------------------------------------------------------------------ diff

const SCRIPT_FIELDS: [keyof EpisodeScript, string][] = [
  ["title", "TITLE"],
  ["objective", "OBJ"],
  ["openingHook", "OPEN"],
  ["endingCliffhanger", "END"],
];
const SCENE_FIELDS: [string, string][] = [
  ["number", "NUMBER"],
  ["location", "LOC"],
  ["timeOfDay", "TIME"],
  ["characters", "CAST"],
  ["summary", "SUM"],
  ["visualDirection", "VIS"],
  ["audioDirection", "AUD"],
  ["transition", "TRANSITION"],
  ["sceneHook", "HOOK"],
];

const show = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value ?? null));

/**
 * Every difference between two seasons, field by field — the bible, every
 * script field, every scene field, every line's kind, speaker, words and
 * delivery, scene and line counts, and a user's text line by line. A
 * change's `ref` is the place it belongs to (a line's speaker belongs to the
 * line, but only its words are patchable: field says which).
 */
export function diffSeasons(before: Season, after: Season): FieldChange[] {
  const out: FieldChange[] = [];
  const add = (ref: string, field: string, a: unknown, b: unknown) => {
    if (show(a) !== show(b)) out.push({ ref, field, before: show(a), after: show(b) });
  };
  add("BIBLE", "bible", before.bible, after.bible);
  add("SEASON", "episodes", before.episodes.map((e) => e.number), after.episodes.map((e) => e.number));
  for (const old of before.episodes) {
    const next = after.episodes.find((e) => e.number === old.number);
    if (!next) continue;
    const e = old.number;
    add(episodeRef(e), "edited", old.userText !== null, next.userText !== null);
    if (old.userText !== null || next.userText !== null) {
      const a = (old.userText ?? "").split("\n");
      const b = (next.userText ?? "").split("\n");
      add(episodeRef(e), "textLines", a.length, b.length);
      for (let i = 0; i < Math.max(a.length, b.length); i += 1) add(textRef(e, i + 1), "text", a[i], b[i]);
    }
    for (const [field, tag] of SCRIPT_FIELDS) add(`${episodeRef(e)}-${tag}`, field, old.script[field], next.script[field]);
    add(episodeRef(e), "scenes", old.script.scenes.length, next.script.scenes.length);
    old.script.scenes.forEach((scene, si) => {
      const other = next.script.scenes[si];
      if (!other) return;
      const s = scene.number;
      for (const [field, tag] of SCENE_FIELDS) add(`${sceneRef(e, s)}-${tag}`, field, (scene as Record<string, unknown>)[field], (other as Record<string, unknown>)[field]);
      add(sceneRef(e, s), "lines", scene.lines.length, other.lines.length);
      scene.lines.forEach((line, li) => {
        const o = other.lines[li];
        if (!o) return;
        const ref = lineRef(e, s, li + 1);
        add(ref, "kind", line.kind, o.kind);
        add(ref, "character", line.character, o.character);
        add(ref, "direction", line.direction, o.direction);
        add(ref, "text", line.text, o.text);
      });
    });
  }
  return out;
}

/** Changes a patch may make: only the words of the place it targets (a line's text, a summary…). */
export function isPatchableChange(change: FieldChange): boolean {
  return ["text", "summary", "visualDirection", "sceneHook", "openingHook", "objective", "endingCliffhanger"].includes(change.field);
}
