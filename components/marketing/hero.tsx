import { Fragment } from "react";

import { Container } from "@/components/layout/container";
import { HeroBoard } from "@/components/marketing/hero-board";
import { CtaLink } from "@/components/marketing/kit/cta-link";
import { CompactStageRail } from "@/components/marketing/kit/stage-rail";
import { brand } from "@/lib/config/brand";
import { FREE_SIGNUP_CREDITS, formatCredits } from "@/lib/config/credits";
import { MARKETING_AUTH } from "@/lib/config/navigation";
import { getPlan } from "@/lib/config/plans";
import { toolsByStatus } from "@/lib/config/release";

/** Under every signup CTA that opens a page (also on the tool pages). */
export const SIGNUP_MICROCOPY = `${getPlan("free").name} plan · ${formatCredits(FREE_SIGNUP_CREDITS)} credits on signup · No card required`;

/**
 * The title card: scene label and two-line serif headline, the lead, the one
 * primary action, the six-stage pipeline strip (inside the first viewport on
 * phones and desktop) and the concept board. Fully static.
 */
/** e.g. "Live today: Projects, Drama Analyzer, Story Generator" (from lib/config/release.ts). */
const LIVE_TODAY = [
  `Live today: ${toolsByStatus("live").join(", ")}`,
  toolsByStatus("in_development").length > 0 ? `In development: ${toolsByStatus("in_development").join(", ")}` : null,
]
  .filter(Boolean)
  .join(" · ");

export function Hero() {
  return (
    <section aria-labelledby="hero-heading" className="scroll-mt-20 pt-8 pb-16 md:pt-12 md:pb-20 lg:pt-14 lg:pb-28">
      <Container>
        <h1 id="hero-heading">
          <span className="block text-muted-foreground type-label">
            <span aria-hidden="true" className="text-faint">
              FADE IN:{" "}
            </span>
            {brand.category}
            <span className="sr-only">: </span>
          </span>
          {brand.headlineLines.map((line, index) => (
            <Fragment key={line}>
              {" "}
              <span className={index === 0 ? "mt-5 block type-display-xl" : "block type-display-xl"}>{line}</span>
            </Fragment>
          ))}
        </h1>

        <div className="mt-5 md:mt-8 md:border-t md:pt-6 lg:grid lg:grid-cols-12 lg:items-start lg:gap-x-8">
          <p className="type-lead lg:col-span-7 xl:col-span-6">
            Built for creators, writers, producers and studios — carry one idea through analysis, story, episode
            outlines, scene-by-scene scripts and a production breakdown.
          </p>

          <div className="mt-6 md:mt-8 lg:col-span-5 lg:col-start-8 lg:mt-0 lg:justify-self-end">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-6 lg:justify-end">
              <CtaLink
                href={MARKETING_AUTH.signup.href}
                variant="primary"
                size="lg"
                icon="right"
                className="w-full sm:w-auto"
              >
                {MARKETING_AUTH.signup.label}
              </CtaLink>
              <CtaLink href="#how-it-works" variant="quiet" size="lg" icon="down" className="self-center max-sm:h-11">
                See how it works
              </CtaLink>
            </div>
            <p className="mt-2 text-center text-balance text-faint type-meta sm:mt-3 sm:text-left lg:text-right lg:whitespace-nowrap">
              {SIGNUP_MICROCOPY}
            </p>
          </div>
        </div>

        <p className="mt-6 text-muted-foreground type-meta md:mt-10">
          {LIVE_TODAY}
        </p>
        <CompactStageRail className="mt-3 md:mt-4" />

        <HeroBoard className="mt-10 lg:mt-16" />
      </Container>
    </section>
  );
}
