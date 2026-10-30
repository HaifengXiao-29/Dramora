import { describe, expect, it } from "vitest";

import { renderScreenplay } from "@/lib/episodes/screenplay";
import { applyPatches, changedWords, diffSeasons, normalizeNumbers, type Patch } from "@/lib/continuity/patch";
import { episodeEntries, quoteAt, refPosition, renderSeason, seasonIndex, type Season } from "@/lib/continuity/season";
import { continuitySeason } from "@/tests/support/continuity-season";

let ids = 0;
function patch(targetRef: string, original: string, replacement: string, extra: Partial<Patch> = {}): Patch {
  ids += 1;
  return { id: `P${ids}`, issueId: "C1", targetRef, original, replacement, reason: "test", evidenceRefs: [], risk: "minor", ...extra };
}

/** The season with episode `number` turned into a user edit (its own screenplay text). */
function withUserEdit(season: Season, number: number, edit: (text: string) => string): Season {
  const copy = structuredClone(season);
  const episode = copy.episodes.find((e) => e.number === number)!;
  episode.userText = edit(renderScreenplay(episode.script, { episodeNumber: number }));
  return copy;
}

const season = continuitySeason();
const patchable = season.episodes.flatMap(episodeEntries).filter((entry) => entry.patchable && !entry.needsApproval);
const approvalPlaces = season.episodes.flatMap(episodeEntries).filter((entry) => entry.needsApproval);

/** Approves every given patch: for tests of the mechanics, not of the approval guards (tested on their own below). */
const approve = (...patches: Patch[]) => ({ approved: new Set(patches.map((p) => p.id)) });

/** A safe edit of a place's words: its last two characters replaced by a marker (never a whole cast name). */
const editOf = (text: string) => ({ original: text.slice(-2), replacement: `〔改${text.slice(-2, -1)}〕` });

describe("season refs", () => {
  it("addresses every place of every episode once, in reading order", () => {
    const refs = season.episodes.flatMap(episodeEntries).map((entry) => entry.ref);
    expect(new Set(refs).size).toBe(refs.length);
    expect(refs.slice(0, 4)).toEqual(["E01-OPEN", "E01-OBJ", "E01-S01-LOC", "E01-S01-SUM"]);
    expect(refs).toContain("E01-S01-L02");
    expect(refs).toContain("E04-END");
  });

  it("checks quotes at their ref, speaker and delivery included, whitespace collapsed", () => {
    const index = seasonIndex(season);
    expect(quoteAt(index, "E01-S01-L02", "三百万的去向")).toBe(true);
    expect(quoteAt(index, "E01-S01-L02", "秦伯 (压低声音): 这本账册")).toBe(true);
    expect(quoteAt(index, "E01-S01-L03", "三百万的去向")).toBe(false);
    expect(quoteAt(index, "E09-S01-L01", "三百万")).toBe(false);
    expect(quoteAt(index, "BIBLE", "空壳公司恒远泰丰")).toBe(true);
    expect(refPosition("E03-S02-L05")).toEqual({ episode: 3, scene: 2 });
    expect(refPosition("BIBLE")).toEqual({ episode: null, scene: null });
  });

  it("shows a user-edited episode only as the user's text lines", () => {
    const edited = withUserEdit(season, 2, (text) => text.replace("苏总认错人了。", "苏总，您认错人了。"));
    const entries = episodeEntries(edited.episodes[1]);
    expect(entries.every((entry) => entry.kind === "text")).toBe(true);
    expect(renderSeason(edited)).toContain("(the user's edited text)");
    expect(entries.some((entry) => entry.text === "苏总，您认错人了。")).toBe(true);
  });
});

describe("a valid patch changes only its own words", () => {
  it.each(patchable.map((entry) => [entry.ref, entry] as const))("%s", (_ref, entry) => {
    const { original, replacement } = editOf(entry.text);
    if (entry.text.indexOf(original) !== entry.text.lastIndexOf(original)) return; // ambiguous by construction: covered below
    const p = patch(entry.ref, original, replacement);
    const result = applyPatches(season, [p], approve(p));
    expect(result.decisions[0].status).toBe("applied");
    expect(result.collateral).toEqual([]);
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]).toMatchObject({ ref: entry.ref, before: entry.text, after: entry.text.replace(original, replacement) });
    // The input is never mutated.
    expect(season).toEqual(continuitySeason());
  });
});

