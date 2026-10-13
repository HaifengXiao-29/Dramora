import { Container } from "@/components/layout/container";
import { CtaLink } from "@/components/marketing/kit/cta-link";
import { FREE_SIGNUP_CREDITS } from "@/lib/config/credits";
import { getMarketingNav } from "@/lib/config/navigation";
import { getStageStatusLabels, getStages } from "@/lib/config/release";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { formatNumber, t } from "@/lib/i18n/format";
import { getMessages } from "@/lib/i18n/messages";

const BAR = "h-6 bg-bar md:h-10 lg:h-14";

/**
 * The closing card: letterbox bars around a centered title card that puts
 * the visitor at the first, live stage (Idea) and asks for the signup.
 */
export function EndCard({ locale = DEFAULT_LOCALE }: { locale?: Locale } = {}) {
  const copy = getMessages(locale).home.endCard;
  const idea = getStages(locale).idea;
  const { login, signup } = getMarketingNav(locale).auth;

  return (
    <section aria-labelledby="end-card-heading" className="scroll-mt-20">
      <div aria-hidden="true" className={BAR} />
      <Container className="py-20 md:py-24 lg:flex lg:min-h-[420px] lg:items-center lg:justify-center">
        <div className="mx-auto flex w-full max-w-3xl flex-col items-center text-center">
          <p className="inline-flex items-center gap-2 text-muted-foreground type-meta">
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-signal" />
            {t(copy.stage, { number: idea.number, name: idea.name, status: getStageStatusLabels(locale)[idea.status] })}
          </p>
          <p aria-hidden="true" className="mt-10 text-faint type-label">
            {copy.cutTo}
          </p>
          <h2 id="end-card-heading" className="mt-4 type-display-xl">
            {copy.heading}
          </h2>
          <p className="mx-auto mt-6 type-lead">
            {t(copy.lead, { credits: formatNumber(FREE_SIGNUP_CREDITS, locale) })}
          </p>
          <CtaLink
            href={signup.href}
            variant="primary"
            size="lg"
            icon="right"
            className="mt-10 w-full sm:w-auto"
          >
            {signup.label}
          </CtaLink>
          <p className="mt-4 text-sm text-muted-foreground">
            {copy.haveAccount}{" "}
            <CtaLink href={login.href} variant="quiet" size="sm" className="-mx-1 h-11 px-1">
              {login.label}
            </CtaLink>
          </p>
        </div>
      </Container>
      <div aria-hidden="true" className={BAR} />
    </section>
  );
}
