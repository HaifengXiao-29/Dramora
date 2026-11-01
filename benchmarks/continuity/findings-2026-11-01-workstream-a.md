# Script Doctor V2 — workstream A findings (blind natural-script benchmark, 2026-11-01 UTC)

Approved by the PO on 2026-10-31 ("Approve A only"). The budget plan was recorded in
`benchmarks/plans/next-stage-budget.json`, with `approvedWorkstreams: ["A"]`; B, C and D still refuse.
The plan is in `docs/continuity/next-stage-adversarial-evaluation-plan.md` §5.

## What ran and what it cost

| Step | Run | Requests | Outcome | Spent |
|---|---|---:|---|---:|
| Compile check of `adjudicateContinuity`, `max_tokens: 1` | `20261101T034452Z-live-compile-check-wsA` | 2 | accepted on Sonnet 5.5 and Opus 5.5 | $0.0048 |
| Generate 4 unseen seasons | `20261101T034527Z-live-wsA` | 48 | 48 valid, all on the first try | $2.8813 |
| Blind detection and adjudication | `20261101T035303Z-live-blind-wsA` | 20 | 20 ok, no retries | $1.7812 |
| **Workstream A** | | 70 | | **$4.67** |

- **Budget:** the dry run expected $5.59; the cap is $12. Spend since the plan's baseline is $4.67 of the $30 global budget.
- **Ledger:** $62.44. It is token usage × list prices, not Anthropic billing.
- **Seasons:** two `seeds-v2` premises (拍卖槌落下之前, a revenge story, and 末班地铁, a suspense story), each written by Sonnet and by Opus, 10 episodes each, 40 episodes in total. None of them was seen by an earlier run or used for tuning.
- **Outputs:** report as run, `report.md` (its tables render broken); re-rendered offline with the pre-registered splits, `report-rescored.md`; flags for a person to label, `review-sheet.md`.

## Results

No ground truth exists for natural errors. "Genuine" means both adjudicators (Sonnet and
Opus, each after its own blind detection, flags anonymized and shuffled) classified the flag
`genuine_error`. That is model consensus, not truth.

| | Sonnet run 1 | Sonnet run 2 | Opus |
|---|---|---|---|
| Flags raised (verified) | 18 (18) | 20 (19) | 20 (20) |
| Genuine by consensus (precision proxy, Wilson 95%) | 44% (8/18) 25–66% | 47% (9/19) 27–68% | 55% (11/20) 34–74% |
| Precision, season bootstrap (4 seasons) | 22–67% | 38–56% | 35–75% |
| Relative recall (of 18 consensus-genuine flags) | 44% (8/18) | 50% (9/18) | 61% (11/18) |

**Quote verification:** 58 raw flags, and none had a quote missing from its ref. Before the `foldWidth` fix, 63 of 673 flags were dropped for this.

**Detectors:**

- **Model overlap is small.** Of the 18 consensus-genuine flags, 4 were found by both models, 7 only by Sonnet (over two runs) and 7 only by Opus. Each model alone reaches 61% of the pooled genuine flags; a single Sonnet run reaches 44–50%.
- **Sonnet is unstable across runs.** Its two runs on the same seasons share 54% (13/24) of their flags, and 55% (6/11) of the genuine ones. This matches the earlier finding (20 of 44).
- **Opus vs Sonnet is not settled.** Opus's precision proxy is higher, 55% against 44–47%, but the intervals overlap widely. Four seasons can't separate them.
- **No measurable writer effect.** Opus-written seasons had 17 flags, 47% genuine; Sonnet-written seasons had 18 flags, 56% genuine (2 seasons each).

**Adjudicators:**

- **They agree on genuine vs not 71% of the time (25/35).** Each called 23 of 35 genuine. Opus called 10 an unsupported claim and Sonnet 7; few were called a lie, a twist or foreshadowing.
- **Self-preference is slight, about one flag each.**
  - On flags only Opus found: Opus judged 9/11 genuine, Sonnet 8/11.
  - On flags only Sonnet found: Sonnet judged 10/15 genuine, Opus 9/15.
- **Two detectors agreeing did not mean the flag was genuine.** Of the 9 flags both detector models raised, each adjudicator judged only 5 genuine (n = 9). This is weak evidence against proposed guard (d) of the 2026-10-30 findings: "show an issue only when a second detection agrees" would not have filtered the false ones here, and it would have hidden 14 of the 18 genuine flags.

**Categories:**

| Category | Flags | Genuine by consensus |
|---|---:|---:|
| Object (where, who has it) | 15 | 8 |
| Date / timeline | 8 | 5 |
| Location | 3 | 2 |
| Unresolved thread | 3 | 0 |
| Name | 2 | 1 |
| Other / background / repeated discovery | 4 | 2 |

**Review load:** 8.8 flags per 10-episode season need a person. By consensus about half of them are genuine, so the review queue on unseen scripts stays noisy.

**Cost per season:** detection by both models plus adjudication cost $0.45 per season, $45 per 1,000 episodes.

## What this does and doesn't show

- **What it shows.** On scripts nobody tuned on, roughly half of what the Script Doctor flags is a contradiction both models agree on, with wide intervals. Neither model finds most of what the other finds, and one Sonnet pass finds about half of what the pooled passes find. Detection recall on natural errors is therefore limited by run-to-run variance, not only by the model. The seeded benchmark's 96% recall comes from template errors and doesn't carry over.
- **What it doesn't show:**
  - absolute recall, since errors no detector raised are invisible;
  - true precision, until a person labels the flags;
  - English scripts, longer seasons, or any repair (A detects and adjudicates only);
  - anything at the level of single categories (small counts).
- **Shared blind spots.** Consensus can share a blind spot of both models. The adjudicators' 71% agreement bounds how much a single model's judgment can be trusted.

## Next (each needs the PO)

1. **Optional, free: label the 35 flags.** Fill `review-sheet.md`, save the labels as `human-labels.json` in the run's directory, then run:

   ```bash
   BENCH_BLIND_RUN=20261101T035303Z-live-blind-wsA npm run bench:blind:report
   ```

   No API call is made. It reports each detector's precision and each adjudicator's accuracy against your labels. It is the only real ground truth for natural errors.
2. **B, C and D each need their own approval.** The budget left is $25.33 globally and $7.33 of A's cap. Planned costs: C $5.55 against a $7 cap, B $6.80 against $8, D $2.82 against $5.
