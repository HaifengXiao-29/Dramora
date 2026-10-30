import { describe, expect, it } from "vitest";

import { en } from "@/lib/i18n/messages/en";
import { zhCN } from "@/lib/i18n/messages/zh-CN";

/*
 * Chinese terms that must not drift (docs/i18n-glossary.md, review item
 * R-15 phase 2): 场景 is a LOCATION (a place a story's scenes happen in —
 * "Characters & locations" is 角色与场景), and a script's scene is 场 / 场次
 * (the script's own location field stays 地点). So a Chinese message whose
 * English says "scene" but not "location", "setting" or "place" must not say
 * 场景 — except the messages listed below, each with its reason.
 */

type Leaf = { path: string; value: string };

function leaves(node: unknown, path: string[] = []): Leaf[] {
  if (typeof node === "string") return [{ path: path.join("."), value: node }];
  if (Array.isArray(node)) return node.flatMap((child, index) => leaves(child, [...path, String(index)]));
  if (node && typeof node === "object") return Object.entries(node).flatMap(([key, child]) => leaves(child, [...path, key]));
  return [];
}

const EN = leaves(en);
const zhByPath = new Map(leaves(zhCN).map((leaf) => [leaf.path, leaf.value]));

/** The English speaks of a scene… */
const SCENE = /\bscenes?\b/i;
/** …and not of a location, setting or place (then 场景 may be right). */
const PLACE = /\b(?:locations?|settings?|plac(?:e|es|ed|ing))\b/i;

/** Chinese messages that rightly say 场景 although their English says "scene" only. */
const ALLOWED: readonly { path: string; reason: string }[] = [
  {
    path: "app.media.addShot.charactersHint",
    reason: "\"the keyframe shows the scene only\": 关键帧只呈现场景 reads as \"only the setting\" (kept, R-15 plan decision 13).",
  },
  {
    path: "app.media.shotCard.noCharacters",
    reason: "\"the keyframe shows the scene only\": 关键帧只呈现场景 reads as \"only the setting\" (kept, R-15 plan decision 13).",
  },
  {
    path: "app.media.locations.summary.notMapped.one",
    reason: "\"N scenes not mapped yet\": mapped to a location — 还没有对应场景 names the location.",
  },
  {
    path: "app.media.locations.summary.notMapped.other",
    reason: "\"N scenes not mapped yet\": mapped to a location — 还没有对应场景 names the location.",
  },
  {
    path: "app.media.locations.summary.allMapped",
    reason: "\"Every scene is mapped\": mapped to a location — 都已对应场景 names the location.",
  },
];

describe("场景 means a location, 场 / 场次 a scene", () => {
  it("no Chinese message says 场景 where its English says scene (and no location, setting or place)", () => {
    const allowed = new Set(ALLOWED.map((entry) => entry.path));
    const wrong = EN.filter(({ value }) => SCENE.test(value) && !PLACE.test(value))
      .filter(({ path }) => (zhByPath.get(path) ?? "").includes("场景") && !allowed.has(path))
      .map(({ path }) => `${path}: ${zhByPath.get(path)}`);
    expect(wrong).toEqual([]);
  });

  it("lists only messages that still need it (no stale allow-list entries)", () => {
    const stale = ALLOWED.filter(({ path }) => {
      const english = EN.find((leaf) => leaf.path === path)?.value ?? "";
      return !(zhByPath.get(path) ?? "").includes("场景") || !SCENE.test(english) || PLACE.test(english);
    }).map(({ path }) => path);
    expect(stale).toEqual([]);
  });

  it("says 场次 for the scene density of the analyzer and the public tool page (reworded, R-15 phase 2)", () => {
    expect(zhCN.app.analyzer.report.pacing.sceneDensity).toBe("场次密度");
    expect(zhCN.tools.analyzer.get.pacing).toContain("场次和信息密度");
    expect(zhCN.tools.analyzer.get.pacing).not.toContain("场景");
  });

  it("calls the story page's section 角色与场景 and a location 场景", () => {
    expect(zhCN.app.media.references.sectionTitle).toBe("角色与场景");
    expect(zhCN.app.media.locations.title).toBe("场景");
    // The script's own location field stays 地点; a scene stays 场.
    expect(zhCN.app.media.shared.sceneLabel).toContain("第 {number} 场");
  });
});
