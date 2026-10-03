import { describe, expect, it } from "vitest";

import { CREDIT_COSTS, EPISODES_PER_OUTLINE_CHARGE, episodeOutlineCost } from "@/lib/config/credits";
import { DASHBOARD_NAV } from "@/lib/config/navigation";
import {
  PIPELINE_ORDER,
  SEASON_EXAMPLE_CREDITS,
  STAGES,
  describeCreditCosts,
  formatStageCost,
  isAnyCreditToolLive,
  statusVerb,
  toolsByStatus,
  type Stage,
  type StageId,
  type StageStatus,
} from "@/lib/config/release";

const STATUSES: StageStatus[] = ["live", "in_development", "planned"];

/** Widened view of a stage, so checks don't depend on today's literal statuses. */
const stage = (id: StageId): Stage => STAGES[id];

const navItem = (href: string) => {
  const item = DASHBOARD_NAV.find((nav) => nav.href === href);
  if (!item) throw new Error(`Missing nav item ${href}`);
  return item;
};

/** Runs `fn` with some stage statuses overridden, then restores them. */
function withStatuses(overrides: Partial<Record<StageId, StageStatus>>, fn: () => void) {
  const saved = PIPELINE_ORDER.map((id) => [id, stage(id).status] as const);
  try {
    for (const [id, status] of Object.entries(overrides) as [StageId, StageStatus][]) stage(id).status = status;
    fn();
  } finally {
    for (const [id, status] of saved) stage(id).status = status;
  }
}

/**
 * The release as of Milestone 7: every stage is live — Projects, the Drama
 * Analyzer, the Story Generator (story + outline) and the Episode Generator
 * (episode script + production breakdown).
 */
const TODAY: Partial<Record<StageId, StageStatus>> = {
  idea: "live",
  analyze: "live",
  story: "live",
  episodes: "live",
  scenes: "live",
  production: "live",
};

/** Milestone 6: the Episode Generator (scenes + production) was planned. */
const M6: Partial<Record<StageId, StageStatus>> = { ...TODAY, scenes: "planned", production: "planned" };

/** Milestone 5: Projects and the Drama Analyzer were live. */
const M5: Partial<Record<StageId, StageStatus>> = { ...M6, story: "planned", episodes: "planned" };

/** Before the Analyzer shipped (Milestones 2–4): only the free Projects stage was live. */
const PRE_ANALYZER: Partial<Record<StageId, StageStatus>> = { ...M5, analyze: "in_development" };

describe("release status drift", () => {
  it("keeps the dashboard's coming-soon flags in sync with the stages", () => {
    expect(Boolean(navItem("/dashboard/analyzer").comingSoon)).toBe(stage("analyze").status !== "live");
    expect(Boolean(navItem("/dashboard/stories").comingSoon)).toBe(stage("story").status !== "live");
  });

  it("ships the story bible and the episode outline together (one tool, one page)", () => {
    expect(stage("episodes").tool).toBe(stage("story").tool);
    expect(stage("episodes").status).toBe(stage("story").status);
  });

  it("marks no stage but the Analyzer as in development until the Analyzer ships", () => {
    if (stage("analyze").status === "live") return;
    const others = PIPELINE_ORDER.filter((id) => id !== "analyze" && stage(id).status === "in_development");
    expect(others).toEqual([]);
  });

  it("ships the episode script and the production breakdown together (one tool, one page)", () => {
    expect(stage("production").tool).toBe(stage("scenes").tool);
    expect(stage("production").status).toBe(stage("scenes").status);
  });

  it("matches today's release: Projects, the Drama Analyzer, the Story Generator and the Episode Generator are live", () => {
    expect(PIPELINE_ORDER.map((id) => [id, stage(id).status])).toEqual(
      PIPELINE_ORDER.map((id) => [id, TODAY[id]]),
    );
    expect(navItem("/dashboard/analyzer").comingSoon).toBeFalsy();
    expect(navItem("/dashboard/stories").comingSoon).toBeFalsy();
  });

  it("ships episode scripts and production breakdowns (Milestone 7)", () => {
    expect(stage("scenes").status).toBe("live");
    expect(stage("production").status).toBe("live");
  });

  it("lists every stage once, in pipeline order", () => {
    expect([...PIPELINE_ORDER].sort()).toEqual(Object.keys(STAGES).sort());
    expect(PIPELINE_ORDER.map((id) => stage(id).number)).toEqual(["01", "02", "03", "04", "05", "06"]);
  });
});