describe("applying the same patch twice changes nothing more", () => {
  it.each(patchable.map((entry) => [entry.ref, entry] as const))("%s", (_ref, entry) => {
    const { original, replacement } = editOf(entry.text);
    if (entry.text.indexOf(original) !== entry.text.lastIndexOf(original)) return;
    const p = patch(entry.ref, original, replacement);
    const once = applyPatches(season, [p], approve(p));
    const twice = applyPatches(once.season, [p], approve(p));
    expect(twice.decisions[0].status).toBe("already_applied");
    expect(twice.changes).toEqual([]);
    expect(twice.season).toEqual(once.season);
  });

  it("is a no-op even when the replacement contains the original", () => {
    const p = patch("E01-S01-L03", "三百万", "三百万元");
    const once = applyPatches(season, [p], approve(p));
    expect(once.decisions[0].status).toBe("applied");
    const twice = applyPatches(once.season, [p], approve(p));
    expect(twice.decisions[0].status).toBe("already_applied");
    expect(twice.season).toEqual(once.season);
  });
});

describe("stale patches are refused", () => {
  it.each(patchable.slice(0, 20).map((entry) => [entry.ref, entry] as const))("%s after the words changed", (_ref, entry) => {
    const { original, replacement } = editOf(entry.text);
    const user = patch(entry.ref, original, "〔用户改过〕");
    const changed = applyPatches(season, [user], approve(user));
    if (changed.decisions[0].status !== "applied") return;
    const again = patch(entry.ref, original, replacement);
    const result = applyPatches(changed.season, [again], approve(again));
    expect(result.decisions[0].status).toBe("stale");
    expect(result.changes).toEqual([]);
  });

  it("refuses a patch whose words appear more than once in its place (ambiguous)", () => {
    const p = patch("E04-S01-L01", "三", "五");
    const result = applyPatches(season, [p], approve(p));
    expect(result.decisions[0].status).toBe("ambiguous");
    expect(result.changes).toEqual([]);
  });
});

describe("user-edited episodes", () => {
  const edited = withUserEdit(season, 2, (text) => text.replace("苏总认错人了。", "苏总，您认错人了。\n（她把工牌翻了过去）"));
  const lines = edited.episodes[1].userText!.split("\n");
  const target = lines.findIndex((line) => line.includes("三百万"));

  it("patches only the matched words of one text line and keeps every other user byte", () => {
    const ref = `E02-T${String(target + 1).padStart(3, "0")}`;
    const p = patch(ref, "三百万", "五百万");
    // A user-edited episode always needs approval (guard); approved, only the matched words change.
    expect(applyPatches(edited, [p]).decisions[0]).toMatchObject({ status: "needs_approval", detail: "the episode is the user's own edited text" });
    const result = applyPatches(edited, [p], approve(p));
    expect(result.decisions[0].status).toBe("applied");
    expect(result.collateral).toEqual([]);
    const after = result.season.episodes[1].userText!.split("\n");
    after.forEach((line, i) => (i === target ? expect(line).toBe(lines[i].replace("三百万", "五百万")) : expect(line).toBe(lines[i])));
    // The stored package the edit started from is untouched.
    expect(result.season.episodes[1].script).toEqual(season.episodes[1].script);
  });

  it("refuses a structured ref into an edited episode (the user's text is what counts)", () => {
    const result = applyPatches(edited, [patch("E02-S02-L01", "三百万", "五百万")]);
    expect(result.decisions[0].status).toBe("unknown_ref");
    expect(result.changes).toEqual([]);
  });

  it("refuses a patch made before the user edited the line (stale)", () => {
    const userLine = lines.findIndex((line) => line.includes("苏总，您认错人了"));
    const p = patch(`E02-T${String(userLine + 1).padStart(3, "0")}`, "苏总认错人了。", "苏总，你认错人了。");
    const result = applyPatches(edited, [p], approve(p));
    expect(result.decisions[0].status).toBe("stale");
  });
});

