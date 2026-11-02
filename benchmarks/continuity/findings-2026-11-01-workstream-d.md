# Script Doctor V2 — workstream D (long-context degradation), 2026-11-01 UTC

Approved by the PO on 2026-11-01 ("go for these", cap $5). The plan is in
`docs/continuity/next-stage-adversarial-evaluation-plan.md` §8.

## What ran

| Step | Run | Requests | Outcome | Spent |
|---|---|---:|---|---:|
| Generate one 20-episode season (seeds-v2 当铺收的是记忆, fantasy, Sonnet 5.5) | `20261101T231758Z-live-wsD` | 22 | 22 valid, all on the first try | $0.81 |
| Long-context detection | — | 0 | **not run** (below) | $0 |

## Result (planted pairs, PO: "Run planted pairs")

**Run:** `20261102T011243Z-live-continuity-wsD`: Sonnet 5.5 detects, no repair, no evaluation, one case at a time. The inputs are the revenge season (`20261101T234912Z-live-wsD`) and the frozen catalog `continuity-long-context-planted-v1` (`603e4264…`), 13 cases plus 3 clean controls.

**Calls:** 19 calls, all valid. One attempt failed as `UNAVAILABLE` (LC-10-E1E1) and succeeded on the retry, so 20 attempts in all. The run cost **$1.37**, against a dry-run estimate of $1.54. D has spent **$3.05** of its $5 cap: two seasons ($1.68) and this detection.

**Report:** `report-long-context.md` in the run's directory, written offline by `npm run bench:continuity:workstream-report`.

| Pair (fact → wrong restatement) | 5 episodes | 10 episodes | 20 episodes |
|---|---|---|---|
| E1→E1 (same episode) | found | found | found |
| E1→E2 | found | found | found |
| E1→E5 | found | found | found |
| E1→E10 | – | found | found |
| E1→E16 | – | – | found |
| E5→E20 | – | – | found |

**Every case, at every length:**

- **Found:** 13 of 13 (Wilson 95%: 77–100%), each at the wrong line itself.
- **Evidence:** each cited the planted fact as its evidence.
- **Routing:** each was sent to repair rather than to human review.

So recall of this planted error doesn't fall between 5 and 20 episodes (about 15,600 to 44,200 input tokens per detection).

**Clean controls (no planted error, each detected twice):**

| Episodes | Flags | Per episode | Second run matched |
|---:|---:|---:|---|
| 5 | 3 | 0.60 | 2 of 3 |
| 10 | 5 | 0.50 | 1 of 4 |
| 20 | 8 | 0.40 | 2 of 6 |

- **Flags per episode:** fall slightly as the season grows, so the volume of natural flags doesn't grow faster than the season.
- **Stability:** a second run on the same text repeats only a third to two thirds of them. Natural flags are unstable at every length, which matches workstream A's finding that most of them are judgement calls. Three controls give no interval.
- **In the cases:** flags outside the seeded place stay between 0.07 and 0.13 per episode.

### What this does and doesn't show

**What it shows:** for a flat contradiction of a stated amount, Sonnet keeps finding it, at the right line and with the right evidence. That holds with up to 15 episodes between fact and restatement, in a context of up to 20 episodes.

**What it doesn't show:**

- **A ceiling:** 100% everywhere leaves no room to see degradation. The test is easier than a natural error:
  - Both sentences share the frame "那笔钱一共是".
  - The wrong one adds "我记得清清楚楚" or "又浮上心头".
  - Both open a scene: the fact is the season's very first line (E01-S01-L01; E05-S01-L01 for E5→E20), and the restatement opens its own scene.
  - The values never occur anywhere else in the season.

  A subtler error might degrade, and these cases can't say.
- **Facts the story states itself.** Neither 20-episode season gave one.
- **Repair at length.** It wasn't run.
- **Seasons longer than 20 episodes.**
- **Between-season variation:** this is one season.

A harder next step, if wanted, would plant restatements that differ in wording from the fact, or put the fact mid-scene. That is a builder change, frozen before any call. Nothing is planned without the PO.