describe("SEASON_EXAMPLE_CREDITS", () => {
  it("is 1 story + 1 ten-episode outline + 10 episode scripts", () => {
    expect(SEASON_EXAMPLE_CREDITS).toBe(
      CREDIT_COSTS.GENERATE_STORY + CREDIT_COSTS.GENERATE_EPISODE_OUTLINE + 10 * CREDIT_COSTS.GENERATE_EPISODE_SCRIPT,
    );
  });
});

describe("statusVerb", () => {
  it.each([
    ["live", "can"],
    ["in_development", "is being built to"],
    ["planned", "is planned to"],
  ] as const)("%s → %s", (status, verb) => {
    expect(statusVerb(status)).toBe(verb);
  });
});

describe("formatStageCost", () => {
  it("shows free and unset costs", () => {
    expect(formatStageCost("idea")).toBe("Free");
    expect(formatStageCost("production")).toBe("Included with the episode script");
  });

  it("prefixes unshipped costs with Expected", () => {
    for (const status of ["in_development", "planned"] as const) {
      withStatuses({ analyze: status, scenes: status }, () => {
        expect(formatStageCost("analyze")).toBe(`Expected: ${CREDIT_COSTS.ANALYZE_DRAMA} credits per analysis`);
        expect(formatStageCost("scenes")).toBe(`Expected: ${CREDIT_COSTS.GENERATE_EPISODE_SCRIPT} credits per episode script`);
      });
    }
  });

  it("drops the prefix once a stage is live", () => {
    withStatuses({ analyze: "live" }, () => {
      expect(formatStageCost("analyze")).toBe(`${CREDIT_COSTS.ANALYZE_DRAMA} credits per analysis`);
    });
  });

  it("states the live tools' real costs", () => {
    expect(formatStageCost("analyze")).toBe(`${CREDIT_COSTS.ANALYZE_DRAMA} credits per analysis`);
    expect(formatStageCost("story")).toBe(`${CREDIT_COSTS.GENERATE_STORY} credits per story`);
    expect(formatStageCost("episodes")).toBe(`${CREDIT_COSTS.GENERATE_EPISODE_OUTLINE} credits per 10-episode outline`);
    expect(formatStageCost("scenes")).toBe(`${CREDIT_COSTS.GENERATE_EPISODE_SCRIPT} credits per episode script`);
    expect(formatStageCost("production")).toBe("Included with the episode script");
  });

  it("stated the Episode Generator's cost as expected before it shipped (Milestone 6)", () => {
    withStatuses(M6, () => {
      expect(formatStageCost("scenes")).toBe(`Expected: ${CREDIT_COSTS.GENERATE_EPISODE_SCRIPT} credits per episode script`);
    });
  });

  it("charges the outline per 10 episodes, matching its cost unit", () => {
    expect(episodeOutlineCost(10)).toBe(stage("episodes").creditCost);
    expect(stage("episodes").costUnit).toBe(`per ${EPISODES_PER_OUTLINE_CHARGE}-episode outline`);
  });

  it("formats every stage from its config", () => {
    for (const id of PIPELINE_ORDER) {
      const { creditCost, costUnit, status } = stage(id);
      const expected =
        creditCost === null
          ? (STAGES[id] as Stage).costLabel ?? "Cost not set"
          : creditCost === 0
            ? "Free"
            : `${status === "live" ? "" : "Expected: "}${creditCost} credits ${costUnit}`;
      expect(formatStageCost(id)).toBe(expected);
    }
  });
});

describe("isAnyCreditToolLive", () => {
  it("ignores free live stages", () => {
    withStatuses(PRE_ANALYZER, () => expect(isAnyCreditToolLive()).toBe(false));
  });

  it("turns true when a paid stage ships", () => {
    withStatuses({ ...PRE_ANALYZER, analyze: "live" }, () => expect(isAnyCreditToolLive()).toBe(true));
  });

  it("is true now that the Drama Analyzer, the Story Generator and the Episode Generator are live", () => {
    expect(isAnyCreditToolLive()).toBe(true);
  });
});

