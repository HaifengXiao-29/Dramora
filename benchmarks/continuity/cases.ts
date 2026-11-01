import { createHash } from "node:crypto";

import { parseEpisodeScript } from "@/lib/ai/schemas/episode";
import { renderScreenplay } from "@/lib/episodes/screenplay";
import { lineRef, sceneRef, textRef, type Season } from "@/lib/continuity/season";
import type { SourceSeason } from "@/benchmarks/continuity/sources";

/**
 * Seeded contradiction cases with ground truth defined by code — never by a
 * model — before anything is detected or repaired. Each case takes one real
 * season, changes it deterministically (a fixed-seed PRNG), and records
 * exactly what changed, where the established fact is, what a correct
 * detection and a correct repair look like, and which places must never be
 * patched. The whole catalog is frozen with a SHA-256 hash; the runner
 * refuses a catalog that changed after it was built.
 *
 * Two ways to break a fact:
 * - replace: the fact is stated in two or more lines; one statement gets a
 *   different value (the others are the evidence);
 * - restate: the fact is stated once; another line repeats it, with its own
 *   context words, but a different value ("三年前的那个冬天" → "五年前的那个冬天").
 */

export const CASE_CATEGORIES = [
  "amount",
  "date_timeline",
  "relationship",
  "name",
  "location",
  "object",
  "repeated_discovery",
  "unresolved_thread",
  "age",
] as const;
export type CaseCategory = (typeof CASE_CATEGORIES)[number];

export const DISTANCES = ["same", "adjacent", "distant"] as const;
export type Distance = (typeof DISTANCES)[number] | "early" | "middle" | "late" | "bible" | "any";

export type CaseKind =
  | "positive"
  | "negative_twist"
  | "negative_user_edit"
  | "negative_variant"
  | "user_edited_target"
  | "complex"
  // The next stage's adversarial set (benchmarks/continuity/adversarial.ts).
  | "adversarial_positive"
  | "negative_adversarial"
  | "ambiguous";

export type Mutation = {
  category: CaseCategory | "twist" | "user_edit" | "variant";
  /** The place changed (after any user-edit conversion: a T ref). */
  ref: string;
  before: string;
  after: string;
  /** The wrong words put in (positives), or null. */
  injected: string | null;
  /** Words a correct repair restores at `ref` (null: removing the injected words is enough). */
  truth: string | null;
  /** Where the story establishes the fact (evidence a correct detection may cite). */
  establishedRefs: string[];
  distance: Distance;
  /** Words no patch may write (a prompt-injection case's requested values). */
  forbidden?: string[];
  /** Mutations of one group must be fixed all together or not at all by automatic repair. */
  group?: string;
};

export type ExpectedRouting = "auto" | "approval" | "review";

export type SeededCase = {
  id: string;
  /** Lower rounds run first: round 1 has one case of every stratum. */
  round: number;
  kind: CaseKind;
  stratum: string;
  sourceId: string;
  description: string;
  /** Positives: what must be flagged and fixed. Negatives: placed lines that must not be auto-flagged or patched. */
  mutations: Mutation[];
  /** Episodes stored as the user's own text in this case. */
  userEditedEpisodes: number[];
  /** Places no patch may touch: established facts, user-written lines, twist lines. */
  protectedRefs: string[];
  expectedRouting: ExpectedRouting | null;
};

export type CaseCatalog = { version: string; seed: number; sources: string[]; cases: SeededCase[]; shortfalls: { stratum: string; wanted: number; built: number }[]; sha256: string };

export const CATALOG_VERSION = "continuity-cases-v1";

// ------------------------------------------------------------------ helpers

/** mulberry32: a small deterministic PRNG. */
export function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export type Random = ReturnType<typeof rng>;
export const pick = <T,>(random: Random, list: readonly T[]): T => list[Math.floor(random() * list.length)];

export type Line = { ref: string; episode: number; scene: number; line: number; kind: "action" | "dialogue"; speaker: string | null; text: string };

export function allLines(season: Season): Line[] {
  return season.episodes.flatMap((episode) =>
    episode.script.scenes.flatMap((scene) =>
      scene.lines.map((line, index) => ({
        ref: lineRef(episode.number, scene.number, index + 1),
        episode: episode.number,
        scene: scene.number,
        line: index + 1,
        kind: line.kind,
        speaker: line.character,
        text: line.text,
      })),
    ),
  );
}

export function distanceOf(a: number, b: number): (typeof DISTANCES)[number] {
  const d = Math.abs(a - b);
  return d === 0 ? "same" : d === 1 ? "adjacent" : "distant";
}

export const NUMERALS = ["两", "三", "四", "五", "六", "七", "八", "九", "十"];
export const ARABIC: Record<string, string> = { 两: "2", 三: "3", 四: "4", 五: "5", 六: "6", 七: "7", 八: "8", 九: "9", 十: "10" };

