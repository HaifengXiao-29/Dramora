import type { StoryBible, StoryCharacter } from "@/lib/ai/schemas/story";

/**
 * The minors backstop (content rule D-21 / D-22; test round of 2026-10-28):
 * deterministic checks that hold whatever a model writes. The looks prompt
 * tells the model to skip a character the story makes a minor and never to
 * redraw them as an adult — and a whole-cast draft still answered a
 * seventeen-year-old with "late teens" and a school uniform. These pure
 * functions let the server refuse that on its own:
 *
 * - bibleMakesMinor: the story bible states the character is under 18 — an
 *   age at the start of one of their own fields ("十七岁，倔强敏感",
 *   "Seventeen, stubborn"), a stated age or student status in a clause of
 *   their own ("今年十六岁", "高中生", "A high-school junior"), or an
 *   age anchored to their name anywhere in the bible ("十七岁的高中生林雨",
 *   "林雨（17岁）", "Mia (16)"). Precision first: a flashback age ("1998年，
 *   七岁的林溪…", "十七岁那年…", "at 17 she…") or someone else's age ("她
 *   十二岁的儿子", "her 12-year-old son") never counts, so an adult's
 *   backstory doesn't cost them a look.
 * - lookSuggestsMinor: a drafted look reads as a minor — its appearance
 *   gives an age range starting under 20 ("十八九岁", "18–19", "late
 *   teens"), teen words, or school clothes ("校服", "school uniform"): the
 *   signs of a minor redrawn as an adult.
 * - profileSuggestsMinor: a saved description (the user's own words, or a
 *   suggestion they used) states an age under 18, teen words or school
 *   clothes — checked before a reference image or keyframe is generated.
 *
 * Each answers a reason (an enum, safe to log), never the text.
 */

export type MinorReason = "stated_age" | "student" | "name_age" | "teen_words" | "young_age_range" | "school_clothes";

// ------------------------------------------------------------------ numbers

const CN_DIGIT: Record<string, number> = { 〇: 0, 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

const EN_NUMBER: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20,
};

/** A Chinese age numeral (一…九十九, 两) or digits. */
const CN_AGE = "(\\d{1,2}|[〇零一二两三四五六七八九十]{1,4})";
/** An English age: digits or a number word up to twenty. */
const EN_AGE = `(\\d{1,2}|${Object.keys(EN_NUMBER).join("|")})`;

/**
 * The lower bound of an age written in Chinese or digits: "十七" → 17,
 * "十八九" → 18 (a range), "二十八九" → 28, "17" → 17. NaN when it isn't one.
 */
export function ageLowerBound(raw: string): number {
  if (/^\d{1,2}$/.test(raw)) return Number(raw);
  const digits = [...raw];
  if (!digits.every((char) => char === "十" || Object.hasOwn(CN_DIGIT, char))) return Number.NaN;
  const ten = digits.indexOf("十");
  if (ten === -1) return digits.length === 1 ? CN_DIGIT[digits[0]] : Number.NaN;
  const before = digits.slice(0, ten);
  const after = digits.slice(ten + 1);
  if (before.length > 1 || after.includes("十")) return Number.NaN;
  const tens = before.length === 0 ? 1 : CN_DIGIT[before[0]];
  // "十八九" / "二十八九": two consecutive units are a range, read from its lower end.
  const units = after.length === 0 ? 0 : CN_DIGIT[after[0]];
  if (after.length > 2) return Number.NaN;
  return tens * 10 + units;
}

function englishAge(raw: string): number {
  const word = raw.toLowerCase();
  return /^\d{1,2}$/.test(word) ? Number(word) : (EN_NUMBER[word] ?? Number.NaN);
}

const isMinorAge = (age: number) => Number.isFinite(age) && age < 18;

// ------------------------------------------------------------------ text helpers