describe("toolsByStatus", () => {
  it("names each tool once, in pipeline order", () => {
    withStatuses(TODAY, () => {
      expect(toolsByStatus("live")).toEqual([STAGES.idea.tool, STAGES.analyze.tool, STAGES.story.tool, STAGES.scenes.tool]);
      expect(toolsByStatus("in_development")).toEqual([]);
      // Story + Episodes share one tool, as do Scenes + Production.
      expect(STAGES.episodes.tool).toBe(STAGES.story.tool);
      expect(STAGES.production.tool).toBe(STAGES.scenes.tool);
      expect(toolsByStatus("planned")).toEqual([]);
    });
  });

  it("listed the Episode Generator as planned before it shipped", () => {
    withStatuses(M6, () => {
      expect(toolsByStatus("live")).toEqual([STAGES.idea.tool, STAGES.analyze.tool, STAGES.story.tool]);
      expect(toolsByStatus("planned")).toEqual([STAGES.scenes.tool]);
    });
  });

  it("listed the Story Generator as planned before it shipped", () => {
    withStatuses(M5, () => {
      expect(toolsByStatus("live")).toEqual([STAGES.idea.tool, STAGES.analyze.tool]);
      expect(toolsByStatus("planned")).toEqual([STAGES.story.tool, STAGES.scenes.tool]);
    });
  });

  it("listed the Analyzer as in development before it shipped", () => {
    withStatuses(PRE_ANALYZER, () => {
      expect(toolsByStatus("live")).toEqual([STAGES.idea.tool]);
      expect(toolsByStatus("in_development")).toEqual([STAGES.analyze.tool]);
    });
  });

  it.each(STATUSES)("returns unique tools in pipeline order for %s", (status) => {
    const tools = toolsByStatus(status);
    expect(new Set(tools).size).toBe(tools.length);

    const withStatus = PIPELINE_ORDER.filter((id) => stage(id).status === status);
    expect(new Set(tools)).toEqual(new Set(withStatus.map((id) => stage(id).tool)));

    const firstIndex = (tool: string) => withStatus.findIndex((id) => stage(id).tool === tool);
    const positions = tools.map(firstIndex);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });
});

describe("describeCreditCosts", () => {
  it("states unshipped costs as expected, from config", () => {
    withStatuses(PRE_ANALYZER, () => {
      const text = describeCreditCosts();
      expect(text).toContain(`Expected costs: ${CREDIT_COSTS.ANALYZE_DRAMA} per analysis`);
      expect(text).toContain("may change before each tool launches");
    });
  });

  it("states today's costs as facts, one sentence per tool", () => {
    withStatuses(TODAY, () => {
      const text = describeCreditCosts();
      expect(text).toBe(
        `The ${STAGES.analyze.tool} costs ${CREDIT_COSTS.ANALYZE_DRAMA} credits per analysis. ` +
          `The ${STAGES.story.tool} costs ${CREDIT_COSTS.GENERATE_STORY} credits per story and ${CREDIT_COSTS.GENERATE_EPISODE_OUTLINE} per 10-episode outline. ` +
          `The ${STAGES.scenes.tool} costs ${CREDIT_COSTS.GENERATE_EPISODE_SCRIPT} credits per episode script.`,
      );
      expect(text).not.toContain("Expected");
    });
  });

  it("stated the Milestone 6 costs: live tools as facts, the Episode Generator as expected", () => {
    withStatuses(M6, () => {
      expect(describeCreditCosts()).toBe(
        `The ${STAGES.analyze.tool} costs ${CREDIT_COSTS.ANALYZE_DRAMA} credits per analysis. ` +
          `The ${STAGES.story.tool} costs ${CREDIT_COSTS.GENERATE_STORY} credits per story and ${CREDIT_COSTS.GENERATE_EPISODE_OUTLINE} per 10-episode outline. ` +
          `Expected cost: ${CREDIT_COSTS.GENERATE_EPISODE_SCRIPT} per episode script — it may change before the ${STAGES.scenes.tool} launches.`,
      );
    });
  });

  it("stated the Milestone 5 costs: the Analyzer as a fact, the rest as expected", () => {
    withStatuses(M5, () => {
      expect(describeCreditCosts()).toBe(
        `The ${STAGES.analyze.tool} costs ${CREDIT_COSTS.ANALYZE_DRAMA} credits per analysis. ` +
          `Expected costs: ${CREDIT_COSTS.GENERATE_STORY} per story, ${CREDIT_COSTS.GENERATE_EPISODE_OUTLINE} per 10-episode outline ` +
          `and ${CREDIT_COSTS.GENERATE_EPISODE_SCRIPT} per episode script — they may change before each tool launches.`,
      );
    });
  });

  it("states a live tool's cost as a fact", () => {
    withStatuses({ analyze: "live" }, () => {
      const text = describeCreditCosts();
      expect(text).toContain(`The Drama Analyzer costs ${CREDIT_COSTS.ANALYZE_DRAMA} credits per analysis.`);
      expect(text).not.toContain(`${CREDIT_COSTS.ANALYZE_DRAMA} per analysis,`);
    });
  });
});