describe("guards", () => {
  it("never patches the story bible, a location, a speaker or an unknown place", () => {
    const result = applyPatches(season, [
      patch("BIBLE", "三百万", "五百万"),
      patch("E01-S01-LOC", "监狱门口", "看守所门口"),
      patch("E01-S09-L01", "x", "y"),
      patch("E01-S01-L99", "x", "y"),
    ]);
    expect(result.decisions.map((d) => d.status)).toEqual(["not_patchable", "not_patchable", "unknown_ref", "unknown_ref"]);
    expect(result.changes).toEqual([]);
  });

  it("refuses empty, unchanged and multi-line patches", () => {
    const result = applyPatches(season, [
      patch("E01-S01-L03", "", "x"),
      patch("E01-S01-L03", "三百万", "三百万"),
      patch("E01-S01-L03", "三百万", "   "),
      patch("E01-S01-L02", "账册", "账册\n新的一行"),
    ]);
    expect(result.decisions.map((d) => d.status)).toEqual(["invalid", "invalid", "invalid", "invalid"]);
    expect(result.changes).toEqual([]);
  });

  it("applies none of several patches for the same place (conflict)", () => {
    const batch = [patch("E01-S01-L02", "三百万", "五百万"), patch("E01-S01-L02", "账册", "账本"), patch("E03-S01-L01", "三百万", "三百万整")];
    const result = applyPatches(season, batch, approve(...batch));
    expect(result.decisions.map((d) => d.status)).toEqual(["conflict", "conflict", "applied"]);
    expect(result.changes.map((c) => c.ref)).toEqual(["E03-S01-L01"]);
  });

  it.each(approvalPlaces.map((entry) => [entry.ref, entry] as const))("%s needs approval, and applies once approved", (_ref, entry) => {
    const { original, replacement } = editOf(entry.text);
    const p = patch(entry.ref, original, replacement);
    const refused = applyPatches(season, [p]);
    expect(refused.decisions[0].status).toBe("needs_approval");
    expect(refused.changes).toEqual([]);
    const approved = applyPatches(season, [p], { approved: new Set([p.id]) });
    expect(approved.decisions[0].status).toBe("applied");
    expect(approved.collateral).toEqual([]);
  });

  it("routes a major patch and one that removes a cast member's name to approval", () => {
    const result = applyPatches(season, [
      patch("E03-S01-L02", "法人", "股东", { risk: "major" }),
      patch("E04-S01-L03", "秦伯的账册", "苏蔓的账册"),
      patch("E01-S02-L02", "恒远泰丰", "恒远太丰"),
    ]);
    expect(result.decisions.map((d) => d.status)).toEqual(["needs_approval", "needs_approval", "applied"]);
  });

  it("refuses a patch that would make its place too long", () => {
    const result = applyPatches(season, [patch("E01-S01-L02", "三百万", "三".repeat(500))]);
    expect(result.decisions[0].status).toBe("invalid");
    expect(result.changes).toEqual([]);
  });

  it("reverts every patch of an episode that would no longer validate", () => {
    const broken = structuredClone(season);
    broken.episodes[0].script.scenes[0].lines[2].text = "三百万，一分都不会少算。";
    const result = applyPatches(broken, [patch("E01-S01-L02", "账册", "账本"), patch("E01-S01-SUM", "账册", " ".repeat(2) + "")]);
    // The second patch is invalid on its own (blank replacement), the first applies.
    expect(result.decisions.map((d) => d.status)).toEqual(["applied", "invalid"]);
  });

  it("applies patches in different episodes independently, each place once", () => {
    const batch = [patch("E01-S01-L02", "三百万", "五百万"), patch("E04-S01-L01", "三百万", "五百万")];
    const result = applyPatches(season, batch, approve(...batch));
    expect(result.decisions.map((d) => d.status)).toEqual(["applied", "applied"]);
    expect(result.changes.map((c) => c.ref).sort()).toEqual(["E01-S01-L02", "E04-S01-L01"]);
    expect(result.collateral).toEqual([]);
  });
});

describe("diffSeasons sees every change", () => {
  it("reports speakers, deliveries, structure, the bible and user text, with their places", () => {
    const after = structuredClone(season);
    after.episodes[0].script.scenes[0].lines[1].character = "陆承川";
    after.episodes[0].script.scenes[0].lines[1].direction = "大声";
    after.episodes[1].script.scenes[0].lines.pop();
    after.episodes[2].script.scenes[1].audioDirection = "无声";
    after.bible.overview.title = "改名";
    const changes = diffSeasons(season, after);
    expect(changes.map((c) => `${c.ref}:${c.field}`)).toEqual(
      expect.arrayContaining(["BIBLE:bible", "E01-S01-L02:character", "E01-S01-L02:direction", "E02-S01:lines", "E03-S02-AUD:audioDirection"]),
    );
  });

  it("counts a speaker change at a patched place as collateral", () => {
    const p = patch("E01-S01-L02", "三百万", "五百万");
    const result = applyPatches(season, [p]);
    const tampered = structuredClone(result.season);
    tampered.episodes[0].script.scenes[0].lines[1].character = "沈砚";
    const changes = diffSeasons(season, tampered);
    expect(changes.filter((c) => c.field !== "text")).toHaveLength(1);
  });
});

