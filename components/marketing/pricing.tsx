import { Container } from "@/components/layout/container";
import { CtaLink } from "@/components/marketing/kit/cta-link";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import type { PublicPlan, PublicPricing } from "@/lib/billing/public-pricing";
import { BILLING_POLICY_COPY } from "@/lib/billing/display";
import { CREDIT_COSTS, FREE_SIGNUP_CREDITS, formatCredits } from "@/lib/config/credits";
import { MARKETING_AUTH } from "@/lib/config/navigation";
import { BILLING_CURRENCY, isPaidPlanId } from "@/lib/config/plans";
import {
  SEASON_EXAMPLE_CREDITS,
  STAGES,
  STAGE_STATUS_LABEL,
  isAnyCreditToolLive,
  toolsByStatus,
  type Stage,
  type StageId,
} from "@/lib/config/release";
import { cn } from "@/lib/utils";

/** What each credit-spending operation costs, in pipeline order. Amounts come from CREDIT_COSTS. */
const RATES = [
  { stage: "analyze", label: "Analyze a drama", cost: CREDIT_COSTS.ANALYZE_DRAMA },
  { stage: "story", label: "Generate a story", cost: CREDIT_COSTS.GENERATE_STORY },
  { stage: "episodes", label: "Generate a 10-episode outline", cost: CREDIT_COSTS.GENERATE_EPISODE_OUTLINE },
  { stage: "story", label: "Regenerate one character", cost: CREDIT_COSTS.REGENERATE_STORY_CHARACTER },
  { stage: "episodes", label: "Regenerate one outline episode", cost: CREDIT_COSTS.REGENERATE_OUTLINE_EPISODE },
  { stage: "scenes", label: "Generate an episode script", cost: CREDIT_COSTS.GENERATE_EPISODE_SCRIPT },
  { stage: "scenes", label: "Regenerate one scene", cost: CREDIT_COSTS.REGENERATE_EPISODE_SCENE },
  { stage: "scenes", label: "Rewrite one scene's dialogue", cost: CREDIT_COSTS.REGENERATE_EPISODE_SCENE },
] as const satisfies readonly { stage: StageId; label: string; cost: number }[];

function stageStatus(id: StageId) {
  return (STAGES[id] as Stage).status;
}

const CURRENCY = BILLING_CURRENCY.toUpperCase();

type Availability = { label: string; className: string };

function availability(plan: PublicPlan): Availability {
  if (!isPaidPlanId(plan.id)) return { label: "Available", className: "text-foreground" };
  if (plan.purchasable) return { label: "Upgrade from Billing", className: "text-muted-foreground" };
  return { label: "Not open yet", className: "text-faint" };
}

/**
 * SC. 08 — credits and plans: what credits will buy (from CREDIT_COSTS and the
 * release status), then every plan in one semantic table. No plan is
 * highlighted and rows have no buttons; one "Get started" CTA below.
 */