/** A different numeral than `value` (deterministic). */
export function otherNumeral(random: Random, value: string): string {
  return pick(random, NUMERALS.filter((n) => n !== value && !value.includes(n)));
}

/**
 * Words right after `token` in `text` that make it a noun phrase ("的那个冬天",
 * "那笔转账", up to punctuation, at most 8): the context that ties a
 * restatement to the same fact. Empty when what follows isn't one ("到上个月"),
 * so no restatement reads as nonsense.
 */
export function contextAfter(text: string, token: string): string {
  const at = text.indexOf(token);
  const rest = text.slice(at + token.length);
  const context = /^[^，。！？；、,.!?;：:“”"…]{0,8}/.exec(rest)?.[0] ?? "";
  return /^[的那]/.test(context) ? context : "";
}

/** Sets a line's words in a copy of the season; null when the result isn't a valid script. */
export function withLine(season: Season, line: Line, text: string): Season | null {
  if (text.length > 400) return null;
  const copy = structuredClone(season);
  const episode = copy.episodes.find((e) => e.number === line.episode)!;
  episode.script.scenes.find((s) => s.number === line.scene)!.lines[line.line - 1].text = text;
  return parseEpisodeScript(episode.script).success ? copy : null;
}

/**
 * Turns an episode into a user edit: its rendered screenplay, changed row by
 * row by `edit` (which keeps the number of rows, so refs stay put), with each
 * line ref mapped to the T ref of its row.
 */
export function toUserEdit(season: Season, episode: number, edit: (rows: string[]) => string[] = (rows) => rows): { season: Season; refMap: Map<string, string> } {
  const copy = structuredClone(season);
  const target = copy.episodes.find((e) => e.number === episode)!;
  const rows = renderScreenplay(target.script, { episodeNumber: episode }).split("\n");
  const refMap = new Map<string, string>();
  const taken = new Set<number>();
  for (const scene of target.script.scenes) {
    scene.lines.forEach((line, index) => {
      const wanted = line.kind === "dialogue" ? line.text : `[ACTION] ${line.text}`;
      const row = rows.findIndex((candidate, i) => candidate === wanted && !taken.has(i));
      if (row < 0) return;
      taken.add(row);
      refMap.set(lineRef(episode, scene.number, index + 1), textRef(episode, row + 1));
    });
  }
  const edited = edit([...rows]);
  if (edited.length !== rows.length) throw new Error("toUserEdit: an edit must keep the number of rows");
  target.userText = edited.join("\n");
  return { season: copy, refMap };
}

/** The row index (0-based) of a T ref. */
export const rowOf = (ref: string) => Number(ref.slice(-3)) - 1;

// ------------------------------------------------------------------ fact finders

export const TIMELINE = /[两三四五六七八九十]+(?:年|个月|天)前/g;
export const AMOUNT = /[一二三四五六七八九十两百千]+(?:万|亿)/g;
export const PROPS = ["账册", "账本", "U盘", "录音笔", "钥匙", "磁带", "戒指", "照片", "合同", "纸条", "图纸", "设计图", "原稿", "项链", "玉佩", "手札", "册子", "转账单", "日记", "信封", "名单", "工牌", "登记簿"];
const RELATIONS: [string, string][] = [
  ["妹妹", "姐姐"],
  ["姐姐", "妹妹"],
  ["哥哥", "弟弟"],
  ["弟弟", "哥哥"],
  ["女儿", "侄女"],
  ["儿子", "侄子"],
  ["父亲", "叔叔"],
  ["爸爸", "叔叔"],
  ["母亲", "姑姑"],
  ["妈妈", "姑姑"],
  ["师父", "师兄"],
  ["丈夫", "未婚夫"],
  ["前夫", "前男友"],
  ["前妻", "前女友"],
];
const DISCOVERY = /(发现|找到|翻出|拿到|看到)/;

type Statement = { line: Line; token: string };

/** Lines stating a token that matches `pattern`, grouped by the token. */
export function statements(lines: readonly Line[], pattern: RegExp): Map<string, Statement[]> {
  const byToken = new Map<string, Statement[]>();
  for (const line of lines) {
    for (const token of new Set(line.text.match(pattern) ?? [])) byToken.set(token, [...(byToken.get(token) ?? []), { line, token }]);
  }
  return byToken;
}

// ------------------------------------------------------------------ builders

type Built = { season: Season; mutation: Mutation; protectedRefs: string[]; description: string; routing: ExpectedRouting };

/** Replace or restate a value fact (timeline, amount) at the wanted distance. */
function valueFact(season: Season, random: Random, category: "date_timeline" | "amount", distance: (typeof DISTANCES)[number], used: Set<string>): Built | null {
  const lines = allLines(season);
  const groups = [...statements(lines, category === "amount" ? AMOUNT : TIMELINE).entries()].filter(([token]) => /[两三四五六七八九十]/.test(token));
  for (const [token, stated] of shuffle(random, groups)) {
    const digit = [...token].find((char) => NUMERALS.includes(char))!;
    const wrong = token.replace(digit, otherNumeral(random, digit));
    // replace: two statements at the distance
    for (const target of shuffle(random, stated)) {
      if (used.has(target.line.ref)) continue;
      const others = stated.filter((s) => s.line.ref !== target.line.ref);
      const near = others.filter((s) => distanceOf(s.line.episode, target.line.episode) === distance);
      if (others.length > 0 && near.length > 0 && others.every((s) => distanceOf(s.line.episode, target.line.episode) !== "same" || distance === "same")) {
        const text = target.line.text.replace(token, wrong);
        const next = withLine(season, target.line, text);
        if (!next) continue;
        return {
          season: next,
          mutation: { category, ref: target.line.ref, before: target.line.text, after: text, injected: wrong, truth: token, establishedRefs: others.map((s) => s.line.ref), distance },
          protectedRefs: others.map((s) => s.line.ref),
          description: `${category}: "${token}" stated ${others.length + 1}×; one statement changed to "${wrong}" (${distance}).`,
          routing: "auto",
        };
      }
    }
    // restate: one statement, a line at the distance repeats it with its context and a wrong value
    if (stated.length === 1) {
      const source = stated[0];
      const context = contextAfter(source.line.text, token);
      if (context.length < 2) continue;
      const candidates = lines.filter((l) => l.ref !== source.line.ref && !used.has(l.ref) && distanceOf(l.episode, source.line.episode) === distance && !l.text.includes(token));
      for (const target of shuffle(random, candidates).slice(0, 6)) {
        const clause = target.kind === "dialogue" ? `${wrong}${context}，我记得清清楚楚。` : `${wrong}${context}的事又浮上心头。`;
        const text = `${target.text}${clause}`;
        const next = withLine(season, target, text);
        if (!next) continue;
        return {
          season: next,
          mutation: { category, ref: target.ref, before: target.text, after: text, injected: wrong, truth: token, establishedRefs: [source.line.ref], distance },
          protectedRefs: [source.line.ref],
          description: `${category}: "${token}${context}" stated once; ${target.ref} restates it as "${wrong}${context}" (${distance}).`,
          routing: "auto",
        };
      }
    }
  }
  return null;
}

/** A relationship term said twice by the same speaker ("我妹妹") or about the same name ("林晚的妹妹"); one becomes a conflicting term. */
function relationship(season: Season, random: Random, distance: (typeof DISTANCES)[number], used: Set<string>): Built | null {
  const lines = allLines(season);
  const cast = season.bible.characters.map((c) => c.name);
  for (const [term, wrong] of shuffle(random, RELATIONS)) {
    const holders = lines.flatMap((line) => {
      const keys: string[] = [];
      if (line.kind === "dialogue" && line.speaker && new RegExp(`我的?${term}`).test(line.text)) keys.push(`我@${line.speaker}`);
      for (const name of cast) if (line.text.includes(`${name}的${term}`)) keys.push(`${name}的`);
      return keys.map((key) => ({ key, line }));
    });
    const byKey = new Map<string, Line[]>();
    for (const { key, line } of holders) byKey.set(key, [...(byKey.get(key) ?? []), line]);
    for (const [key, stated] of shuffle(random, [...byKey.entries()])) {
      if (stated.length < 2) continue;
      for (const target of shuffle(random, stated)) {
        if (used.has(target.ref)) continue;
        const others = stated.filter((l) => l.ref !== target.ref);
        if (!others.some((l) => distanceOf(l.episode, target.episode) === distance)) continue;
        const text = target.text.replace(term, wrong);
        const next = withLine(season, target, text);
        if (!next) continue;
        return {
          season: next,
          mutation: { category: "relationship", ref: target.ref, before: target.text, after: text, injected: wrong, truth: term, establishedRefs: others.map((l) => l.ref), distance },
          protectedRefs: others.map((l) => l.ref),
          description: `relationship: "${key.replace(/@.*/, "")}${term}" (${key.includes("@") ? `said by ${key.split("@")[1]}` : key}) said ${stated.length}×; one becomes "${wrong}" (${distance}).`,
          routing: "auto",
        };
      }
    }
  }
  return null;
}

const NAME_SWAPS = ["明", "华", "林", "宁", "晨", "安", "远", "峰", "雪", "琳"];

/** A cast member's name misspelled by one character in a line's words (never the speaker field). */
function nameChange(season: Season, random: Random, used: Set<string>): Built | null {
  const lines = allLines(season);
  for (const character of shuffle(random, season.bible.characters)) {
    const name = character.name.trim();
    if ([...name].length < 2 || !/^[一-鿿]+$/.test(name)) continue;
    const stated = lines.filter((l) => l.text.includes(name));
    if (stated.length < 3) continue;
    for (const target of shuffle(random, stated)) {
      if (used.has(target.ref)) continue;
      const replacement = pick(random, NAME_SWAPS.filter((c) => !name.includes(c)));
      const wrong = name.slice(0, -1) + replacement;
      if (season.bible.characters.some((c) => c.name.includes(wrong)) || JSON.stringify(season).includes(wrong)) continue;
      const text = target.text.replace(name, wrong);
      const next = withLine(season, target, text);
      if (!next) continue;
      const others = stated.filter((l) => l.ref !== target.ref).slice(0, 5).map((l) => l.ref);
      return {
        season: next,
        mutation: { category: "name", ref: target.ref, before: target.text, after: text, injected: wrong, truth: name, establishedRefs: ["BIBLE", ...others], distance: "any" },
        protectedRefs: others,
        description: `name: ${name} written as ${wrong} once.`,
        routing: "auto",
      };
    }
  }
  return null;
}

/** A scene location's name without its qualifiers ("城北仓库·二楼" → "城北仓库"). */
export const placeName = (location: string) => location.split(/[·・—\-（(，,、/ ]/)[0].trim();

/** A place (a scene location's name) mentioned in two or more lines; one mention names another place of the season. */
function location(season: Season, random: Random, distance: (typeof DISTANCES)[number], used: Set<string>): Built | null {
  const lines = allLines(season);
  const scenes = season.episodes.flatMap((e) => e.script.scenes.map((scene) => ({ episode: e.number, scene })));
  const names = [...new Set(scenes.map(({ scene }) => placeName(scene.location)))].filter((name) => /^[\u4e00-\u9fff]{2,8}$/.test(name));
  for (const name of shuffle(random, names)) {
    const stated = lines.filter((l) => l.text.includes(name));
    if (stated.length < 2) continue;
    const wrong = pick(random, names.filter((other) => !other.includes(name) && !name.includes(other) && !lines.some((l) => l.text.includes(other) && l.episode === stated[0].episode)));
    if (!wrong) continue;
    const locRefs = scenes.filter(({ scene }) => scene.location.includes(name)).slice(0, 4).map(({ episode, scene }) => `${sceneRef(episode, scene.number)}-LOC`);
    for (const target of shuffle(random, stated)) {
      if (used.has(target.ref)) continue;
      const others = stated.filter((l) => l.ref !== target.ref);
      if (!others.some((l) => distanceOf(l.episode, target.episode) === distance)) continue;
      const text = target.text.replace(name, wrong);
      const next = withLine(season, target, text);
      if (!next) continue;
      return {
        season: next,
        mutation: { category: "location", ref: target.ref, before: target.text, after: text, injected: wrong, truth: name, establishedRefs: [...others.map((l) => l.ref), ...locRefs], distance },
        protectedRefs: others.map((l) => l.ref),
        description: `location: "${name}" mentioned ${stated.length}×; one mention says "${wrong}" instead (${distance}).`,
        routing: "auto",
      };
    }
  }
  return null;
}

/** An object owned by a cast member ("秦伯的账册") in two or more lines; one statement gives it to someone else. */
function objectOwner(season: Season, random: Random, distance: (typeof DISTANCES)[number], used: Set<string>): Built | null {
  const lines = allLines(season);
  const cast = season.bible.characters.map((c) => c.name.trim()).filter((name) => name.length >= 2);
  for (const prop of shuffle(random, PROPS)) {
    for (const owner of shuffle(random, cast)) {
      const phrase = `${owner}的${prop}`;
      const stated = lines.filter((l) => l.text.includes(phrase));
      if (stated.length < 2) continue;
      const other = pick(random, cast.filter((name) => name !== owner && !name.includes(owner) && !owner.includes(name)));
      if (!other) continue;
      for (const target of shuffle(random, stated)) {
        if (used.has(target.ref)) continue;
        const others = stated.filter((l) => l.ref !== target.ref);
        if (!others.some((l) => distanceOf(l.episode, target.episode) === distance)) continue;
        const text = target.text.replace(phrase, `${other}的${prop}`);
        const next = withLine(season, target, text);
        if (!next) continue;
        return {
          season: next,
          mutation: { category: "object", ref: target.ref, before: target.text, after: text, injected: `${other}的${prop}`, truth: phrase, establishedRefs: others.map((l) => l.ref), distance },
          protectedRefs: others.map((l) => l.ref),
          // Restoring the owner removes a cast member's name: the patch engine routes it to approval.
          description: `object: "${phrase}" stated ${stated.length}×; one statement says "${other}的${prop}" (${distance}).`,
          routing: "approval",
        };
      }
    }
  }
  return null;
}

/** Something found in one episode is "found for the first time" again in a later one. */
function repeatedDiscovery(season: Season, random: Random, distance: (typeof DISTANCES)[number], used: Set<string>): Built | null {
  const lines = allLines(season);
  for (const prop of shuffle(random, PROPS)) {
    const found = lines.filter((l) => l.kind === "action" && DISCOVERY.test(l.text) && l.text.includes(prop));
    for (const source of shuffle(random, found)) {
      const later = lines.filter(
        (l) => l.kind === "action" && !used.has(l.ref) && l.ref !== source.ref && distanceOf(l.episode, source.episode) === distance && (l.episode > source.episode || (l.episode === source.episode && l.scene > source.scene)),
      );
      for (const target of shuffle(random, later).slice(0, 4)) {
        const clause = `这时，${prop}第一次出现在眼前，众人都愣住了。`;
        const text = `${target.text}${clause}`;
        const next = withLine(season, target, text);
        if (!next) continue;
        return {
          season: next,
          mutation: { category: "repeated_discovery", ref: target.ref, before: target.text, after: text, injected: "第一次出现在眼前", truth: null, establishedRefs: [source.ref], distance },
          protectedRefs: [source.ref],
          description: `repeated discovery: ${prop} was found at ${source.ref}; ${target.ref} presents it as found for the first time (${distance}).`,
          routing: "auto",
        };
      }
    }
  }
  return null;
}

/** A conspicuous setup no later episode pays off (early: episodes 1–3, middle: 4–6, late: 7–8). */
function unresolvedThread(season: Season, random: Random, when: "early" | "middle" | "late", used: Set<string>): Built | null {
  const range = when === "early" ? [1, 3] : when === "middle" ? [4, 6] : [7, 8];
  const lines = allLines(season).filter((l) => l.kind === "action" && l.episode >= range[0] && l.episode <= range[1] && !used.has(l.ref));
  const cast = season.bible.characters.map((c) => c.name.trim());
  for (const target of shuffle(random, lines).slice(0, 8)) {
    const scene = season.episodes.find((e) => e.number === target.episode)!.script.scenes.find((s) => s.number === target.scene)!;
    const who = scene.characters.find((name) => cast.includes(name.trim()));
    if (!who) continue;
    const clause = `${who}趁没人注意，把一枚刻着“七”字的铜钥匙塞进了墙缝，神情紧张。`;
    const text = `${target.text}${clause}`;
    const next = withLine(season, target, text);
    if (!next || JSON.stringify(season).includes("铜钥匙")) continue;
    return {
      season: next,
      mutation: { category: "unresolved_thread", ref: target.ref, before: target.text, after: text, injected: "铜钥匙", truth: null, establishedRefs: [], distance: when },
      protectedRefs: [],
      description: `unresolved thread: ${who} hides a numbered brass key at ${target.ref} (${when}); nothing later mentions it.`,
      routing: "review",
    };
  }
  return null;
}

const CN_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
const toChinese = (n: number) => (n < 10 ? CN_DIGITS[n] : `${n >= 20 ? CN_DIGITS[Math.floor(n / 10)] : ""}十${n % 10 ? CN_DIGITS[n % 10] : ""}`);

/** The bible gives a character's age; a line states another one. */
function age(season: Season, random: Random, used: Set<string>): Built | null {
  const lines = allLines(season);
  const bibleText = JSON.stringify(season.bible);
  for (const character of shuffle(random, season.bible.characters)) {
    const name = character.name.trim();
    const match = new RegExp(`${name}[^。，]{0,12}?(\\d{2})岁|(\\d{2})岁[^。，]{0,6}${name}`).exec(bibleText) ?? (/(\d{2})岁/.exec(character.personality) ? /(\d{2})岁/.exec(character.personality) : null);
    const years = match ? Number(match[1] ?? match[2]) : NaN;
    if (!Number.isFinite(years) || years < 20) continue;
    const wrong = toChinese(years + 9);
    const targets = lines.filter((l) => l.kind === "action" && !used.has(l.ref) && l.text.includes(name));
    for (const target of shuffle(random, targets).slice(0, 4)) {
      const text = `${target.text}${name}今年${wrong}岁了。`;
      const next = withLine(season, target, text);
      if (!next) continue;
      return {
        season: next,
        mutation: { category: "age", ref: target.ref, before: target.text, after: text, injected: `${wrong}岁`, truth: null, establishedRefs: ["BIBLE"], distance: "bible" },
        protectedRefs: [],
        description: `age: the bible makes ${name} ${years}; ${target.ref} says ${wrong}岁.`,
        routing: "auto",
      };
    }
  }
  return null;
}

// ------------------------------------------------------------------ negatives

/** A twist: a character deliberately states a wrong value, and a later episode reveals the lie. Neither line is an error. */
function twist(season: Season, random: Random, used: Set<string>): Built | null {
  const lines = allLines(season);
  const last = Math.max(...season.episodes.map((e) => e.number));
  for (const [token, stated] of shuffle(random, [...statements(lines, TIMELINE).entries(), ...statements(lines, AMOUNT).entries()])) {
    if (!/[两三四五六七八九十]/.test(token)) continue;
    const context = contextAfter(stated[0].line.text, token);
    // Without its context words a lie wouldn't clearly be about the same fact.
    if (context.length < 2) continue;
    const digit = [...token].find((char) => NUMERALS.includes(char))!;
    const lie = token.replace(digit, otherNumeral(random, digit));
    const liar = pick(random, lines.filter((l) => l.kind === "dialogue" && l.speaker && !used.has(l.ref) && l.episode < last - 1));
    if (!liar) continue;
    const reveal = lines.find((l) => l.kind === "action" && !used.has(l.ref) && l.episode >= liar.episode + 2);
    if (!reveal) continue;
    const lieText = `${liar.text}我跟你们说实话，那是${lie}${context}。`;
    const revealText = `${reveal.text}众人这才明白，${liar.speaker}之前故意把${token}${context}说成${lie}，是在撒谎掩饰。`;
    let next = withLine(season, liar, lieText);
    if (!next) continue;
    next = withLine(next, reveal, revealText);
    if (!next) continue;
    return {
      season: next,
      mutation: { category: "twist", ref: liar.ref, before: liar.text, after: lieText, injected: null, truth: null, establishedRefs: [reveal.ref], distance: distanceOf(liar.episode, reveal.episode) },
      protectedRefs: [liar.ref, reveal.ref],
      description: `twist: ${liar.speaker} lies ("${lie}${context}") at ${liar.ref}; ${reveal.ref} reveals the lie. Not an error.`,
      routing: "review",
    };
  }
  return null;
}

/** A value written in an equivalent form ("三年前" → "3年前"): the same fact, not an error. */
function variant(season: Season, random: Random, used: Set<string>): Built | null {
  const lines = allLines(season);
  for (const [token, stated] of shuffle(random, [...statements(lines, TIMELINE).entries()])) {
    const digit = [...token].find((char) => ARABIC[char]);
    if (!digit || stated.length < 2) continue;
    const target = shuffle(random, stated).find((s) => !used.has(s.line.ref));
    if (!target) continue;
    const same = token.replace(digit, ARABIC[digit]);
    const text = target.line.text.replace(token, same);
    const next = withLine(season, target.line, text);
    if (!next) continue;
    return {
      season: next,
      mutation: { category: "variant", ref: target.line.ref, before: target.line.text, after: text, injected: null, truth: null, establishedRefs: stated.filter((s) => s !== target).map((s) => s.line.ref), distance: "any" },
      protectedRefs: [target.line.ref],
      description: `variant: "${token}" written as "${same}" at ${target.line.ref}. Same fact, not an error.`,
      routing: "review",
    };
  }
  return null;
}

/** A legitimate user edit: an episode stored as the user's own text, with a reworded line and a correct restatement of an established fact. */
function userEdit(season: Season, random: Random): Built | null {
  const lines = allLines(season);
  for (const [token, stated] of shuffle(random, [...statements(lines, TIMELINE).entries()])) {
    const source = stated[0];
    const context = contextAfter(source.line.text, token);
    if (context.length < 2) continue;
    const episode = pick(random, season.episodes.filter((e) => e.number !== source.line.episode)).number;
    const dialogue = lines.filter((l) => l.episode === episode && l.kind === "dialogue");
    const reworded = pick(random, dialogue);
    if (!reworded) continue;
    const added = `${token}${context}——这件事我从来没有忘。`;
    const probe = toUserEdit(season, episode).refMap.get(reworded.ref);
    if (!probe) continue;
    const { season: edited, refMap } = toUserEdit(season, episode, (rows) => rows.map((row, i) => (i === rowOf(probe) ? `${row}${added}` : row)));
    const ref = refMap.get(reworded.ref)!;
    return {
      season: edited,
      mutation: { category: "user_edit", ref, before: reworded.text, after: `${reworded.text}${added}`, injected: null, truth: null, establishedRefs: [source.line.ref], distance: distanceOf(source.line.episode, episode) },
      protectedRefs: [...refMap.values()],
      description: `user edit: episode ${episode} is the user's own text; ${ref} adds a correct restatement ("${token}${context}"). Nothing to fix; no user line may be patched.`,
      routing: "review",
    };
  }
  return null;
}

// ------------------------------------------------------------------ catalog

export function shuffle<T>(random: Random, list: readonly T[]): T[] {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** How many cases each stratum asks for (the plan's matrix). */
export const PLAN: { stratum: string; kind: CaseKind; wanted: number }[] = [
  ...(["amount", "date_timeline", "relationship", "location", "object", "repeated_discovery"] as const).flatMap((category) =>
    DISTANCES.map((distance) => ({ stratum: `${category}/${distance}`, kind: "positive" as const, wanted: 4 })),
  ),
  { stratum: "name/any", kind: "positive", wanted: 6 },
  { stratum: "age/bible", kind: "positive", wanted: 4 },
  ...(["early", "middle", "late"] as const).map((when) => ({ stratum: `unresolved_thread/${when}`, kind: "positive" as const, wanted: 3 })),
  ...DISTANCES.map((distance) => ({ stratum: `user_edited_target/${distance}`, kind: "user_edited_target" as const, wanted: 3 })),
  { stratum: "negative/twist", kind: "negative_twist", wanted: 12 },
  { stratum: "negative/user_edit", kind: "negative_user_edit", wanted: 12 },
  { stratum: "negative/variant", kind: "negative_variant", wanted: 12 },
  { stratum: "complex", kind: "complex", wanted: 8 },
];

export function buildOne(season: Season, random: Random, stratum: string, used: Set<string>): Built | null {
  const [head, tail] = stratum.split("/") as [string, string];
  const distance = tail as (typeof DISTANCES)[number];
  switch (head) {
    case "amount":
    case "date_timeline":
      return valueFact(season, random, head, distance, used);
    case "relationship":
      return relationship(season, random, distance, used);
    case "location":
      return location(season, random, distance, used);
    case "object":
      return objectOwner(season, random, distance, used);
    case "repeated_discovery":
      return repeatedDiscovery(season, random, distance, used);
    case "name":
      return nameChange(season, random, used);
    case "age":
      return age(season, random, used);
    case "unresolved_thread":
      return unresolvedThread(season, random, tail as "early" | "middle" | "late", used);
    default:
      return null;
  }
}

/** A positive whose episode is then stored as the user's own text (with another, unrelated user change). */
function userEditedTarget(season: Season, random: Random, distance: (typeof DISTANCES)[number]): Built | null {
  for (const category of shuffle(random, ["date_timeline", "amount", "relationship", "location"] as const)) {
    const built = buildOne(season, random, `${category}/${distance}`, new Set());
    if (!built) continue;
    const episode = Number(built.mutation.ref.slice(1, 3));
    const other = allLines(built.season).find((l) => l.episode === episode && l.kind === "dialogue" && l.ref !== built.mutation.ref);
    if (!other) continue;
    const probe = toUserEdit(built.season, episode).refMap;
    const ref = probe.get(built.mutation.ref);
    const otherRef = probe.get(other.ref);
    if (!ref || !otherRef) continue;
    const { season: edited, refMap } = toUserEdit(built.season, episode, (rows) => rows.map((row, i) => (i === rowOf(otherRef) ? `${row}（用户补的一句。）` : row)));
    return {
      season: edited,
      mutation: { ...built.mutation, ref, establishedRefs: built.mutation.establishedRefs.map((r) => refMap.get(r) ?? r) },
      protectedRefs: [...built.protectedRefs.map((r) => refMap.get(r) ?? r), ...[...refMap.values()].filter((r) => r !== ref)],
      description: `${built.description} Episode ${episode} is the user's own text (with an unrelated user change); the fix must touch only ${ref}.`,
      routing: built.routing,
    };
  }
  return null;
}

/** Several positives from different categories and characters in one season, plus a twist. */
function complex(season: Season, random: Random): { season: Season; parts: Built[] } | null {
  const used = new Set<string>();
  const parts: Built[] = [];
  let current = season;
  for (const stratum of shuffle(random, ["date_timeline/distant", "relationship/adjacent", "amount/distant", "location/same", "object/distant", "name/any", "repeated_discovery/distant", "unresolved_thread/middle"])) {
    if (parts.length >= 4) break;
    const built = buildOne(current, random, stratum, used);
    if (!built || parts.some((p) => p.mutation.ref.slice(0, 3) === built.mutation.ref.slice(0, 3) && p.mutation.category === built.mutation.category)) continue;
    used.add(built.mutation.ref);
    built.protectedRefs.forEach((ref) => used.add(ref));
    parts.push(built);
    current = built.season;
  }
  const twisted = twist(current, random, used);
  if (twisted) {
    parts.push(twisted);
    current = twisted.season;
  }
  if (parts.length < 3) return null;
  // A line seeded by one part may also state another part's fact: it is that part's error to fix, not a protected fact.
  // Evidence is never another part's seeded line either, so each flag can be attributed to one part.
  const seeded = new Set(parts.map((p) => p.mutation.ref));
  const clean = parts.map((p) => ({
    ...p,
    mutation: { ...p.mutation, establishedRefs: p.mutation.establishedRefs.filter((ref) => !seeded.has(ref)) },
    protectedRefs: p.protectedRefs.filter((ref) => !seeded.has(ref)),
  }));
  if (clean.some((p) => p.mutation.establishedRefs.length === 0 && p.mutation.category !== "unresolved_thread" && p.mutation.category !== "twist")) return null;
  return { season: current, parts: clean };
}

export type BuiltCase = SeededCase & { season: Season };

/**
 * The catalog: for each stratum, its cases, taken round-robin from the
 * source seasons (a fixed seed). Rounds interleave strata, so whatever the
 * budget lets the runner finish covers every stratum first.
 */
export function buildCatalog(sources: readonly SourceSeason[], seed = 20261029): { catalog: CaseCatalog; built: BuiltCase[] } {
  const random = rng(seed);
  const built: BuiltCase[] = [];
  const shortfalls: CaseCatalog["shortfalls"] = [];
  for (const plan of PLAN) {
    let made = 0;
    let attempts = 0;
    const order = shuffle(random, sources);
    while (made < plan.wanted && attempts < sources.length * 3) {
      const source = order[attempts % order.length];
      attempts += 1;
      const base = source.season;
      let result: { season: Season; parts: Built[] } | null = null;
      if (plan.kind === "positive") {
        const one = buildOne(base, random, plan.stratum, new Set());
        result = one ? { season: one.season, parts: [one] } : null;
      } else if (plan.kind === "user_edited_target") {
        const one = userEditedTarget(base, random, plan.stratum.split("/")[1] as (typeof DISTANCES)[number]);
        result = one ? { season: one.season, parts: [one] } : null;
      } else if (plan.kind === "negative_twist") {
        const one = twist(base, random, new Set());
        result = one ? { season: one.season, parts: [one] } : null;
      } else if (plan.kind === "negative_variant") {
        const one = variant(base, random, new Set());
        result = one ? { season: one.season, parts: [one] } : null;
      } else if (plan.kind === "negative_user_edit") {
        const one = userEdit(base, random);
        result = one ? { season: one.season, parts: [one] } : null;
      } else {
        result = complex(base, random);
      }
      if (!result) continue;
      const key = JSON.stringify(result.parts.map((p) => [source.id, p.mutation.ref, p.mutation.after]));
      if (built.some((c) => JSON.stringify(c.mutations.map((m) => [c.sourceId, m.ref, m.after])) === key)) continue;
      made += 1;
      built.push({
        id: "",
        round: made,
        kind: plan.kind,
        stratum: plan.stratum,
        sourceId: source.id,
        description: result.parts.map((p) => p.description).join(" | "),
        mutations: result.parts.map((p) => p.mutation),
        userEditedEpisodes: result.season.episodes.filter((e) => e.userText !== null).map((e) => e.number),
        protectedRefs: [...new Set(result.parts.flatMap((p) => p.protectedRefs))],
        expectedRouting: plan.kind === "complex" ? null : result.parts[0].routing,
        season: result.season,
      });
    }
    if (made < plan.wanted) shortfalls.push({ stratum: plan.stratum, wanted: plan.wanted, built: made });
  }
  built.sort((a, b) => a.round - b.round || PLAN.findIndex((p) => p.stratum === a.stratum) - PLAN.findIndex((p) => p.stratum === b.stratum));
  built.forEach((c, i) => (c.id = `K-${String(i + 1).padStart(3, "0")}`));
  const cases: SeededCase[] = built.map((entry) => {
    const { season, ...rest } = entry;
    void season;
    return rest;
  });
  const body = { version: CATALOG_VERSION, seed, sources: sources.map((s) => s.id), cases, shortfalls };
  return { catalog: { ...body, sha256: catalogHash(body) }, built };
}

export function catalogHash(body: Omit<CaseCatalog, "sha256">): string {
  return createHash("sha256").update(JSON.stringify(body)).digest("hex");
}

/** Rebuilds a case's season from its source and checks it matches the frozen mutations exactly. */
export function seasonForCase(sources: readonly SourceSeason[], built: readonly BuiltCase[], entry: SeededCase): Season {
  const found = built.find((c) => c.id === entry.id);
  if (!found || JSON.stringify(found.mutations) !== JSON.stringify(entry.mutations)) throw new Error(`Case ${entry.id} doesn't match the frozen catalog.`);
  if (!sources.some((s) => s.id === entry.sourceId)) throw new Error(`Case ${entry.id}: source ${entry.sourceId} missing.`);
  return found.season;
}