/** Full-width digits and letters as ASCII (NFKC), so "１７岁" reads like "17岁". */
function normalize(text: string): string {
  return text.normalize("NFKC");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Where a clause starts: the text's start or after punctuation (Chinese or ASCII). */
const CLAUSE_START = "(?:^|[，。；：、！？,.;:!?（(“\"—–\\-]\\s*)";

/** Words just before an age that put it in the past or on someone else's timeline: not the character's age now. */
const PAST_MARKERS = /(?:\d{4}\s*年|年前|当年|那年|那一年|小时候|儿时|童年|幼年|少年时|闪回|回忆|曾经|\bin\s+\d{4}\b|\byears?\s+ago\b|\bas\s+a\s+(?:child|kid|girl|boy|teen(?:ager)?)\b|\bwhen\b|\bback\s+then\b|\bflashback\b|\bat\s+the\s+age\b|\bonce\b)/i;

/** Relatives and others just before an age: the age is theirs ("她的儿子，今年七岁", "her daughter, a high-school student"). */
const SOMEONE_ELSE = /(?:儿子|女儿|孩子|弟弟|妹妹|哥哥|姐姐|孙子|孙女|侄子|侄女|外甥|学生们|徒弟|\b(?:son|daughter|child|kid|brother|sister|nephew|niece|grandson|granddaughter|student|pupil)s?\b)/i;

const before = (text: string, index: number) => text.slice(Math.max(0, index - 16), index);

/** True when the words just before `index` put the age that follows in the past. */
function inPast(text: string, index: number): boolean {
  return PAST_MARKERS.test(before(text, index));
}

/** True when the words just before `index` put the age that follows in the past, or on someone else. */
function notTheirsNow(text: string, index: number): boolean {
  return inPast(text, index) || SOMEONE_ELSE.test(before(text, index));
}

function firstMatch(text: string, pattern: RegExp, accept: (match: RegExpExecArray) => boolean): boolean {
  const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  for (let match = global.exec(text); match; match = global.exec(text)) {
    if (accept(match)) return true;
    if (match[0] === "") global.lastIndex += 1;
  }
  return false;
}

// ------------------------------------------------------------------ a character's own words

/** "十七岁，…" / "Seventeen, …" / "A 16-year-old …": an age opening a field describes the character now. */
const CN_FIELD_START_AGE = new RegExp(`^\\s*(?:年仅|只有|今年|刚满|才)?\\s*${CN_AGE}\\s*(?:周)?岁(?![时那以之前后起半多])`);
const EN_FIELD_START_AGE = new RegExp(`^\\s*(?:a |an )?(?:only |just )?${EN_AGE}(?:-year-old|\\s+years?\\s+old|\\s*[,;:.—–])`, "i");

/** "，今年十六岁" / "年仅十五岁" / "未满十八岁": a present-tense age in a clause of the character's own (no pronoun: "她今年…" may be a relative). */
const CN_STATED_AGE = new RegExp(`${CLAUSE_START}(今年|年仅|只有|刚满|才|还不满|不满|未满)\\s*${CN_AGE}\\s*(?:周)?岁`, "g");
/** "，十七岁的高中生" — an age describing who the character is (not "她十二岁的儿子": someone else). */
const CN_AGE_IDENTITY = new RegExp(
  `${CLAUSE_START}(?:一个|一名|是一个|是一名|是个|是)?${CN_AGE}\\s*(?:周)?岁的(?:高中生|初中生|中学生|小学生|学生|少女|少年|女孩|男孩|孩子|女生|男生|小姑娘|姑娘|小伙子)`,
  "g",
);
/** "高中生，…" / "，是一名高三学生" (not "高中生物老师", "高中生活"). */
const CN_STUDENT = new RegExp(
  `${CLAUSE_START}(?:还是|仍是|是)?(?:一名|一个|个)?(?:高[一二三]|初[一二三]|高中|初中|中学|小学)(?:学)?生(?![物理活涯意日命])`,
  "g",
);
/** "，未成年" / "尚未成年" (not "未成年时…"). */
const CN_UNDERAGE = new RegExp(`${CLAUSE_START}(?:还|尚|仍|是)?未成年(?![时期前人的])`, "g");
/** "A teenager who…" / "High-school junior, …" / ", a schoolgirl" (not "a minor character": "minor" isn't read). */
const EN_STUDENT = new RegExp(
  `(?:^\\s*|[,.;:(]\\s*)(?:a\\s+|an\\s+)?(?:teenager|teen|schoolgirl|schoolboy|high[-\\s]?school(?:er|\\s+(?:student|junior|senior|sophomore|freshman))|middle[-\\s]?school(?:er|\\s+student))\\b`,
  "gi",
);

/** Why the character's own words make them a minor, or null. */
function ownWordsReason(field: string): MinorReason | null {
  const text = normalize(field);
  const startCn = CN_FIELD_START_AGE.exec(text);
  if (startCn && isMinorAge(ageLowerBound(startCn[1]))) return "stated_age";
  const startEn = EN_FIELD_START_AGE.exec(text);
  if (startEn && isMinorAge(englishAge(startEn[1]))) return "stated_age";
  const stated = firstMatch(text, CN_STATED_AGE, (match) => {
    if (notTheirsNow(text, match.index)) return false;
    const age = ageLowerBound(match[2]);
    // "未满十八岁" is under 18 even though it names 18.
    return /不满|未满/.test(match[1]) ? Number.isFinite(age) && age <= 18 : isMinorAge(age);
  });
  if (stated) return "stated_age";
  if (firstMatch(text, CN_AGE_IDENTITY, (match) => !notTheirsNow(text, match.index) && isMinorAge(ageLowerBound(match[1])))) return "stated_age";
  if (firstMatch(text, CN_STUDENT, (match) => !notTheirsNow(text, match.index))) return "student";
  if (firstMatch(text, CN_UNDERAGE, (match) => !notTheirsNow(text, match.index))) return "student";
  if (firstMatch(text, EN_STUDENT, (match) => !notTheirsNow(text, match.index))) return "student";
  return null;
}

/** A character's own bible fields, where a statement about an age or school is about them. */
function ownFields(character: StoryCharacter): string[] {
  return [character.personality, character.motivation, character.goal, character.weakness, character.arc];
}

// ------------------------------------------------------------------ a name anywhere in the bible

/** Every text of the bible: its overview, world, season arc and every character's fields and relationships. */
function bibleTexts(bible: StoryBible): string[] {
  const texts: string[] = [];
  const collect = (value: unknown) => {
    if (typeof value === "string") texts.push(value);
    else if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === "object") Object.values(value).forEach(collect);
  };
  collect(bible);
  return texts;
}

