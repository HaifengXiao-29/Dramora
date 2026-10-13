import { Fragment } from "react";

import { Container } from "@/components/layout/container";
import { HeroBoard } from "@/components/marketing/hero-board";
import { CtaLink } from "@/components/marketing/kit/cta-link";
import { CompactStageRail } from "@/components/marketing/kit/stage-rail";
import { getBrand } from "@/lib/config/brand";
import { FREE_SIGNUP_CREDITS } from "@/lib/config/credits";
import { getMarketingNav } from "@/lib/config/navigation";
import { getPlan } from "@/lib/config/plans";
import { toolsByStatus } from "@/lib/config/release";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { formatNumber, t } from "@/lib/i18n/format";
import { getMessages } from "@/lib/i18n/messages";

/** The free plan's display name in a language. */
function freePlanName(locale: Locale): string {
  return locale === DEFAULT_LOCALE ? getPlan("free").name : getMessages(locale).plans.plan.free.name;
}

/** Under every signup CTA that opens a page (also on the tool pages), in a language. */
export function getSignupMicrocopy(locale: Locale = DEFAULT_LOCALE): string {
  return t(getMessages(locale).home.hero.signupMicrocopy, {
    plan: freePlanName(locale),
    credits: formatNumber(FREE_SIGNUP_CREDITS, locale),
  });
}

/** Under every signup CTA that opens a page (also on the tool pages); English (getSignupMicrocopy for a language). */
export const SIGNUP_MICROCOPY = getSignupMicrocopy(DEFAULT_LOCALE);

/** Tool names in a status line: "A, B, C" (English), "A、B、C" (Chinese). */
function listTools(tools: string[], locale: Locale): string {
  return tools.join(locale === "zh-CN" ? "、" : ", ");
}

/** e.g. "Live today: Projects, Drama Analyzer, Story Generator" (from lib/config/release.ts). */
function liveToday(locale: Locale): string {
  const copy = getMessages(locale).home.hero;
  const building = toolsByStatus("in_development", locale);
  return [
    t(copy.liveToday, { tools: listTools(toolsByStatus("live", locale), locale) }),
    building.length > 0 ? t(copy.inDevelopment, { tools: listTools(building, locale) }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * The title card: scene label and two-line serif headline, the lead, the one
 * primary action, the six-stage pipeline strip (inside the first viewport on
 * phones and desktop) and the concept board. Fully static.
 */
export function Hero({ locale = DEFAULT_LOCALE }: { locale?: Locale } = {}) {
  const brand = getBrand(locale);
  const copy = getMessages(locale).home.hero;
  const { signup } = getMarketingNav(locale).auth;
  return (
    <section aria-labelledby="hero-heading" className="scroll-mt-20 pt-8 pb-16 md:pt-12 md:pb-20 lg:pt-14 lg:pb-28">
      <Container>
        <h1 id="hero-heading">
          <span className="block text-muted-foreground type-label">
            <span aria-hidden="true" className="text-faint">
              {copy.fadeIn}{" "}
            </span>
            {brand.category}
            <span className="sr-only">{copy.srSeparator} </span>
          </span>
          {brand.headlineLines.map((line, index) => (
            <Fragment key={index}>
              {" "}
              <span className={index === 0 ? "mt-5 block type-display-xl" : "block type-display-xl"}>{line}</span>
            </Fragment>
          ))}
        </h1>

        <div className="mt-5 md:mt-8 md:border-t md:pt-6 lg:grid lg:grid-cols-12 lg:items-start lg:gap-x-8">
          <p className="type-lead lg:col-span-7 xl:col-span-6">{copy.lead}</p>

          <div className="mt-6 md:mt-8 lg:col-span-5 lg:col-start-8 lg:mt-0 lg:justify-self-end">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-6 lg:justify-end">
              <CtaLink href={signup.href} variant="primary" size="lg" icon="right" className="w-full sm:w-auto">
                {signup.label}
              </CtaLink>
              <CtaLink href="#how-it-works" variant="quiet" size="lg" icon="down" className="self-center max-sm:h-11">
                {copy.seeHowItWorks}
              </CtaLink>
            </div>
            <p className="mt-2 text-center text-balance text-faint type-meta sm:mt-3 sm:text-left lg:text-right lg:whitespace-nowrap">
              {getSignupMicrocopy(locale)}
            </p>
          </div>
        </div>

        <p className="mt-6 text-muted-foreground type-meta md:mt-10">{liveToday(locale)}</p>
        <CompactStageRail className="mt-3 md:mt-4" locale={locale} />

        <HeroBoard className="mt-10 lg:mt-16" locale={locale} />
      </Container>
    </section>
  );
}
