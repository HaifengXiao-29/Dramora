import { describe, expect, it } from "vitest";

import { fullWidthPunctuation, withFullWidthPunctuation } from "@/lib/ai/schemas/cjk-punctuation";
import { parseDialogueInScript, parseGeneratedEpisodeScript, parseSceneInScript, parseStoredEpisodeScript } from "@/lib/ai/schemas/episode";
import { sampleEpisodeScript, sampleScene } from "@/tests/support/fake-ai";

describe("fullWidthPunctuation", () => {
  it("makes the half-width marks of Chinese text full-width", () => {
    // As the 2026-10-29 benchmark found them in claude-sonnet-5-5's scripts.
    expect(fullWidthPunctuation("林晚把钥匙交给阿禾的隐瞒成为线索,并把怀疑引向周屿")).toBe("林晚把钥匙交给阿禾的隐瞒成为线索，并把怀疑引向周屿");
    expect(fullWidthPunctuation("你是谁?我不认识你!")).toBe("你是谁？我不认识你！");
    expect(fullWidthPunctuation("他说:我们走;别回头")).toBe("他说：我们走；别回头");
  });

  it("drops the spaces around a converted mark", () => {
    expect(fullWidthPunctuation("你好 , 我是林晚")).toBe("你好，我是林晚");
    expect(fullWidthPunctuation("等一下, OK")).toBe("等一下，OK");
    expect(fullWidthPunctuation("OK, 我们走")).toBe("OK，我们走");
  });

  it("converts marks next to Chinese punctuation and quotes", () => {
    expect(fullWidthPunctuation("“走吧”,他说")).toBe("“走吧”，他说");
    expect(fullWidthPunctuation("真的吗」?")).toBe("真的吗」？");
  });

  it("makes a parenthesis pair full-width when it holds or touches Chinese", () => {
    expect(fullWidthPunctuation("林知夏(画外音)")).toBe("林知夏（画外音）");
    expect(fullWidthPunctuation("他拿起手机(iPhone)看了一眼")).toBe("他拿起手机（iPhone）看了一眼");
    expect(fullWidthPunctuation("走廊尽头(左转")).toBe("走廊尽头(左转");
  });

  it("leaves English, numbers, periods and anything without Chinese alone", () => {
    expect(fullWidthPunctuation("Wait, what? No: never (ever)!")).toBe("Wait, what? No: never (ever)!");
    expect(fullWidthPunctuation("下午3:30见,带1,000块")).toBe("下午3:30见，带1,000块");
    expect(fullWidthPunctuation("他转身离开.然后")).toBe("他转身离开.然后");
    expect(fullWidthPunctuation("等等...你说什么")).toBe("等等...你说什么");
    expect(fullWidthPunctuation("PPT 讲完了")).toBe("PPT 讲完了");
  });

  it("is idempotent and keeps the length or shortens it", () => {
    const text = "你好 , 我是林晚(画外音)?";
    const once = fullWidthPunctuation(text);
    expect(fullWidthPunctuation(once)).toBe(once);
    expect(once.length).toBeLessThanOrEqual(text.length);
  });

  it("maps every string of an answer and nothing else", () => {
    expect(withFullWidthPunctuation({ "a,b": "你好,我", n: 3, list: ["是吗?", null], ok: true })).toEqual({ "a,b": "你好，我", n: 3, list: ["是吗？", null], ok: true });
  });
});

function chineseScene(number: number) {
  return {
    ...sampleScene(number),
    location: "老宅,二楼",
    characters: ["林晚(画外音)", "周屿"],
    summary: "林晚发现了钥匙,周屿沉默",
    lines: [
      { kind: "action" as const, character: null, text: "雨声中,门被推开", direction: null },
      { kind: "dialogue" as const, character: "林晚(画外音)", text: "你是谁?", direction: "低声,警惕" },
    ],
  };
}

describe("validating new scripts", () => {
  it("makes a generated script's Chinese punctuation full-width, speakers included", () => {
    const parsed = parseGeneratedEpisodeScript({ ...sampleEpisodeScript(3), scenes: [1, 2, 3].map(chineseScene) });
    expect(parsed.success).toBe(true);
    const scene = parsed.data!.scenes[0];
    expect(scene.location).toBe("老宅，二楼");
    expect(scene.lines[1]).toMatchObject({ character: "林晚（画外音）", text: "你是谁？", direction: "低声，警惕" });
    // The speaker and the cast list are converted alike, so no extra cast entry appears.
    expect(scene.characters).toEqual(["林晚（画外音）", "周屿"]);
  });

  it("never rewrites a stored script", () => {
    const stored = { ...sampleEpisodeScript(3), scenes: [1, 2, 3].map(chineseScene) };
    const parsed = parseStoredEpisodeScript(stored);
    expect(parsed.success).toBe(true);
    expect(parsed.data!.scenes[0].location).toBe("老宅,二楼");
  });

  it("converts only the regenerated scene, never the rest of the stored script", () => {
    const stored = { ...sampleEpisodeScript(3), scenes: [1, 2, 3].map(chineseScene) };
    const merged = parseSceneInScript({ scene: chineseScene(2) }, stored, 2);
    expect(merged.success).toBe(true);
    expect(merged.data!.scenes[1].summary).toBe("林晚发现了钥匙，周屿沉默");
    expect(merged.data!.scenes[0].summary).toBe("林晚发现了钥匙,周屿沉默");
  });

  it("converts only the rewritten dialogue, never the speakers or the rest of the scene", () => {
    const stored = { ...sampleEpisodeScript(3), scenes: [1, 2, 3].map(chineseScene) };
    const merged = parseDialogueInScript({ dialogue: [{ index: 1, text: "你到底是谁?", direction: "颤抖,后退" }] }, stored, 1);
    expect(merged.success).toBe(true);
    const scene = merged.data!.scenes[0];
    expect(scene.lines[1]).toMatchObject({ character: "林晚(画外音)", text: "你到底是谁？", direction: "颤抖，后退" });
    expect(scene.lines[0].text).toBe("雨声中,门被推开");
  });
});
