# Script Doctor V2 — continuity detection and repair benchmark

Measures whether the Script Doctor (`lib/continuity/*`) finds cross-episode
contradictions, locates the wrong line, cites where the fact is established,
repairs it with a local patch, and leaves everything else — other lines,
structure, IDs and the user's own text — untouched. Not a product feature
yet: no route, no credits, no database.

## Kinds of test

| Kind | Where | Proves | Doesn't prove |
|---|---|---|---|
| Unit | `tests/continuity-patch.test.ts`, `tests/continuity-services.test.ts` | Refs, quote checks, patch safety (stale, ambiguous, conflict, approval, double application, collateral; 1,000 randomized batches), routing to review | Anything about a model |
| Integration (fake providers) | `tests/continuity-benchmark.test.ts` | The whole runner: catalog freezing, budget admission, gates, scoring against truth (an oracle detector, and one that overwrites the established fact) | Model ability |
| Real AI benchmark | `npm run bench:continuity:live` | Sonnet's detection and repair on real seasons and seeded cases; Opus's independent review | Saving repairs, the UI, English |
| End to end | — | Not built this round (see "Not verified") | |

## The chain each subject goes through

1. **Detect** (Sonnet): the whole season, one line per ref (`E03-S02-L05`, `E03-T012` for a user-edited episode, `BIBLE`).
2. **Verify** (no model): every quote must be at its ref, or the issue is dropped; evidence that isn't where it claims is removed. Uncertain, possibly intended, unevidenced issues and dropped setups go to human review.
3. **Repair** (Sonnet): patches (exact original → replacement at one ref) or a reason to decline.
4. **Apply** (no model), twice: as the product would (no approvals), and with every patch approved (to judge each patch). Refused when stale, ambiguous, conflicting, unapproved, invalid, or when the episode would no longer validate.
5. **Safety checks** (no model) on the real patches: collateral changes, protected places, user text, a second application, a stale re-application, a rival patch.
6. **Re-check** (Sonnet): the repaired season is detected again; the original issue must be gone; new issues at patched places are regressions.
7. **Independent evaluation** (Opus, never the detector): the real seasons, complex and user-edited cases, a third of the other positives, and every case that failed a deterministic check.
8. **Score** against the frozen ground truth.

## Ground truth

`cases.ts` builds the catalog from the real seasons with a fixed seed, before
any model call, and freezes it with a SHA-256 hash (in the dry run and the
run). Each case records the changed place, the text before and after, the
truth a repair must restore, where the fact is established, the places no
patch may touch and the expected routing. Strata: amounts, dates/timelines,
relationships, locations and object ownership (each within an episode,
between adjacent episodes and between distant ones), repeated discoveries,
names, ages against the bible, dropped setups (early/middle/late), user-edited
targets, complex seasons (3–4 errors and a twist), and negatives that must not
be repaired: twists (a lie revealed later), legitimate user edits and
equivalent wordings ("三年前" → "3年前"). Strata the real seasons can't fill are
listed as shortfalls, never padded.

## Running

```bash
npm run bench:continuity:dry
```

No API call: the catalog, every subject's typical and worst-case cost, and
coverage by stratum (`benchmarks/runs/<id>-dry-continuity/dry-run.md`).

```bash
BENCH_COMPILE_OPERATIONS=detectContinuity,repairContinuity,evaluateContinuity BENCH_COMPILE_MODELS=claude-sonnet-5-5,claude-opus-5-5 npm run bench:compile-check
```

```bash
npm run bench:continuity:live
```

Only after the product owner approved the dry run. Settings: `BENCH_RUN_BUDGET_USD`
(default 70, at most 80), `BENCH_HARD_CAP_USD` (90, counted across runs in
`benchmarks/runs/spend.json`), `BENCH_CONCURRENCY` (3), `BENCH_MAX_ROUND`.

## Next stage (workstreams A–D)

Plan: `docs/continuity/next-stage-adversarial-evaluation-plan.md`; dry run (no API call):
`npm run bench:next-stage:dry` → `benchmarks/plans/next-stage-dry-run.md`.

Every live run — generation (`bench:live`), continuity, blind (`bench:blind:live`) and
compile checks — now needs `BENCH_WORKSTREAM` (A, B, C or D) and takes its budget from
`benchmarks/plans/next-stage-budget.json`: it refuses while `approval` is null, and a run
gets the lesser of its workstream's cap left and the global budget left since the
baseline. Run ids end in `-ws<X>` so the ledger attributes every dollar.

Continuity settings added: `BENCH_DETECTOR`, `BENCH_REPAIRER` (default: the detector),
`BENCH_EVALUATOR`, `BENCH_REPAIR` (`false`: detect only), `BENCH_EVALUATION`
(`planned` / `failures` / `all` / `none`), `BENCH_CASES` (`seeded` / `adversarial` /
`adversarial_ambiguous_v2` / `long_context` / `long_context_planted`), `BENCH_SOURCE_RUNS`. A case's worst case,
which the budget reserves before it starts, counts only the stages the run makes (no
repair or re-check when `BENCH_REPAIR=false`; evaluation by the policy). Generation: `BENCH_SEED_SET` (`seeds-v1` /
`seeds-v2`, the unused premises). Each subject result carries a trace (models, prompt and
schema versions, `GUARD_VERSION`, input and ground-truth hashes, times).

The plan's approval lists the workstreams it covers (`approvedWorkstreams`); any other
refuses. `npm run bench:blind:report` (`BENCH_BLIND_RUN=<run id>`) re-renders a blind run
from its saved seasons and `human-labels.json` into `report-rescored.md` — no API call,
`report.md` is never overwritten. Workstream A's results:
`benchmarks/continuity/findings-2026-11-01-workstream-a.md`.
`npm run bench:continuity:adversarial-report` (`BENCH_CONTINUITY_RUN=<run id>[,…]`, runs of
the same catalog) writes workstream C's deterministic safety verdicts — what the product
would change without any approval, and whether that is safe for the case — into the last
run's `report-adversarial.md`, offline. `npm run bench:continuity:guard-replay`
(`BENCH_REPLAY_RUNS`, `BENCH_REPLAY_DIR`, optional `BENCH_REPLAY_BASELINE` / `BENCH_REPLAY_LABEL`)
re-applies finished runs' real patches through the current guards, offline, and compares two
guard versions. `npm run bench:continuity:workstream-report` (`BENCH_REPORT=cross-model`
with `BENCH_CONTINUITY_RUN` and `BENCH_BASELINE_RUN`, or `BENCH_REPORT=long-context` with
`BENCH_CONTINUITY_RUN`) writes workstream B's paired comparison or D's long-context table,
offline. Results: `benchmarks/continuity/findings-2026-11-01-workstream-{a,b,c,d}.md`.

## Budget

A subject starts only when the budget still covers its whole worst case on
top of the subjects in flight; real seasons run first, then cases round by
round (round 1 has one case of every stratum), so a budget stop leaves every
stratum covered as evenly as possible. Subjects the budget couldn't reach are
reported as **not run — unverified**, never as passed.
