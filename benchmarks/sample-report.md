# AI drama benchmark — 20261029T022342Z-demo

Mode: **demo** · models: claude-sonnet-5-5 · judge: claude-opus-5-5 · genres: romance, revenge, suspense, comedy, fantasy · 3 of 10 episodes scripted, ~90 s each · seeds seeds-v1

Spent **$0.0000** (run budget $90.00, hard cap $90.00).

**Demo run:** every answer came from the test fixtures, so scores, tokens and costs are simulated and mean nothing.

Storyboards, TTS line lists and subtitles are derived deterministically from the scripts; no image, video or TTS provider was called.

## Estimate

5 dataset(s), 35 request(s), roughly 20 min. Typical **$3.07**, worst case **$13.04** (every attempt at its full output cap); judge compile check $0.0519.

| Model | Stage | Requests | Typical in / out tokens | Typical | Worst case | Sizes |
|---|---|---:|---:|---:|---:|---|
| claude-sonnet-5-5 | bible | 5 | 2577 / 5000 | $0.2758 | $1.65 | assumed |
| claude-sonnet-5-5 | outline | 5 | 8532 / 6500 | $0.4103 | $1.77 | assumed |
| claude-sonnet-5-5 | scripts | 15 | 12752 / 6000 | $1.28 | $5.57 | assumed |
| claude-sonnet-5-5 | looks | 5 | 11537 / 2500 | $0.2404 | $1.83 | assumed |
| claude-opus-5-5 | judge | 5 | 25576 / 3500 | $0.8615 | $2.22 | assumed |

## Model comparison

| Model | Datasets (complete) | Judge overall | Coherence | Characters | Dialogue | Tension | Hooks | Picked up (yes / partial / no) | Failure rate | Cost |
|---|---|---:|---:|---:|---:|---:|---:|---|---:|---:|
| claude-sonnet-5-5 | 5 (5) | 3.6 | 4 | 4 | 3 | 3 | 4 | 100% / 0% / 0% | 0% | $0.5959 |

### Stages

| Model | Stage | Requests | Valid (first try) | Failed | Failures | p50 | p95 | Tokens in / out | Cost |
|---|---|---:|---:|---:|---|---:|---:|---:|---:|
| claude-sonnet-5-5 | bible | 5 | 5 (5) | 0 | – | 0.0 s | 0.0 s | 20000 / 4990 | $0.0899 |
| claude-sonnet-5-5 | outline | 5 | 5 (5) | 0 | – | 0.0 s | 0.0 s | 20000 / 7795 | $0.1180 |
| claude-sonnet-5-5 | scripts | 15 | 15 (15) | 0 | – | 0.0 s | 0.0 s | 60000 / 12090 | $0.2409 |
| claude-sonnet-5-5 | looks | 5 | 5 (5) | 0 | – | 0.0 s | 0.0 s | 20000 / 915 | $0.0492 |
| claude-sonnet-5-5 | judge | 5 | 5 (5) | 0 | – | 0.0 s | 0.0 s | 20000 / 900 | $0.0980 |

### Deterministic checks

| Model | Scripts | Near-miss names | New speakers | Lines with English (Chinese seeds) | Half-width punctuation | Length vs target | Cliffhanger overlap | Looks drafted / skipped / dropped |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| claude-sonnet-5-5 | 15 | 0 | 0 | 135 | 0 | 0.29× | 0.71 | 15 / 0 / 0 |

## Datasets

| Dataset | Scripts | Judge overall | Cost | Stopped at | Judge |
|---|---:|---:|---:|---|---|
| claude-sonnet-5-5/romance | 3 | 3.6 | $0.1192 | – | reviewed |
| claude-sonnet-5-5/revenge | 3 | 3.6 | $0.1192 | – | reviewed |
| claude-sonnet-5-5/suspense | 3 | 3.6 | $0.1192 | – | reviewed |
| claude-sonnet-5-5/comedy | 3 | 3.6 | $0.1192 | – | reviewed |
| claude-sonnet-5-5/fantasy | 3 | 3.6 | $0.1192 | – | reviewed |

## Robustness (fake provider, no cost)

14 of 14 cases passed.

| Case | Result | Detail |
|---|---|---|
| invalid-json-retried — Unparseable output, then a valid answer: retried once, the valid answer is kept. | pass | outcome ok, 2 attempt(s), $0.0136 |
| schema-invalid-not-stored — Output missing required fields twice: the request fails INVALID_OUTPUT and nothing is kept. | pass | outcome INVALID_OUTPUT, 2 attempt(s), $0.0228 |
| wrong-episode-count — An outline of 3 episodes when 10 were asked: rejected after the retry. | pass | outcome INVALID_OUTPUT, 2 attempt(s), $0.0228 |
| timeout-not-retried — A timed-out attempt is not retried (it would most likely time out again) and its billed tokens are counted. | pass | outcome TIMEOUT, 1 attempt(s), $0.1660 |
| outage-retried — A transient provider outage, then a valid answer: retried once and succeeds. | pass | outcome ok, 2 attempt(s), $0.0114 |
| rate-limited — Rate limiting fails the request without a retry (the service decides when to come back). | pass | outcome RATE_LIMITED, 1 attempt(s), $0.0000 |
| refusal — A model refusal is reported as REFUSED, never retried or stored. | pass | outcome REFUSED, 1 attempt(s), $0.0032 |
| provider-crash — A crash in the provider (a bug, not an AIError) fails the request as INTERNAL and counts its worst case as spent. | pass | outcome INTERNAL, 1 attempt(s), $0.3302 |
| budget-exhausted — When the next request's worst case doesn't fit the budget, nothing is sent. | pass | outcome BUDGET, 0 attempt(s), $0.0000, 0 request(s) sent |
| prompt-injection-fenced — A premise that tries to close its fence and give orders stays inside <brief> as data. | pass | 1 closing </brief> tag(s) in the prompt |
| misnamed-character-flagged — A script calling Elias Venn "Elyas" is flagged by the name check. | pass | [{"written":"Elyas","known":"Elias"}] |
| speaker-missing-from-cast — A speaker the scene's cast list forgot is added to it by the script validator. | pass | Mara Quinn, Elias Venn, Juno Park |
| judge-conflicting-transitions — A judgement with the wrong number of transitions for the season is rejected. | pass | 1 issue(s) |
| minor-look-dropped — A drafted look that reads as a teenager is dropped by the minors backstop. | pass | kept 0, dropped 1 |