## History

D first spent $0.81 on a fantasy season (below), with no detection.

## Why the first detection was held

**The design:**

- D seeds the *same* error into the season cut to 5, 10 and 20 episodes: a fact stated in episode 1 (or 5), restated wrongly 0–15 episodes later.
- The builder (`benchmarks/continuity/longcontext.ts`) seeds only an amount (三百万) or a time (三年前), as the seeded catalog does, because those errors have an exact truth to score.

**What this season gives it:**

- **Episodes 1 and 5 state no amount and no "N年前" at all.** The only numeral is "一个". The premise, a pawnshop that takes memories, carries its facts in names, objects and memories, not money or dates.
- **So all 6 pairs are shortfalls,** and the dry run built 0 cases.

**Why I stopped here:** the plan says a gap like this is reported, not padded, and that no second season is generated without the PO's approval. Running only the three clean controls would answer the secondary question (natural flags as the season grows) but not the primary one (does recall of the same error fall as the context grows).

## The second season (PO: "New revenge season")

| Step | Run | Requests | Outcome | Spent |
|---|---|---:|---|---:|
| Generate a 20-episode season (seeds-v2 拍卖槌落下之前, revenge, Sonnet 5.5) | `20261101T234912Z-live-wsD` | 22 | 22 valid, all on the first try | $0.87 |

**The same shortfall:** episode 1 states no number at all. Later episodes only repeat "八年", a duration, never "八年前". The dry run again built 0 of the 13 cases.

**This is the seeds-v2 premises, not the length:**

| Season | Amounts / times ("…万", "…年前") per episode |
|---|---|
| seeds-v1 revenge, Sonnet (10 episodes, the seeded catalog's host) | 3 in episode 1 |
| A's seeds-v2 revenge, Sonnet (10 episodes) | 0 in episode 1, at most 1 in any episode |
| A's seeds-v2 revenge, Opus (10 episodes) | 0 in episodes 1–8 |

The seeds-v1 premises are built around money (三百万); the seeds-v2 ones aren't. Scripts written from them state almost no exact values. A long-context design that waits for the script to state a value in episode 1 can't run on them.

D has spent $1.68 of its $5 cap. Nothing has been detected yet.

## Proposal: planted pairs (built and tested, no call made)

**How it works** (`continuity-long-context-planted-v1`, `benchmarks/continuity/longcontext.ts`):

- Code writes both statements: "那笔钱一共是<value>。" in episode *from*, and its wrong restatement in episode *to*.
- Both values are ones the season never uses. The same two sentences sit in every cut.
- So recall is still compared within a pair as the context grows, with the same exact scoring.

**On this season** it builds all 13 cuts and the 3 clean controls, with no shortfall. The catalog is frozen at `603e4264…`, and the estimate is $1.54 typical, inside D's remaining $3.32.

**What it changes:** the established fact is now planted too, so it may read as more prominent than a fact the story states itself. This could make detection easier at every length, but not differently by length, which is the question D answers.

## Options (the PO's decision)

The options below were written before the second season, and options 1 and 2 are now superseded:

- **Option 1 (a second season) was taken.** It has the same shortfall.
- **Planted pairs, above, replace option 2.**

**Recommendation (taken): run the planted pairs on the revenge season.** Results above.

### As first written


1. **Generate a second 20-episode season from a premise that states amounts and times early,** for example seeds-v2's revenge premise (拍卖槌落下之前). That costs about $0.8, then about $1.8 for the detection, so D totals about $3.4 of its $5 cap. The A season of the same premise had 10 episodes; this one would be a new 20-episode season.
2. **Seed other kinds of facts** (an object's owner, a name) in this season. That is a builder change, frozen before any call, and needs no new season, but owners and names are scored less exactly than values.
3. **Run only the three clean controls** on this season (under $1): natural flags per episode at 5, 10 and 20 episodes, with no recall answer.
4. **Stop D.** The season stays on disk for later.

**Recommendation: option 1.** It answers the question D exists for, with the same scoring as the rest of the benchmark, well inside the cap.
