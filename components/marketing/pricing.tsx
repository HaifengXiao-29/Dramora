import { Container } from "@/components/layout/container";
import { CtaLink } from "@/components/marketing/kit/cta-link";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import type { PublicPlan, PublicPricing } from "@/lib/billing/public-pricing";
import { CREDIT_COSTS, EPISODES_PER_OUTLINE_CHARGE, FREE_SIGNUP_CREDITS } from "@/lib/config/credits";
import { getMarketingNav } from "@/lib/config/navigation";
import { BILLING_CURRENCY, isPaidPlanId } from "@/lib/config/plans";
import {
  SEASON_EXAMPLE_CREDITS,
  STAGES,
  getStageStatusLabels,
  isAnyCreditToolLive,
  toolsByStatus,
  type Stage,
  type StageId,
} from "@/lib/config/release";
import { cn } from "@/lib/utils";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { formatNumber, t } from "@/lib/i18n/format";
import { getMessages, type Messages } from "@/lib/i18n/messages";
import { rich } from "@/lib/i18n/rich";

type RateId = keyof Messages["site"]["pricing"]["rates"];

/** What each credit-spending operation costs, in pipeline order. Amounts come from CREDIT_COSTS; labels from the dictionaries by id. */
const RATES = [
  { id: "analyze", stage: "analyze", cost: CREDIT_COSTS.ANALYZE_DRAMA },
  { id: "story", stage: "story", cost: CREDIT_COSTS.GENERATE_STORY },
  { id: "outline", stage: "episodes", cost: CREDIT_COSTS.GENERATE_EPISODE_OUTLINE },
  { id: "character", stage: "story", cost: CREDIT_COSTS.REGENERATE_STORY_CHARACTER },
  { id: "outlineEpisode", stage: "episodes", cost: CREDIT_COSTS.REGENERATE_OUTLINE_EPISODE },
  { id: "script", stage: "scenes", cost: CREDIT_COSTS.GENERATE_EPISODE_SCRIPT },
  { id: "scene", stage: "scenes", cost: CREDIT_COSTS.REGENERATE_EPISODE_SCENE },
  { id: "dialogue", stage: "scenes", cost: CREDIT_COSTS.REGENERATE_EPISODE_SCENE },
] as const satisfies readonly { id: RateId; stage: StageId; cost: number }[];

function stageStatus(id: StageId) {
  return (STAGES[id] as Stage).status;
}

const CURRENCY = BILLING_CURRENCY.toUpperCase();

type Availability = { label: string; className: string };

function availability(plan: PublicPlan, labels: Messages["site"]["pricing"]["availability"]): Availability {
  if (!isPaidPlanId(plan.id)) return { label: labels.available, className: "text-foreground" };
  if (plan.purchasable) return { label: labels.upgrade, className: "text-muted-foreground" };
  return { label: labels.closed, className: "text-faint" };
}

/**
 * SC. 08 — credits and plans: what credits will buy (from CREDIT_COSTS and the
 * release status), then every plan in one semantic table. No plan is
 * highlighted and rows have no buttons; one "Get started" CTA below.
 */
