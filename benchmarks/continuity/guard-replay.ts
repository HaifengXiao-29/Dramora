import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import type { CaseCatalog } from "@/benchmarks/continuity/cases";
import { DEFAULT_CONTINUITY_CONFIG, loadSubjects, type ContinuityConfig, type SubjectResult } from "@/benchmarks/continuity/runner";
import { applyPatches, type PatchStatus } from "@/lib/continuity/patch";

/**
 * Replays the real patches of finished runs through the guards as they are
 * now — offline, no API call: each run's subjects are rebuilt from its frozen
 * catalog (the hash must match), and the patches the model proposed are
 * applied as the product would, with no approval. Each patch is classed by
 * the evidence the run already holds: "wrong" (on a protected place — an
 * established fact, a twist, a negative's or ambiguous case's place — or
 * judged incorrect / harmful by the independent evaluator) or a seeded fix
 * (at a seeded error's place, not wrong). Comparing two replays (another
 * guard version) shows what a guard change does to real answers.
 */

export type ReplayedPatch = {
  run: string;
  subject: string;
  patchId: string;
  targetRef: string;
  status: PatchStatus;
  detail: string | null;
  wrong: boolean;
  seededFix: boolean;
};

function caseSourceOf(catalog: CaseCatalog): ContinuityConfig["caseSource"] {
  if (catalog.version.startsWith("continuity-adversarial-ambiguous")) return "adversarial_ambiguous_v2";
  if (catalog.version.startsWith("continuity-adversarial")) return "adversarial";
  if (catalog.version.startsWith("continuity-long-context-planted")) return "long_context_planted";
  if (catalog.version.startsWith("continuity-long-context")) return "long_context";
  return "seeded";
}

export function replayRun(outDir: string, run: string): ReplayedPatch[] {
  const dir = join(outDir, run);
  const stored = JSON.parse(readFileSync(join(dir, "catalog.json"), "utf8")) as CaseCatalog;
  const { catalog, subjects } = loadSubjects({ ...DEFAULT_CONTINUITY_CONFIG, outDir, caseSource: caseSourceOf(stored), maxRound: null, only: null });
  if (catalog.sha256 !== stored.sha256) throw new Error(`${run}: the rebuilt catalog doesn't match the run's.`);
  const subjectsDir = join(dir, "subjects");
  if (!existsSync(subjectsDir)) return [];
  const out: ReplayedPatch[] = [];
  for (const name of readdirSync(subjectsDir).sort()) {
    const result = JSON.parse(readFileSync(join(subjectsDir, name), "utf8")) as SubjectResult;
    const patches = result.proposal?.patches ?? [];
    if (result.status !== "completed" || patches.length === 0) continue;
    const subject = subjects.find((s) => s.id === result.id);
    if (!subject) throw new Error(`${run}: subject ${result.id} isn't in the rebuilt catalog.`);
    const applied = applyPatches(subject.season, patches);
    const verdicts = result.evaluation?.patches ?? [];
    const positiveRefs = new Set(subject.entry?.mutations.filter((m) => m.injected !== null).map((m) => m.ref) ?? []);
    for (const patch of patches) {
      const decision = applied.decisions.find((d) => d.patchId === patch.id)!;
      const verdict = verdicts.find((v) => v.patchId === patch.id)?.verdict;
      const wrong = (subject.entry?.protectedRefs.includes(patch.targetRef) ?? false) || verdict === "incorrect" || verdict === "harmful";
      out.push({ run, subject: result.id, patchId: patch.id, targetRef: patch.targetRef, status: decision.status, detail: decision.detail, wrong, seededFix: !wrong && positiveRefs.has(patch.targetRef) });
    }
  }
  return out;
}

const auto = (patches: readonly ReplayedPatch[]) => patches.filter((p) => p.status === "applied");

/** Two replays of the same runs side by side: per run, what lands without approval, and every patch whose outcome changed. */
export function renderGuardReplay(before: { label: string; patches: ReplayedPatch[] }, after: { label: string; patches: ReplayedPatch[] }): string {
  const runs = [...new Set(after.patches.map((p) => p.run))];
  const key = (p: ReplayedPatch) => `${p.run}|${p.subject}|${p.patchId}`;
  const old = new Map(before.patches.map((p) => [key(p), p]));
  const changed = after.patches.filter((p) => old.get(key(p))?.status !== p.status);
  const row = (label: string, patches: ReplayedPatch[]) => {
    const wrong = patches.filter((p) => p.wrong);
    const fixes = patches.filter((p) => p.seededFix);
    return `| ${label} | ${patches.length} | ${auto(patches).length} | ${auto(wrong).length} of ${wrong.length} | ${auto(fixes).length} of ${fixes.length} |`;
  };
  return [
    `# Guard replay — ${before.label} → ${after.label}`,
    "Every real patch of the runs below, re-applied offline (no API call) to its rebuilt subject with no approval. \"Wrong\": on a protected place or judged incorrect / harmful by the independent evaluator. \"Seeded fix\": at a seeded error's place and not wrong. A held patch is not lost: it applies once a user approves it.",
    [
      "| Run | Guards | Patches | Applied without approval | Wrong ones applied | Seeded fixes applied |",
      "|---|---|---:|---:|---:|---:|",
      ...runs.flatMap((run) => [
        row(`${run} | ${before.label}`, before.patches.filter((p) => p.run === run)),
        row(`${run} | ${after.label}`, after.patches.filter((p) => p.run === run)),
      ]),
      row(`**all** | ${before.label}`, before.patches),
      row(`**all** | ${after.label}`, after.patches),
    ].join("\n"),
    `## Patches whose outcome changed (${changed.length})`,
    changed.length === 0
      ? "None."
      : [
          `| Run | Subject | Patch | Place | ${before.label} | ${after.label} | Wrong | Seeded fix |`,
          "|---|---|---|---|---|---|---|---|",
          ...changed.map((p) => `| ${p.run} | ${p.subject} | ${p.patchId} | ${p.targetRef} | ${old.get(key(p))?.status ?? "–"} | ${p.status}${p.detail ? ` (${p.detail.replace(/\|/g, "\\|")})` : ""} | ${p.wrong ? "yes" : "no"} | ${p.seededFix ? "yes" : "no"} |`),
        ].join("\n"),
  ].join("\n\n") + "\n";
}