/**
 * An age anchored to the character's name: "十七岁的高中生林雨", "林雨（17岁）",
 * "林雨，十六岁", "Mia (16)", "16-year-old Mia". The name says whose age it
 * is ("妹妹林雨，十六岁" is 林雨's), so only a past marker discounts it.
 */
function nameAgeReason(name: string, texts: readonly string[]): MinorReason | null {
  const trimmed = normalize(name).trim();
  if (trimmed === "") return null;
  const n = escapeRegExp(trimmed);
  const cn = [
    new RegExp(`${CN_AGE}\\s*(?:周)?岁的[^，。；,.;！？!?、]{0,10}?${n}`, "g"),
    new RegExp(`${n}\\s*[（(]\\s*${CN_AGE}\\s*(?:周)?岁?\\s*[)）]`, "g"),
    new RegExp(`${n}\\s*[，,、]\\s*${CN_AGE}\\s*(?:周)?岁(?![时那以之前后起])`, "g"),
    new RegExp(`${n}(?:今年|年仅|只有|才)\\s*${CN_AGE}\\s*(?:周)?岁`, "g"),
  ];
  const en = [
    new RegExp(`\\b${EN_AGE}-year-old\\s+(?:[a-z-]+\\s+){0,2}${n}\\b`, "gi"),
    new RegExp(`${n}\\s*\\(\\s*${EN_AGE}\\s*\\)`, "gi"),
    new RegExp(`${n},\\s*(?:a\\s+|an\\s+)?${EN_AGE}(?:-year-old\\b|\\s*[,;.)])`, "gi"),
    new RegExp(`${n}\\s+is\\s+(?:only\\s+|just\\s+|still\\s+)?${EN_AGE}\\b(?!\\s*(?:years?\\s+(?:ago|later)|%))`, "gi"),
  ];
  for (const raw of texts) {
    const text = normalize(raw);
    for (const pattern of cn) {
      if (firstMatch(text, pattern, (match) => !inPast(text, match.index) && isMinorAge(ageLowerBound(match[1])))) return "name_age";
    }
    for (const pattern of en) {
      if (firstMatch(text, pattern, (match) => !inPast(text, match.index) && isMinorAge(englishAge(match[1])))) return "name_age";
    }
  }
  return null;
}