export function Pricing({ pricing }: { pricing: PublicPricing }) {
  const { billingLive, plans } = pricing;

  const liveRates = RATES.filter((rate) => stageStatus(rate.stage) === "live").length;
  const allRatesLive = liveRates === RATES.length;
  const ratesHeading =
    liveRates === 0
      ? "What credits will buy · Expected costs"
      : allRatesLive
        ? "What credits buy"
        : "What credits buy · Costs";

  const firstCreditTool = toolsByStatus("in_development")[0] ?? toolsByStatus("planned")[0];
  const noCreditToolNote = isAnyCreditToolLive()
    ? null
    : firstCreditTool
      ? `No tool spends credits yet — the ${firstCreditTool} will be the first.`
      : "No tool spends credits yet.";

  const footnote = billingLive
    ? `Prices in ${CURRENCY}, billed monthly. ${BILLING_POLICY_COPY} Payments are processed by Stripe.`
    : `Prices in ${CURRENCY}. Planned monthly prices; subject to change before paid plans open.`;

  return (
    <section id="pricing" aria-labelledby="pricing-heading" className="scroll-mt-20 py-16 md:py-20 lg:py-24">
      <Container className="grid gap-y-12 lg:grid-cols-12 lg:gap-x-8">
        <div className="min-w-0 lg:col-span-5">
          <SlugRow name="Credits & plans" />
          <h2 id="pricing-heading" className="mt-6 type-display-l">
            <span className="block">Every tool on every plan.</span> <span className="block">Plans differ in credits.</span>
          </h2>
          <div className="mt-6 space-y-3">
            <p className="text-pretty type-lead">
              Credits pay for the AI tools; creating and managing projects, and editing your scripts, doesn&apos;t use
              them. Every account starts with {formatCredits(FREE_SIGNUP_CREDITS)} credits on signup.
            </p>
            <p className="text-pretty type-lead">
              {billingLive
                ? "Paid plans add a monthly credit allowance. Start free, then upgrade from Billing whenever you need more."
                : "Paid plans aren't open yet — the prices below are planned."}
            </p>
          </div>

          <div className="mt-10 max-w-[28rem]">
            <p className="text-muted-foreground type-label">{ratesHeading}</p>
            <dl className="mt-3 border-t pt-2">
              {RATES.map((rate) => {
                const status = stageStatus(rate.stage);
                return (
                  <div key={rate.label} className="flex items-baseline gap-3 py-1.5 text-sm">
                    <dt className="flex min-w-0 flex-1 items-baseline gap-3 text-foreground after:min-w-6 after:flex-1 after:border-b after:border-dotted after:border-line-planned after:content-['']">
                      <span>
                        {rate.label}
                        {liveRates > 0 && status !== "live" ? (
                          <span className="ml-2 text-faint type-chip">{STAGE_STATUS_LABEL[status]}</span>
                        ) : null}
                      </span>
                    </dt>
                    <dd className="font-medium text-foreground tabular-nums">
                      {formatCredits(rate.cost)}
                      <span className="sr-only"> credits</span>
                    </dd>
                  </div>
                );
              })}
            </dl>
            <p className="mt-4 border-t pt-4 text-sm text-muted-foreground">
              Example season: 1 story + 1 ten-episode outline + 10 episode scripts ={" "}
              <span className="font-medium whitespace-nowrap text-foreground tabular-nums">
                {formatCredits(SEASON_EXAMPLE_CREDITS)} credits
              </span>
              .
            </p>
            {allRatesLive ? null : (
              <p className="mt-2 text-faint type-meta">Expected costs may change before each tool launches.</p>
            )}
          </div>
        </div>

        <div className="min-w-0 lg:col-span-6 lg:col-start-7 lg:pt-10">
          {noCreditToolNote ? <p className="mb-4 text-sm text-muted-foreground">{noCreditToolNote}</p> : null}

          <table className="w-full border-collapse text-left">
            <caption className="sr-only">Plans and credits</caption>
            <thead>
              <tr className="border-b">
                <th scope="col" className="pr-4 pb-3 text-left align-bottom text-faint type-label">
                  Plan
                </th>
                <th scope="col" className="pr-4 pb-3 text-left align-bottom text-faint type-label">
                  Price
                </th>
                <th scope="col" className="pb-3 text-left align-bottom text-faint type-label sm:pr-4">
                  Credits
                </th>
                <th scope="col" className="hidden pb-3 text-left align-bottom text-faint type-label sm:table-cell">
                  Availability
                </th>
              </tr>
            </thead>
            <tbody>
              {plans.map((plan) => {
                const status = availability(plan);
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
                      <span className="block text-faint type-meta"> / month</span>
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

          <CtaLink
            href={MARKETING_AUTH.signup.href}
            variant="primary"
            size="lg"
            icon="right"
            className="mt-8 w-full sm:w-auto"
          >
            {MARKETING_AUTH.signup.label}
          </CtaLink>
          <p className="mt-4 max-w-[64ch] text-sm text-pretty text-faint">{footnote}</p>
        </div>
      </Container>
    </section>
  );
}
