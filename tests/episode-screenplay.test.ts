import { describe, expect, it } from "vitest";

import type { EpisodeScript } from "@/lib/ai/schemas/episode";
import { TIMES_OF_DAY, timeOfDayLabel } from "@/lib/config/episodes";
import { renderScreenplay } from "@/lib/episodes/screenplay";
import { sampleEpisodeScript, sampleScene } from "@/tests/support/fake-ai";

const SCENE_1 = [
  "SCENE 1 — LIGHTHOUSE STAIRWELL — NIGHT",
  "Characters: Mara Quinn, Elias Venn",
  "[VISUAL] Handheld close-up on Mara's hands turning the ledger page.",
  "[AUDIO] Low foghorn under a ticking clock.",
  "",
  "[ACTION] Fog presses against the cracked window.",
  "MARA QUINN (quiet, certain):",
  "You signed it after she died.",
  "ELIAS VENN:",
  "Paper remembers what people forget.",
  "",
  "[HOOK] A light flickers on at the top of the stairs (scene 1).",
  "",
  "CUT TO",
].join("\n");

const SCENE_2 = [
  "SCENE 2 — TOWN ARCHIVE — DAY",
  "Characters: Mara Quinn, Elias Venn",
  "[VISUAL] Handheld close-up on Mara's hands turning the ledger page.",
  "[AUDIO] Low foghorn under a ticking clock.",
  "",
  "[ACTION] Fog presses against the cracked window.",
  "MARA QUINN (quiet, certain):",
  "You signed it after she died.",
  "ELIAS VENN:",
  "Paper remembers what people forget.",
  "",
  "[HOOK] A light flickers on at the top of the stairs (scene 2).",
].join("\n");

describe("renderScreenplay", () => {
  it("renders the heading, objective, hook, each scene and the cliffhanger as a screenplay", () => {
    expect(renderScreenplay(sampleEpisodeScript(2), { episodeNumber: 3 })).toBe(
      [
        "EPISODE 3 — THE LEDGER TURNS",
        "Objective: Mara proves the deed was signed after her mother's death.",
        "Opening hook: A door slams on the lighthouse stairs.",
        SCENE_1,
        SCENE_2,
        "ENDING CLIFFHANGER: Someone has been reading Mara's notes.",
      ].join("\n\n"),
    );
  });

  it("uses the title alone as the heading without an episode number", () => {
    const text = renderScreenplay(sampleEpisodeScript(2));
    expect(text.startsWith("THE LEDGER TURNS\n\nObjective: ")).toBe(true);
    expect(text).not.toContain("EPISODE ");
    expect(renderScreenplay(sampleEpisodeScript(2), { episodeNumber: 3 })).toBe(
      text.replace("THE LEDGER TURNS", "EPISODE 3 — THE LEDGER TURNS"),
    );
  });

  it("renders every scene in order with its number", () => {
    const text = renderScreenplay(sampleEpisodeScript(12), { episodeNumber: 20 });
    const headings = text.split("\n").filter((line) => line.startsWith("SCENE "));
    expect(headings).toHaveLength(12);
    expect(headings.map((line) => Number(/^SCENE (\d+) —/.exec(line)?.[1]))).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    );
    expect(text.startsWith("EPISODE 20 — ")).toBe(true);
  });

  it("leaves out an empty hook and transition, and a missing delivery direction", () => {
    const script = sampleEpisodeScript(2);
    script.scenes[0] = { ...sampleScene(1), sceneHook: null, transition: null };
    const text = renderScreenplay(script);
    const scene = text.slice(text.indexOf("SCENE 1 —"), text.indexOf("\n\nSCENE 2 —"));
    expect(scene.startsWith("SCENE 1 — LIGHTHOUSE STAIRWELL — NIGHT\n")).toBe(true);
    expect(scene).not.toContain("[HOOK]");
    expect(scene).not.toContain("CUT TO");
    expect(scene).toContain("ELIAS VENN:\nPaper remembers what people forget.");
    expect(scene.endsWith("Paper remembers what people forget.")).toBe(true);
  });

  it("labels every time of day", () => {
    for (const { value, label } of TIMES_OF_DAY) {
      const script = sampleEpisodeScript(2);
      script.scenes[0].timeOfDay = value;
      expect(renderScreenplay(script)).toContain(`SCENE 1 — LIGHTHOUSE STAIRWELL — ${label.toUpperCase()}\n`);
      expect(timeOfDayLabel(value)).toBe(label);
    }
    // Stored values from an older schema still render.
    expect(timeOfDayLabel("noon")).toBe("noon");
  });

  it("is deterministic and doesn't change the script", () => {
    const script: EpisodeScript = sampleEpisodeScript(4);
    const before = structuredClone(script);
    expect(renderScreenplay(script, { episodeNumber: 1 })).toBe(renderScreenplay(script, { episodeNumber: 1 }));
    expect(script).toEqual(before);
  });

  it("renders the sample's screenplay well within the stored limit", () => {
    const text = renderScreenplay(sampleEpisodeScript(12), { episodeNumber: 20 });
    expect(text.length).toBeGreaterThan(0);
    expect(text.length).toBeLessThan(40_000);
  });
});