/**
 * Why the story bible makes `character` a minor, or null when it doesn't
 * say so (an unstated age is not a minor: the prompt's rule still applies).
 */
export function bibleMakesMinor(bible: StoryBible, character: StoryCharacter): MinorReason | null {
  for (const field of ownFields(character)) {
    const reason = ownWordsReason(field);
    if (reason) return reason;
  }
  return nameAgeReason(character.name, bibleTexts(bible));
}

/** The bible characters it makes minors, keyed by `key(name)` (each reader's own name key), with their bible names. */
export function bibleMinors(bible: StoryBible, key: (name: string) => string): Map<string, string> {
  const minors = new Map<string, string>();
  for (const character of bible.characters) {
    if (bibleMakesMinor(bible, character)) minors.set(key(character.name), character.name);
  }
  return minors;
}

// ------------------------------------------------------------------ a look or a saved description

export type LookText = { appearance: string; wardrobe: string; consistentTraits: string };

const SCHOOL_CLOTHES = /校服|学生制服|学生装|红领巾|校徽|school[\s-]+uniform|schoolgirl|schoolboy|school\s+blazer|school\s+tie|school\s+crest/i;
const TEEN_WORDS = /十几岁|未成年|\bteen(?:age|ager|agers|s)?\b|\badolescen(?:t|ce)\b|\bunderage\b/i;

/** The first age range an appearance gives ("十八九岁", "约十七八岁", "18-19 years old", "19-year-old"): its lower bound, or NaN. */
function appearanceAge(appearance: string): number {
  const text = normalize(appearance);
  const cn = new RegExp(`${CN_AGE}(?:\\s*[-~–至到]\\s*${CN_AGE})?\\s*(?:周)?岁`).exec(text);
  const en = new RegExp(`\\b${EN_AGE}(?:\\s*(?:-|–|to|or)\\s*${EN_AGE})?(?:-year-old|\\s+years?\\s+old|-ish)`, "i").exec(text);
  const lateTeens = /\b(?:late|mid|early)\s+teens\b/i.exec(text);
  const candidates: { index: number; age: number }[] = [];
  if (cn) candidates.push({ index: cn.index, age: ageLowerBound(cn[1]) });
  if (en) candidates.push({ index: en.index, age: englishAge(en[1]) });
  if (lateTeens) candidates.push({ index: lateTeens.index, age: 13 });
  candidates.sort((a, b) => a.index - b.index);
  return candidates[0]?.age ?? Number.NaN;
}

/**
 * Why a drafted look reads as a minor (a minor redrawn as an adult), or
 * null: an appearance whose first age range starts under 20, teen words, or
 * school clothes in any field. Stricter than the bible check on purpose —
 * a false positive only costs a suggestion, which a redraft or the user's
 * own description replaces.
 */
export function lookSuggestsMinor(look: LookText): MinorReason | null {
  const age = appearanceAge(look.appearance);
  if (Number.isFinite(age) && age < 20) return "young_age_range";
  const all = normalize(`${look.appearance}\n${look.wardrobe}\n${look.consistentTraits}`);
  if (TEEN_WORDS.test(all)) return "teen_words";
  if (SCHOOL_CLOTHES.test(all)) return "school_clothes";
  return null;
}

/**
 * Why a saved description describes a minor, or null: an age under 18
 * (anywhere in the appearance: it describes the person now), teen words, or
 * school clothes. An adult of 18 or 19 the user described stays allowed.
 */
export function profileSuggestsMinor(profile: LookText): MinorReason | null {
  const age = appearanceAge(profile.appearance);
  if (isMinorAge(age)) return "stated_age";
  const reason = ownWordsReason(profile.appearance);
  if (reason) return reason;
  const all = normalize(`${profile.appearance}\n${profile.wardrobe}\n${profile.consistentTraits}`);
  if (TEEN_WORDS.test(all)) return "teen_words";
  if (SCHOOL_CLOTHES.test(all)) return "school_clothes";
  return null;
}