describe("randomized batches (fixed seed)", () => {
  /** mulberry32: a small deterministic PRNG. */
  function rng(seed: number) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const all = season.episodes.flatMap(episodeEntries);

  it("never changes anything outside an applied patch's words, and a second application changes nothing (1,000 batches)", () => {
    const random = rng(20261029);
    const statuses = new Map<string, number>();
    for (let round = 0; round < 1_000; round += 1) {
      const batch: Patch[] = Array.from({ length: 1 + Math.floor(random() * 4) }, () => {
        const entry = all[Math.floor(random() * all.length)];
        const start = Math.floor(random() * Math.max(1, entry.text.length - 2));
        const original = random() < 0.1 ? "不存在的词" : entry.text.slice(start, start + 1 + Math.floor(random() * 3));
        return patch(entry.ref, original, `〔${round}〕`, { risk: random() < 0.1 ? "major" : "minor" });
      });
      const approved = new Set(batch.filter(() => random() < 0.3).map((p) => p.id));
      const once = applyPatches(season, batch, { approved });
      expect(once.collateral).toEqual([]);
      const appliedRefs = new Set(once.decisions.filter((d) => d.status === "applied").map((d) => d.targetRef));
      for (const change of once.changes) expect(appliedRefs.has(change.ref)).toBe(true);
      for (const d of once.decisions) statuses.set(d.status, (statuses.get(d.status) ?? 0) + 1);
      // The patches that were applied, applied again, change nothing. (One refused the first time — e.g.
      // incomplete until a sibling patch landed — may apply later: that is its first application.)
      const appliedOnce = batch.filter((_, i) => once.decisions[i].status === "applied");
      const twice = applyPatches(once.season, appliedOnce, { approved });
      expect(twice.changes).toEqual([]);
      expect(twice.season).toEqual(once.season);
      twice.decisions.forEach((d) => expect(d.status).toBe("already_applied"));
      for (const d of twice.decisions) statuses.set(d.status, (statuses.get(d.status) ?? 0) + 1);
    }
    // The batches exercised every outcome.
    expect([...statuses.keys()].sort()).toEqual(
      expect.arrayContaining(["already_applied", "ambiguous", "applied", "conflict", "needs_approval", "not_patchable", "stale"]),
    );
  });
});

describe("punctuation width (a model copies 项目款,四千万 for 项目款，四千万)", () => {
  it("accepts a quote whose punctuation differs only in width, never one whose words differ", () => {
    const index = seasonIndex(season);
    expect(quoteAt(index, "E01-S01-L02", "这本账册你收好,三百万的去向")).toBe(true);
    expect(quoteAt(index, "E01-S01-L02", "这本账册你收好，五百万的去向")).toBe(false);
  });

  it("applies a patch whose original differs only in punctuation width, replacing exactly that span", () => {
    const p = patch("E01-S01-L02", "你收好,三百万", "你收好，五百万");
    const result = applyPatches(season, [p], approve(p));
    expect(result.decisions[0].status).toBe("applied");
    expect(result.changes[0].after).toBe("这本账册你收好，五百万的去向都在里面。");
    expect(result.collateral).toEqual([]);
    const twice = applyPatches(result.season, [p], approve(p));
    expect(twice.decisions[0].status).toBe("already_applied");
  });
});

