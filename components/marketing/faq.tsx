import { ChevronDown } from "lucide-react";

import { Container } from "@/components/layout/container";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import { getBrand } from "@/lib/config/brand";
import { CREDIT_COSTS, EPISODES_PER_OUTLINE_CHARGE, FREE_SIGNUP_CREDITS } from "@/lib/config/credits";
import { DEFAULT_PLAN_ID } from "@/lib/config/plans";
import {
  PIPELINE_ORDER,
  describeCreditCosts,
  getStages,
  isAnyCreditToolLive,
  isLive,
  toolsByStatus,
  type Stage,
} from "@/lib/config/release";
import type { QuestionAndAnswer } from "@/lib/content/tools";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { formatNumber, joinList, plural, t, type Plural } from "@/lib/i18n/format";
import { getMessages, type Messages } from "@/lib/i18n/messages";

type FaqCopy = Messages["site"]["faq"];

/** A question with a stable id (the React key; the text differs per language). */
type FaqItem = QuestionAndAnswer & { id?: string };

/** Sentences of one answer: English separates them with a space, Chinese runs them together. */
function joinSentences(parts: readonly string[], locale: Locale): string {
  return parts.filter(Boolean).join(locale === "zh-CN" ? "" : " ");
}

/** English only: a sentence that starts with a list of tools ("the A …") starts with a capital. */
function capitalize(text: string, locale: Locale): string {
  return locale === "en" ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** The plural category of a count, for an entry keyed by two counts. */
function pluralForm(count: number, locale: Locale): keyof Plural {
  return new Intl.PluralRules(locale).select(count) === "one" ? "one" : "other";
}

/** English "the A", "the A and the B", "the A, the B and the C"; Chinese "A、B和C". */
function listTools(tools: readonly string[], m: FaqCopy, locale: Locale): string {
  return joinList(
    tools.map((tool) => t(m.toolRef, { tool })),
    "and",
    locale,
  );
}

/**
 * Where the tools stand, from lib/config/release.ts, e.g. "The Drama Analyzer,
 * the Story Generator and the Episode Generator are live too."
 * Projects (the Idea stage) is left out — callers mention it themselves; a
 * tool with stages at several statuses is named once, at its most advanced
 * one. Pass `afterProjects: false` when the sentence doesn't follow a mention
 * of projects (drops the "too").
 */
function toolStatusSentences(m: FaqCopy, locale: Locale, { afterProjects = true }: { afterProjects?: boolean } = {}): string {
  const projects = getStages(locale).idea.tool;
  const live = toolsByStatus("live", locale).filter((tool) => tool !== projects);
  const building = toolsByStatus("in_development", locale).filter((tool) => !live.includes(tool));
  const planned = toolsByStatus("planned", locale).filter((tool) => !live.includes(tool) && !building.includes(tool));

  const sentences: string[] = [];
  if (live.length > 0) {
    const entry = afterProjects ? m.status.liveToo : m.status.live;
    sentences.push(capitalize(plural(entry, live.length, locale, { tools: listTools(live, m, locale) }), locale));
  }
  if (building.length > 0) {
    const tools = listTools(building, m, locale);
    sentences.push(
      capitalize(
        planned.length > 0
          ? plural(m.status.buildingThenPlanned[pluralForm(building.length, locale)], planned.length, locale, {
              building: tools,
              planned: listTools(planned, m, locale),
            })
          : plural(m.status.building, building.length, locale, { tools }),
        locale,
      ),
    );
  } else if (planned.length > 0) {
    sentences.push(capitalize(plural(m.status.planned, planned.length, locale, { tools: listTools(planned, m, locale) }), locale));
  }
  return joinSentences(sentences, locale);
}

/**
 * The Story Generator's costs beyond its headline ones (once it's live): longer
 * outlines and single-part regenerations, from CREDIT_COSTS.
 */
function storyCostDetails(m: FaqCopy, locale: Locale): string {
  if (!isLive("story")) return "";
  const { GENERATE_EPISODE_OUTLINE, REGENERATE_STORY_CHARACTER, REGENERATE_OUTLINE_EPISODE } = CREDIT_COSTS;
  const params = {
    tool: getStages(locale).story.tool,
    outline: formatNumber(GENERATE_EPISODE_OUTLINE, locale),
    block: formatNumber(EPISODES_PER_OUTLINE_CHARGE, locale),
  };
  return REGENERATE_STORY_CHARACTER === REGENERATE_OUTLINE_EPISODE
    ? t(m.credits.storySame, { ...params, regenerate: formatNumber(REGENERATE_STORY_CHARACTER, locale) })
    : t(m.credits.storyDifferent, {
        ...params,
        character: formatNumber(REGENERATE_STORY_CHARACTER, locale),
        episode: formatNumber(REGENERATE_OUTLINE_EPISODE, locale),
      });
}

/**
 * The Episode Generator's costs beyond its headline one (once it's live):
 * single-scene regenerations, from CREDIT_COSTS; edits are free.
 */
function episodeCostDetails(m: FaqCopy, locale: Locale): string {
  if (!isLive("scenes")) return "";
  return t(m.credits.episode, {
    tool: getStages(locale).scenes.tool,
    scene: formatNumber(CREDIT_COSTS.REGENERATE_EPISODE_SCENE, locale),
  });
}

/** The first tool in the pipeline that will spend credits, e.g. "Drama Analyzer". */
function firstCreditTool(locale: Locale): string | null {
  const stages = getStages(locale);
  const stage = PIPELINE_ORDER.map((id) => stages[id] as Stage).find((s) => (s.creditCost ?? 0) > 0);
  return stage?.tool ?? null;
}

function buildFaqs(billingLive: boolean, locale: Locale): FaqItem[] {
  const messages = getMessages(locale);
  const m = messages.site.faq;
  const brand = getBrand(locale).productName;
  const stages = getStages(locale);
  const freeCredits = formatNumber(FREE_SIGNUP_CREDITS, locale);
  const creditTool = firstCreditTool(locale);
  const noToolSpendsYet =
    !isAnyCreditToolLive() && creditTool ? t(m.credits.noToolSpendsYet, { tool: creditTool }) : "";
  // Widened to Stage so the answer flips to "It's built" when the analyzer ships.
  const analyzer: Stage = stages.analyze;

  return [
    {
      id: "today",
      question: t(m.today.question, { brand }),
      answer: joinSentences([m.today.projects, toolStatusSentences(m, locale)], locale),
    },
    {
      id: "free",
      question: m.free.question,
      answer: joinSentences(
        [
          t(m.free.answer, { plan: messages.plans.plan[DEFAULT_PLAN_ID].name, credits: freeCredits }),
          billingLive ? m.free.open : m.free.closed,
        ],
        locale,
      ),
    },
    {
      id: "credits",
      question: m.credits.question,
      answer: joinSentences(
        [
          m.credits.intro,
          describeCreditCosts(locale),
          storyCostDetails(m, locale),
          episodeCostDetails(m, locale),
          m.credits.refunds,
          noToolSpendsYet,
        ],
        locale,
      ),
    },
    ...(isLive("story") && !isLive("scenes")
      ? [
          {
            id: "story-episodes",
            question: t(m.storyEpisodes.question, { tool: stages.story.tool }),
            answer: t(m.storyEpisodes.answer, { scenesTool: stages.scenes.tool }),
          },
        ]
      : []),
    {
      id: "viral",
      question: m.viral.question,
      answer: m.viral.answer,
    },
    {
      id: "video",
      question: m.video.question,
      answer: isLive("production")
        ? t(m.video.answerLive, { brand, tool: stages.scenes.tool })
        : t(m.video.answerLater, { brand, status: toolStatusSentences(m, locale, { afterProjects: false }) }),
    },
    {
      id: "analyzer-links",
      question: m.analyzerLinks.question,
      answer: analyzer.status === "live" ? m.analyzerLinks.answerLive : m.analyzerLinks.answerBuilding,
    },
    {
      id: "team",
      question: m.team.question,
      answer: m.team.answer,
    },
  ];
}

/**
 * SC. 09 — straight answers about where the product is today. Release status,
 * credit costs and the free allowance come from config; the billing answer
 * depends on whether paid plans are open.
 */
export function Faq({ billingLive, locale = DEFAULT_LOCALE }: { billingLive: boolean; locale?: Locale }) {
  const m = getMessages(locale).site.faq;
  const faqs = buildFaqs(billingLive, locale);

  return (
    <section id="faq" aria-labelledby="faq-heading" className="scroll-mt-20 border-t">
      <Container className="grid gap-y-10 py-16 md:gap-y-12 md:py-20 lg:grid-cols-12 lg:gap-x-8 lg:py-24">
        <div className="min-w-0 lg:col-span-4">
          <SlugRow name={m.slug} />
          <h2 id="faq-heading" className="mt-6 type-display-l">
            {m.heading}
          </h2>
          <p className="mt-6 type-lead">{m.lead}</p>
        </div>

        <FaqList items={faqs} className="min-w-0 lg:col-span-8 lg:col-start-5" />
      </Container>
    </section>
  );
}

/**
 * Questions as native disclosures (keyboard and screen-reader friendly, no
 * script); also used on tool pages. Keyed by the item's id when it has one.
 */
export function FaqList({ items, className }: { items: readonly FaqItem[]; className?: string }) {
  return (
    <div className={className}>
      {items.map((faq) => (
        <details key={faq.id ?? faq.question} className="group border-b">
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
