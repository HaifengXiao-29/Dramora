# AI drama benchmark

A developer tool that measures the quality, reliability, speed and cost of the
AI writing chain — story bible → episode outline → episode scripts →
character profiles — on fixed seed stories, and compares models and runs. It
runs the product's own prompts, provider schemas and validators
(`lib/ai/prompts/*`, `PROVIDER_SCHEMAS`, `generateValidated`), so what it
measures is what users get. It never touches the database, credits, billing,
media or analytics, and writes only to `benchmarks/runs/` (gitignored).

## What a run does

For every generating model × genre (five Chinese seeds in `seeds.ts`:
romance, revenge, suspense, comedy, fantasy) it builds one **dataset**:

1. **Story bible** (`generateStoryBible`)
2. **Episode outline** (`generateEpisodeOutline`, `BENCH_EPISODES` episodes)
3. **Episode scripts** 1…`BENCH_SCRIPTS`, in order — each written from the
   previous script's actual ending and the story's established names, exactly
   as the Episode Generator sends them
4. **Character profiles** (`draftCastLooks`, with the product's minors backstop)
5. **Judge** — an independent model (`BENCH_JUDGE_MODEL`, default
   `claude-opus-5-5`) scores coherence, character consistency, dialogue,
   tension and hooks (1–5), says for every pair of episodes whether the next
   one picks up the cliffhanger, and quotes concrete problems
   (`lib/ai/prompts/benchmark.ts`)

From each script it also **derives**, deterministically and without any
provider: a shot list (storyboard), the TTS line list with a voice slot per
speaker, and SRT subtitles. No image, video or TTS provider is ever called.

**Deterministic checks** (free, no model): near-miss names (许建国 vs
许建山), speakers the story never named, English words in Chinese lines,
half-width punctuation between Chinese characters, estimated running time vs
the target length, and how much of each cliffhanger the next opening repeats.

**Robustness suite** (fake provider, no cost, in every run): unparseable
output, missing fields, a wrong episode count, timeouts, outages, rate
limiting, refusals, a provider crash, budget exhaustion, prompt injection in
the premise, a misnamed character, a speaker missing from a scene's cast, a
judgement with conflicting transitions and a look that reads as a minor —
each with the behaviour the product promises.

## Running it

```bash
npm run bench:dry
```

Sends nothing. Prints and writes the cost estimate (typical and worst case
per model and stage) and runs the robustness suite.

```bash
npm run bench:demo
```

The whole chain over the fixture provider (`demo.ts`): every file and the
full report, no key, no cost. Its scores mean nothing; it shows the format.

```bash
npm run bench:compile-check
```

One `max_tokens: 1` request per supported model with the judge's provider
schema (a refusal is free; an accepted check costs a few hundred input
tokens). Results go to `benchmarks/compile-checks.json` — commit it. Until the
judge model has an accepted check of the pinned schema, live runs skip the
judge and say why.

```bash
BENCH_SCRIPTS=10 npm run bench:live
```

Real Claude calls. Needs `ANTHROPIC_API_KEY` (from `.env.local`, read only by
`lib/ai/config.ts`) and the product owner's approval of the dry run's
estimate. A dry run with the same settings first is the rule.

## Settings

All optional, shell only (never a deployment):

| Variable | Default | Meaning |
|---|---|---|
| `BENCH_LIVE` | unset | `true` (exactly) for real calls; anything else is a dry run |
| `BENCH_DEMO` | unset | `true` for the fixture provider |
| `BENCH_MODELS` | `claude-sonnet-5-5` | generating models, comma-separated (compared in the report) |
| `BENCH_JUDGE_MODEL` | `claude-opus-5-5` | the judge |
| `BENCH_GENRES` | all five | `romance,revenge,suspense,comedy,fantasy` |
| `BENCH_EPISODES` | `10` | episodes in each outline (3–20) |
| `BENCH_SCRIPTS` | `3` | scripts written per dataset, from episode 1 (≤ episodes) |
| `BENCH_EPISODE_SECONDS` | `90` | target episode length |
| `BENCH_STAGES` | all | `bible,outline,scripts,looks,judge` (scripts need the outline, the outline the bible) |
| `BENCH_CONCURRENCY` | `3` | requests in flight at once, across all datasets (1–8) |
| `BENCH_MAX_OUTPUT_<STAGE>` | operation's cap | a lower output-token cap for a stage, e.g. `BENCH_MAX_OUTPUT_SCRIPTS=8000` |
| `BENCH_RUN_BUDGET_USD` | `90` | this run's budget |
| `BENCH_HARD_CAP_USD` | `90` | cap across every recorded live run |
| `BENCH_BASELINE` | unset | a previous run id to compare against |
| `BENCH_OUT_DIR` | `benchmarks/runs` | where runs are written |

## Spending control

- Prices per model are in `config.ts` (Sonnet $2 / $10 per million input /
  output tokens, Opus twice, Fable five times). A model without a price is refused.
- Before a request is sent, its **worst case** — the estimated prompt plus the
  full output cap, for every attempt the operation allows — is reserved
  against both the run budget and what the hard cap leaves after earlier runs.
  If it doesn't fit, the run **stops scheduling** (requests in flight finish;
  nothing new starts) and the report says so.
- When the answer (or a billed failure) comes back the reservation is settled
  with the tokens the provider reported. A crash with no reported usage counts
  its worst case.
- Every live request's cost is added to `benchmarks/runs/spend.json` as soon
  as it finishes, so a crashed run still counts toward the hard cap. Delete a
  run's entry there only if the money really wasn't spent.
- The retries, per-attempt timeouts and deadline are the product's own
  (`AI_OPERATIONS`); the adapter makes no retries of its own.

## Output

```
benchmarks/runs/<runId>/            e.g. 20261029T101500Z-live
  report.md, report.json            the report (report.json is the baseline format)
  calls.jsonl                       one line per request: stage, outcome, attempts, latency, tokens, cost
  datasets/<model>/<genre>/
    brief.json bible.json outline.json character-profiles.json judgement.json checks.json calls.json
    episode-NN.json                 the validated script
    episode-NN.screenplay.txt       as the product renders it
    episode-NN.shots.json           shot list (storyboard) with timings
    episode-NN.tts.json             TTS lines with voice slots and style hints
    episode-NN.srt                  subtitles
benchmarks/runs/spend.json          spend of every live run (the hard cap's ledger)
```

Everything is versioned: the report records the seeds version and each
operation's prompt and schema versions. A later dry run calibrates its
estimate from the latest live run's measured token sizes.

## The report

- **Estimate**: requests, typical and worst-case cost per model and stage.
- **Model comparison**: judge scores per dimension, cliffhanger pick-up
  (yes / partial / no), failure rate, cost.
- **Stages**: requests, valid (first try), failures by code, latency p50 / p95,
  tokens, cost.
- **Deterministic checks** per model, **datasets** (where each one stopped and
  why), **robustness** results.
- **Regression vs baseline** (`BENCH_BASELINE`): judge overall (−0.3),
  pick-up rate (−15 points), failure rate (+5 points), first-try script rate
  (−10 points), script p95 latency (+25 %), cost per dataset (+25 %), and the
  per-script check counts. Runs with different seeds or episode/script counts
  are marked not comparable.

A sample of the format, made with `npm run bench:demo`, is in
`benchmarks/sample-report.md`.
