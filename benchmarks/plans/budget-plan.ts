import { existsSync, readFileSync } from "node:fs";

import { readSpend } from "@/benchmarks/runner";

/**
 * The next-stage evaluation's spending plan (benchmarks/plans/next-stage-budget.json;
 * docs/continuity/next-stage-adversarial-evaluation-plan.md). Fail closed: a
 * live run of a workstream refuses to start unless the plan exists, carries
 * the PO's approval and a global budget, and the workstream's cap still has
 * room. Spend is read from the benchmark ledger (benchmarks/runs/spend.json)
 * — every live run writes there after each request — and attributed to a
 * workstream by its run id (`…-wsA`); the global cap counts every run since
 * the plan's baseline, whatever its workstream.
 */

export const WORKSTREAMS = ["A", "B", "C", "D"] as const;
export type Workstream = (typeof WORKSTREAMS)[number];

export type BudgetPlan = {
  /** The PO's approval (who, when, which message); null until approved — no live run before. */
  approval: { by: string; at: string; note: string } | null;
  /** The workstreams the approval covers; every other one refuses (each needs its own approval). */
  approvedWorkstreams: Workstream[];
  /** The ledger total when the plan was made: spend before it never counts against it. */
  baselineLedgerUsd: number;
  /** Everything the next stage may spend, all workstreams together. */
  globalBudgetUsd: number;
  /** Per-workstream caps (their sum may exceed the global budget; the global cap still binds). */
  workstreamCapsUsd: Record<Workstream, number>;
};

export class BudgetPlanError extends Error {}

/** A run id carries its workstream so the ledger can attribute spend: `<time>-<kind>-wsA`. */
export const workstreamTag = (workstream: Workstream) => `-ws${workstream}`;

export function readBudgetPlan(path: string): BudgetPlan {
  if (!existsSync(path)) throw new BudgetPlanError(`No budget plan at ${path}: no live run.`);
  const plan = JSON.parse(readFileSync(path, "utf8")) as BudgetPlan;
  const caps = plan.workstreamCapsUsd ?? {};
  if (!Number.isFinite(plan.baselineLedgerUsd) || plan.baselineLedgerUsd < 0) throw new BudgetPlanError("The plan's baseline is invalid.");
  if (!Number.isFinite(plan.globalBudgetUsd) || plan.globalBudgetUsd < 0) throw new BudgetPlanError("The plan's global budget is invalid.");
  for (const ws of WORKSTREAMS) if (!Number.isFinite(caps[ws]) || caps[ws] < 0) throw new BudgetPlanError(`Workstream ${ws} has no valid cap.`);
  if (!Array.isArray(plan.approvedWorkstreams) || plan.approvedWorkstreams.some((ws) => !WORKSTREAMS.includes(ws))) throw new BudgetPlanError("The plan's approved workstreams are invalid.");
  return plan;
}

export type WorkstreamBudget = {
  /** What this run may spend: the workstream's room and the global room, whichever is less. */
  runBudgetUsd: number;
  /** The ledger total this run must never take the ledger past (baseline + global budget). */
  hardCapUsd: number;
  spentGlobalUsd: number;
  spentWorkstreamUsd: number;
};

/** The budget a live run of `workstream` gets, or a refusal (fail closed). */
export function workstreamBudget(plan: BudgetPlan, workstream: Workstream, outDir: string): WorkstreamBudget {
  if (!plan.approval) throw new BudgetPlanError("The budget plan isn't approved: no live run.");
  if (plan.globalBudgetUsd <= 0) throw new BudgetPlanError("The budget plan's global budget is zero: no live run.");
  if (!plan.approvedWorkstreams.includes(workstream)) throw new BudgetPlanError(`Workstream ${workstream} isn't approved yet: no live run.`);
  const runs = readSpend(outDir).runs;
  const total = Object.values(runs).reduce((sum, run) => sum + run.spentUsd, 0);
  const spentGlobalUsd = Math.max(0, total - plan.baselineLedgerUsd);
  const spentWorkstreamUsd = Object.entries(runs)
    .filter(([id]) => id.endsWith(workstreamTag(workstream)))
    .reduce((sum, [, run]) => sum + run.spentUsd, 0);
  const room = Math.min(plan.workstreamCapsUsd[workstream] - spentWorkstreamUsd, plan.globalBudgetUsd - spentGlobalUsd);
  if (room <= 0) throw new BudgetPlanError(`Workstream ${workstream} has no budget left ($${spentWorkstreamUsd.toFixed(2)} spent of its cap; $${spentGlobalUsd.toFixed(2)} of the global budget).`);
  return { runBudgetUsd: room, hardCapUsd: plan.baselineLedgerUsd + plan.globalBudgetUsd, spentGlobalUsd, spentWorkstreamUsd };
}