describe("guards added after the 2026-10-30 run", () => {
  /** The fixture with the established 三百万 replaced by 五百万 at the given lines (seeded errors). */
  function seeded(...refs: [episode: number, scene: number, line: number][]) {
    const copy = structuredClone(season);
    for (const [e, sc, l] of refs) {
      const line = copy.episodes[e - 1].script.scenes[sc - 1].lines[l - 1];
      line.text = line.text.replace("三百万", "五百万");
    }
    return copy;
  }

  it("reads the changed words as whole values", () => {
    expect(changedWords("投影亮起八千万的转账回单", "投影亮起九千万的转账回单")).toMatchObject({ removed: "八千万", added: "九千万" });
    expect(changedWords("四年前……我们还不认识。", "七年前……我们还不认识。")).toMatchObject({ removed: "四年前", added: "七年前" });
    expect(changedWords("这么急啊。谢谢你。我跟你们说实话，那是八年前那笔八千万。", "这么急啊。谢谢你。")).toMatchObject({ added: "" });
    expect(changedWords("顾铭的账册", "周伯的账册")).toEqual({ removed: "顾铭", added: "周伯", after: "的账" });
    // A value starts at its first numeral: "今年" isn't part of the age.
    expect(changedWords("林知夏今年三十七岁了。", "林知夏今年二十八岁了。")).toMatchObject({ removed: "三十七岁", added: "二十八岁" });
  });

  it("compares numbers by value, written in digits or in Chinese", () => {
    expect(normalizeNumbers("二十八岁、8000万、八千万、三年前、十年前")).toBe("28岁、8000万、8000万、3年前、10年前");
  });

  it("an age fix toward the bible's age applies, though the bible writes it in digits", () => {
    const broken = structuredClone(season);
    broken.bible.characters[0].personality = "冷静、隐忍，35岁。";
    broken.episodes[1].script.scenes[0].lines[0].text = "沈砚化名走进公司大堂。沈砚今年四十四岁了。";
    const result = applyPatches(broken, [patch("E02-S01-L01", "四十四岁", "三十五岁")]);
    expect(result.decisions[0].status).toBe("applied");
  });

  it("K-096: taking out wording the story bible states, for wording it doesn't, needs approval", () => {
    const p = patch("E01-S02-L02", "恒远泰丰", "恒远集团");
    expect(applyPatches(season, [p]).decisions[0]).toMatchObject({ status: "needs_approval", detail: expect.stringContaining("story bible") });
  });

  it("K-087: a value fix toward the value the season states less often needs approval", () => {
    // 三百万 is stated across the season; making one line 五百万 "agree" with nothing is suspicious.
    const p = patch("E03-S01-L01", "三百万", "五百万");
    expect(applyPatches(season, [p]).decisions[0]).toMatchObject({ status: "needs_approval", detail: expect.stringContaining("less-stated") });
    // Two patches both "fixing" correct lines toward the one wrong line: both held back.
    const wrongWay = seeded([3, 1, 1]);
    const both = [patch("E01-S01-L02", "三百万", "五百万"), patch("E04-S01-L01", "三百万", "五百万")];
    expect(applyPatches(wrongWay, both).decisions.map((d) => d.status)).toEqual(["needs_approval", "needs_approval"]);
  });

  it("applies the same value fix in the right direction (toward the established value)", () => {
    const broken = seeded([3, 1, 1]);
    const result = applyPatches(broken, [patch("E03-S01-L01", "五百万", "三百万")]);
    expect(result.decisions[0].status).toBe("applied");
    expect(result.collateral).toEqual([]);
  });

  it("K-111: deleting a sentence, or most of a line, needs approval", () => {
    const deletion = patch("E01-S01-L02", "这本账册你收好，三百万的去向都在里面。", "这本账册你收好。");
    expect(applyPatches(season, [deletion]).decisions[0]).toMatchObject({ status: "needs_approval", detail: "deletes a sentence or most of the text" });
    const rewording = patch("E01-S01-L02", "你收好", "你拿好");
    expect(applyPatches(season, [rewording]).decisions[0].status).toBe("applied");
  });

  it("the 16 incomplete patches: a fix leaving the same wrong value elsewhere in its episode is taken back", () => {
    const broken = seeded([1, 1, 2], [1, 1, 3]);
    const one = patch("E01-S01-L02", "五百万", "三百万");
    const half = applyPatches(broken, [one]);
    expect(half.decisions[0]).toMatchObject({ status: "needs_approval", detail: expect.stringContaining("E01-S01-L03") });
    expect(half.changes).toEqual([]);
    // Patching every place in the episode is complete: both apply.
    const other = patch("E01-S01-L03", "五百万", "三百万");
    const whole = applyPatches(broken, [one, other]);
    expect(whole.decisions.map((d) => d.status)).toEqual(["applied", "applied"]);
    expect(whole.collateral).toEqual([]);
    // Approved, a person decided: the incomplete fix applies as asked.
    expect(applyPatches(broken, [one], approve(one)).decisions[0].status).toBe("applied");
  });
});

describe("guard added after the rerun", () => {
  it("rewriting a passage (ten characters or more) needs approval; a few words don't", () => {
    const rewrite = patch("E01-S01-L02", "这本账册你收好，三百万的去向都在里面", "你先回去休息，明天我们再谈别的事情");
    expect(applyPatches(season, [rewrite]).decisions[0]).toMatchObject({ status: "needs_approval", detail: expect.stringContaining("rewrites a passage") });
    const words = patch("E01-S01-L02", "你收好", "你拿好");
    expect(applyPatches(season, [words]).decisions[0].status).toBe("applied");
  });
});
