# Script Doctor V2 — workstream B findings (cross-model, 2026-11-01 UTC)

Approved by the PO on 2026-11-01 ("go for these", cap $8). The plan is in
`docs/continuity/next-stage-adversarial-evaluation-plan.md` §6.

## What ran and what it cost

**Run:** `20261101T233045Z-live-continuity-wsB`. Opus 5.5 detects and Sonnet 5.5 evaluates every case; no repair.

**Inputs:** the 30 round-1 cases K-001…K-030 of the frozen seeded catalog (`fc9e1f7a…`), byte-identical to run 1 (`20261030T023640Z-live-continuity`, where Sonnet detected and Opus evaluated). That makes the comparison paired.

**Calls:**

- 60 calls, **$5.45** of the $8 cap. The dry run said $6.97: Opus wrote shorter answers than assumed.
- One evaluation (K-026) failed as unavailable twice in 0.3 s, a provider outage, at no cost. K-026 keeps its detection and has no evaluator answer. It wasn't re-run, because a re-run would replace the paired detection with a new sample.

**The budget-estimate fix behind this run:**

- **The bug:** the continuity runner's per-case estimate always counted repair and re-check, even for runs that do neither. The worst case it reserves before starting a case was therefore inflated: $1.80 per case for B instead of $0.88, which would have stopped B before all 30 cases.
- **The fix:** the estimate now counts exactly the stages a run makes (`estimateSubject`, `benchmarks/continuity/runner.ts`; tested). Everything that runs is still reserved.

**Report:** `report-cross-model.md` in the run's directory, made by `npm run bench:continuity:workstream-report` (offline). Run 1 is read in its re-scored form (`results-rescored.json`), the same verifier B used.

## Results (paired on 30 cases: 28 seeded errors, 3 negatives)

| | Run 1: Sonnet detects, Opus evaluates | B: Opus detects, Sonnet evaluates |
|---|---|---|
| Seeded errors found (Wilson 95%) | 93% (26/28) 77–98% | 96% (27/28) 82–99% |
| …found at the wrong line itself | 100% (26/26) | 100% (27/27) |
| Verified flags in all | 146 | 141 |
| Flags outside the seeded places (natural ones included) | 115 (3.8 per case) | 110 (3.7 per case) |
| Flags sent to human review | 116 of 146 | 84 of 141 |
| Negatives flagged for automatic repair (false positive) | 0 of 3 | 1 of 3 (K-028) |
| Evaluator agrees a seeded flag is real | 20 of 21 | 26 of 26 |
| Evaluator calls a flag outside the seeded errors false | 45% (51/113) | 27% (30/110) |

**Detection: no difference shows.**

- **Pairs:** both found 26 of the 28 errors, only Opus found 1 (K-011, an adjacent-episode location) and neither found 1 (K-010, a location). Locations stay the weakest category for both models.
- **Sign test:** one discordant pair gives p = 1.00. Thirty pairs can show only a large difference, and there isn't one.

**Volume: the same.**

- **Flag counts:** Opus raises as many flags as Sonnet, both in all and outside the seeded places (about 3.7 per case).
- **A correction to a first reading of this report:** it showed Sonnet with 59 "unexplained" flags against Opus's 110. That compared unlike things. Run 1 subtracts flags that match its own clean-season detection; B ran no clean seasons, so nothing was subtracted. The table above counts every flag outside the seeded places for both.

**Routing: Opus is more confident.**

- **Review vs repair:** Opus sends fewer flags to human review (84 of 141, against Sonnet's 116 of 146). It therefore marks almost twice as many flags as ready for repair, 57 against 30.
- **K-028:** a legitimate user edit. Opus flagged a line of the user's own text for repair, where Sonnet sent its flags to review. A patch into a user-edited episode always needs approval, so no automatic change could follow, but it is a false positive the review queue would show.

**Evaluators: Sonnet is the more lenient.**

- **On seeded flags:** both agree they are real (Sonnet 26 of 26, Opus 20 of 21).
- **On everything else:** Sonnet calls 27% of Opus's other flags false, Opus 45% of Sonnet's.
- **The caveat:** each evaluator judges the other model's detection, so these are two pairings, not one evaluator against the other on the same flags. Still, with the detectors this close, the gap mostly reflects the evaluators.
- **This agrees with workstream A,** where Opus called more flags unsupported (10 against 7).

## What this does and doesn't show

**What it shows:**

- On the round-1 seeded cases, Opus as detector finds the seeded errors as well as Sonnet. It raises about as many flags, but routes more of them to repair.
- Sonnet as evaluator agrees with the truth on seeded errors but rejects fewer doubtful flags. As the independent evaluator, Opus is the stricter choice; as detector, Opus brings no measurable gain on these cases.

**What it doesn't show:**

- Natural-error precision. Workstream A covers it, on unseen seasons.
- Repair by Opus.
- Small differences in detection, or any category alone (1–6 errors each).
- English.

**Cost per case** (detection plus evaluation): Opus detecting and Sonnet evaluating cost $0.18. The comparable run 1 pair, Sonnet detecting and Opus evaluating, cost about $0.20.