export function Pricing({ pricing, locale = DEFAULT_LOCALE }: { pricing: PublicPricing; locale?: Locale }) {
  const messages = getMessages(locale);
  const m = messages.site.pricing;
  const statusLabels = getStageStatusLabels(locale);
  const { signup } = getMarketingNav(locale).auth;
  const { billingLive, plans } = pricing;
  const credits = (amount: number) => formatNumber(amount, locale);

  const liveRates = RATES.filter((rate) => stageStatus(rate.stage) === "live").length;
  const allRatesLive = liveRates === RATES.length;
  const ratesHeading = liveRates === 0 ? m.ratesHeading.expected : allRatesLive ? m.ratesHeading.live : m.ratesHeading.mixed;

  const firstCreditTool = toolsByStatus("in_development", locale)[0] ?? toolsByStatus("planned", locale)[0];
  const noCreditToolNote = isAnyCreditToolLive()
    ? null
    : firstCreditTool
      ? t(m.noCreditTool.first, { tool: firstCreditTool })
      : m.noCreditTool.none;

  const footnote = billingLive
    ? t(m.footnote.open, { currency: CURRENCY, policy: messages.plans.policy })
    : t(m.footnote.closed, { currency: CURRENCY });

  return (
    <section id="pricing" aria-labelledby="pricing-heading" className="scroll-mt-20 py-16 md:py-20 lg:py-24">
      <Container className="grid gap-y-12 lg:grid-cols-12 lg:gap-x-8">
        <div className="min-w-0 lg:col-span-5">
          <SlugRow name={m.slug} />
          <h2 id="pricing-heading" className="mt-6 type-display-l">
            <span className="block">{m.headline.first}</span>{" "}
            <span className="block">{m.headline.second}</span>
          </h2>
          <div className="mt-6 space-y-3">
            <p className="text-pretty type-lead">{t(m.intro, { credits: credits(FREE_SIGNUP_CREDITS) })}</p>
            <p className="text-pretty type-lead">{billingLive ? m.paidOpen : m.paidClosed}</p>
          </div>

          <div className="mt-10 max-w-[28rem]">
            <p className="text-muted-foreground type-label">{ratesHeading}</p>
            <dl className="mt-3 border-t pt-2">
              {RATES.map((rate) => {
                const status = stageStatus(rate.stage);
                return (
                  <div key={rate.id} className="flex items-baseline gap-3 py-1.5 text-sm">
                    <dt className="flex min-w-0 flex-1 items-baseline gap-3 text-foreground after:min-w-6 after:flex-1 after:border-b after:border-dotted after:border-line-planned after:content-['']">
                      <span>
                        {t(m.rates[rate.id], { count: credits(EPISODES_PER_OUTLINE_CHARGE) })}
                        {liveRates > 0 && status !== "live" ? (
                          <span className="ml-2 text-faint type-chip">{statusLabels[status]}</span>
                        ) : null}
                      </span>
                    </dt>
                    <dd className="font-medium text-foreground tabular-nums">
                      {credits(rate.cost)}
                      <span className="sr-only">{` ${m.creditsUnit}`}</span>
                    </dd>
                  </div>
                );
              })}
            </dl>
            <p className="mt-4 border-t pt-4 text-sm text-muted-foreground">
              {rich(
                m.exampleSeason,
                {
                  total: (text) => (
                    <span className="font-medium whitespace-nowrap text-foreground tabular-nums">{text}</span>
                  ),
                },
                { credits: credits(SEASON_EXAMPLE_CREDITS) },
              )}
            </p>
            {allRatesLive ? null : <p className="mt-2 text-faint type-meta">{m.expectedMayChange}</p>}
          </div>
        </div>

        <div className="min-w-0 lg:col-span-6 lg:col-start-7 lg:pt-10">
          {noCreditToolNote ? <p className="mb-4 text-sm text-muted-foreground">{noCreditToolNote}</p> : null}

          <table className="w-full border-collapse text-left">
            <caption className="sr-only">{m.table.caption}</caption>
            <thead>
              <tr className="border-b">
                <th scope="col" className="pr-4 pb-3 text-left align-bottom text-faint type-label">
                  {m.table.plan}
                </th>
                <th scope="col" className="pr-4 pb-3 text-left align-bottom text-faint type-label">
                  {m.table.price}
                </th>
                <th scope="col" className="pb-3 text-left align-bottom text-faint type-label sm:pr-4">
                  {m.table.credits}
                </th>
                <th scope="col" className="hidden pb-3 text-left align-bottom text-faint type-label sm:table-cell">
                  {m.table.availability}
                </th>
              </tr>
            </thead>
            <tbody>
              {plans.map((plan) => {
                const status = availability(plan, m.availability);
                return (
                  <tr key={plan.id} className="border-b">
                    <th scope="row" className="py-4 pr-4 text-left align-baseline font-normal">
                      <span className="block text-foreground type-display-m">{plan.name}</span>
                      <span className="mt-1 hidden max-w-[32ch] text-sm leading-[1.45] text-muted-foreground sm:block">
                        {plan.description}
                      </span>
                      <span className={cn("mt-1.5 block type-meta sm:hidden", status.className)}>{status.label}</span>
                    </th>
                    <td className="py-4 pr-4 align-baseline whitespace-nowrap">
                      <span className="text-2xl leading-tight font-semibold text-foreground tabular-nums lg:text-[2rem]">
                        {plan.priceLabel}
                      </span>
                      <span className="block text-faint type-meta">{` ${messages.plans.perMonth}`}</span>
                    </td>
                    <td className="py-4 align-baseline text-sm text-foreground tabular-nums sm:pr-4">
                      {plan.allowanceLabel}
                    </td>
                    <td className={cn("hidden py-4 align-baseline type-meta sm:table-cell", status.className)}>
                      {status.label}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <CtaLink href={signup.href} variant="primary" size="lg" icon="right" className="mt-8 w-full sm:w-auto">
            {signup.label}
          </CtaLink>
          <p className="mt-4 max-w-[64ch] text-sm text-pretty text-faint">{footnote}</p>
        </div>
      </Container>
    </section>
  );
}
