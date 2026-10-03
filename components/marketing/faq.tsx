import { ChevronDown } from "lucide-react";

import { Container } from "@/components/layout/container";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import { brand } from "@/lib/config/brand";
import { CREDIT_COSTS, EPISODES_PER_OUTLINE_CHARGE, FREE_SIGNUP_CREDITS, formatCredits } from "@/lib/config/credits";
import { DEFAULT_PLAN_ID, getPlan } from "@/lib/config/plans";
import {
  PIPELINE_ORDER,
  STAGES,
  describeCreditCosts,
  isAnyCreditToolLive,
  isLive,
  joinWithAnd,
  toolsByStatus,
  type Stage,
} from "@/lib/config/release";
import type { QuestionAndAnswer } from "@/lib/content/tools";

/** "the A", "the A and the B", "the A, the B and the C". */
function listTools(tools: string[]): string {
  return joinWithAnd(tools.map((tool) => `the ${tool}`));
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function isOrAre(tools: string[]): string {
  return tools.length > 1 ? "are" : "is";
}

/**
 * Where the tools stand, from lib/config/release.ts, e.g. "The Drama Analyzer,
 * the Story Generator and the Episode Generator are live too."
 * Projects (the Idea stage) is left out — callers mention it themselves; a
 * tool with stages at several statuses is named once, at its most advanced
 * one. Pass `afterProjects: false` when the sentence doesn't follow a mention
 * of projects (drops the "too").
 */
function toolStatusSentences({ afterProjects = true }: { afterProjects?: boolean } = {}): string {
  const live = toolsByStatus("live").filter((tool) => tool !== STAGES.idea.tool);
  const building = toolsByStatus("in_development").filter((tool) => !live.includes(tool));
  const planned = toolsByStatus("planned").filter((tool) => !live.includes(tool) && !building.includes(tool));

  const sentences: string[] = [];
  if (live.length > 0) sentences.push(`${capitalize(listTools(live))} ${isOrAre(live)} live${afterProjects ? " too" : ""}.`);
  if (building.length > 0) {
    const pronoun = building.length > 1 ? "them" : "it";
    const after = planned.length > 0 ? `, and ${listTools(planned)} ${isOrAre(planned)} planned after ${pronoun}` : "";
    sentences.push(`${capitalize(listTools(building))} ${isOrAre(building)} in development${after}.`);
  } else if (planned.length > 0) {
    sentences.push(`${capitalize(listTools(planned))} ${isOrAre(planned)} planned.`);
  }
  return sentences.join(" ");
}

/**
 * The Story Generator's costs beyond its headline ones (once it's live): longer
 * outlines and single-part regenerations, from CREDIT_COSTS.
 */
function storyCostDetails(): string {
  if (!isLive("story")) return "";
  const { GENERATE_EPISODE_OUTLINE, REGENERATE_STORY_CHARACTER, REGENERATE_OUTLINE_EPISODE } = CREDIT_COSTS;
  const regenerate =
    REGENERATE_STORY_CHARACTER === REGENERATE_OUTLINE_EPISODE
      ? `regenerating one character or one episode costs ${formatCredits(REGENERATE_STORY_CHARACTER)}`
      : `regenerating one character costs ${formatCredits(REGENERATE_STORY_CHARACTER)} and one episode ${formatCredits(REGENERATE_OUTLINE_EPISODE)}`;
  return ` In the ${STAGES.story.tool}, an outline costs ${formatCredits(GENERATE_EPISODE_OUTLINE)} per started block of ${EPISODES_PER_OUTLINE_CHARGE} episodes, and ${regenerate}.`;
}

/**
 * The Episode Generator's costs beyond its headline one (once it's live):
 * single-scene regenerations, from CREDIT_COSTS; edits are free.
 */
function episodeCostDetails(): string {
  if (!isLive("scenes")) return "";
  return ` In the ${STAGES.scenes.tool}, rewriting a whole episode costs the same as writing it, regenerating one scene costs ${formatCredits(CREDIT_COSTS.REGENERATE_EPISODE_SCENE)}, and editing the script yourself is free.`;
}

/** The first tool in the pipeline that will spend credits, e.g. "Drama Analyzer". */
function firstCreditTool(): string | null {
  const stage = PIPELINE_ORDER.map((id) => STAGES[id] as Stage).find((s) => (s.creditCost ?? 0) > 0);
  return stage?.tool ?? null;
}

function buildFaqs(billingLive: boolean): QuestionAndAnswer[] {
  const freeCredits = formatCredits(FREE_SIGNUP_CREDITS);
  const creditTool = firstCreditTool();
  const noToolSpendsYet =
    !isAnyCreditToolLive() && creditTool ? ` No tool spends credits yet — the ${creditTool} will be the first.` : "";
  // Widened to Stage so the answer flips to "It's built" when the analyzer ships.
  const analyzer: Stage = STAGES.analyze;
  const analyzerBuilt = analyzer.status === "live" ? "It's built" : "It's being built";

  return [
    {
      question: `What can I do with ${brand.productName} today?`,
      answer: [
        "Create a project for each short-drama series — with a description, a genre and a status — and see every credit added or used in your credit history.",
        toolStatusSentences(),
      ]
        .filter(Boolean)
        .join(" "),
    },
    {
      question: "Is it free to start?",
      answer:
        `Yes. Every account starts on the ${getPlan(DEFAULT_PLAN_ID).name} plan with ${freeCredits} credits on signup, and no card is required.` +
        (billingLive
          ? " Paid plans add a monthly credit allowance; you can upgrade from Billing at any time."
          : " Paid plans aren't open yet, so there's nothing to pay."),
    },
    {
      question: "How do credits work?",
      answer:
        `Each AI tool has a set credit cost, shown before you run it. ${describeCreditCosts()}${storyCostDetails()}${episodeCostDetails()} ` +
        "If a run fails, its credits are refunded automatically. Projects don't use credits. Every credit added or used appears in your credit history, and your balance can never go below zero." +
        noToolSpendsYet,
    },
    ...(isLive("story") && !isLive("scenes")
      ? [
          {
            question: `Does the ${STAGES.story.tool} write the episodes?`,
            answer: `It outlines them: every episode gets a summary, a hook, a conflict, major events, an emotional objective and a cliffhanger, and you can regenerate the whole outline or a single episode. Full episode scripts and production breakdowns are planned for the ${STAGES.scenes.tool}.`,
          },
        ]
      : []),
    {
      question: "Will this make my drama go viral?",
      answer:
        "No tool can promise that. The goal is to help you understand storytelling structure — hooks, conflict, twists and cliffhangers — and apply it to your own ideas. Results depend on your content and audience.",
    },
    {
      question: "Does it generate video or voices?",
      answer: isLive("production")
        ? `No. ${brand.productName} is built for the story work, not video: the ${STAGES.scenes.tool} writes episode scripts and a production breakdown — locations, characters, dialogue, and visual and audio direction — for your crew or other tools, but it doesn't generate video, voices, images or music. Video generation, AI voices and auto-posting aren't part of the product.`
        : `Not today. ${brand.productName} is built for the story work, not video. ${toolStatusSentences({ afterProjects: false })} Video generation, AI voices and auto-posting aren't part of the product.`,
    },
    {
      question: "Can the Analyzer read a TikTok or YouTube link?",
      answer: `No. ${analyzerBuilt} for text: paste a script, transcript or synopsis. It won't download, scrape or watch videos, and there's no integration with TikTok, YouTube Shorts or Instagram Reels — the platforms this vertical, serialized format is made for.`,
    },
    {
      question: "Can my team share a workspace?",
      answer: "Not today. Accounts are individual, and each series lives in its own project.",
    },
  ];
}

/**
 * SC. 09 — straight answers about where the product is today. Release status,
 * credit costs and the free allowance come from config; the billing answer
 * depends on whether paid plans are open.
 */
export function Faq({ billingLive }: { billingLive: boolean }) {
  const faqs = buildFaqs(billingLive);

  return (
    <section id="faq" aria-labelledby="faq-heading" className="scroll-mt-20 border-t">
      <Container className="grid gap-y-10 py-16 md:gap-y-12 md:py-20 lg:grid-cols-12 lg:gap-x-8 lg:py-24">
        <div className="min-w-0 lg:col-span-4">
          <SlugRow name="Questions" />
          <h2 id="faq-heading" className="mt-6 type-display-l">
            Straight answers.
          </h2>
          <p className="mt-6 type-lead">Where the product is today, and what it won&apos;t do.</p>
        </div>

        <FaqList items={faqs} className="min-w-0 lg:col-span-8 lg:col-start-5" />
      </Container>
    </section>
  );
}

/** Questions as native disclosures (keyboard and screen-reader friendly, no script); also used on tool pages. */
export function FaqList({ items, className }: { items: readonly QuestionAndAnswer[]; className?: string }) {
  return (
    <div className={className}>
      {items.map((faq) => (
        <details key={faq.question} className="group border-b">
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-4 rounded-sm py-4 text-[17px] leading-snug font-medium text-foreground sm:text-lg [&::-webkit-details-marker]:hidden">
            {faq.question}
            <ChevronDown
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-out group-open:rotate-180 motion-reduce:transition-none"
            />
          </summary>
          <p className="max-w-[64ch] pb-6 text-base leading-[1.6] text-muted-foreground">{faq.answer}</p>
        </details>
      ))}
    </div>
  );
}
