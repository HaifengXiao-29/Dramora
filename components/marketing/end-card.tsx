import { Container } from "@/components/layout/container";
import { CtaLink } from "@/components/marketing/kit/cta-link";
import { FREE_SIGNUP_CREDITS, formatCredits } from "@/lib/config/credits";
import { MARKETING_AUTH } from "@/lib/config/navigation";
import { STAGES, STAGE_STATUS_LABEL } from "@/lib/config/release";

const BAR = "h-6 bg-bar md:h-10 lg:h-14";

/**
 * The closing card: letterbox bars around a centered title card that puts
 * the visitor at the first, live stage (Idea) and asks for the signup.
 */
export function EndCard() {
  const idea = STAGES.idea;

  return (
    <section aria-labelledby="end-card-heading" className="scroll-mt-20">
      <div aria-hidden="true" className={BAR} />
      <Container className="py-20 md:py-24 lg:flex lg:min-h-[420px] lg:items-center lg:justify-center">
        <div className="mx-auto flex w-full max-w-3xl flex-col items-center text-center">
          <p className="inline-flex items-center gap-2 text-muted-foreground type-meta">
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-signal" />
            Stage {idea.number} · {idea.name} · {STAGE_STATUS_LABEL[idea.status]} — you are here
          </p>
          <p aria-hidden="true" className="mt-10 text-faint type-label">
            CUT TO:
          </p>
          <h2 id="end-card-heading" className="mt-4 type-display-xl">
            Your series starts with a project.
          </h2>
          <p className="mx-auto mt-6 type-lead">
            Create a free account and open your first project today — {formatCredits(FREE_SIGNUP_CREDITS)} credits
            included.
          </p>
          <CtaLink
            href={MARKETING_AUTH.signup.href}
            variant="primary"
            size="lg"
            icon="right"
            className="mt-10 w-full sm:w-auto"
          >
            {MARKETING_AUTH.signup.label}
          </CtaLink>
          <p className="mt-4 text-sm text-muted-foreground">
            Already have an account?{" "}
            <CtaLink href={MARKETING_AUTH.login.href} variant="quiet" size="sm" className="-mx-1 h-11 px-1">
              {MARKETING_AUTH.login.label}
            </CtaLink>
          </p>
        </div>
      </Container>
      <div aria-hidden="true" className={BAR} />
    </section>
  );
}
