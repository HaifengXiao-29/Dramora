import { ArrowRight, Check, Circle } from "lucide-react";
import Link from "next/link";

import { creditCostsSentence } from "@/components/dashboard/credit-costs";
import { HideGuideButton, OnboardingVisibility } from "@/components/dashboard/onboarding-visibility";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { formatNumber, t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";
import type { Onboarding, OnboardingStep } from "@/lib/onboarding";
import { cn } from "@/lib/utils";

type OnboardingGuideProps = {
  /** From deriveOnboarding(facts, i18n): its copy is in the same language. */
  onboarding: Onboarding;
  /** Current balance, or null when it couldn't be loaded. */
  balance: number | null;
  /** The app's strings in the page's language (lib/i18n/app.ts); English by default. */
  i18n?: AppI18n;
};

/** The step's state after its title, for screen readers. */
const SR_ONLY = { sr: (text: string) => <span className="sr-only">{text}</span> };

/**
 * Dashboard "Get started" card: the core loop as a checklist derived from the
 * user's data, with the next step highlighted. Disappears once the loop is
 * done; a browser that hid it gets a button to bring it back instead.
 */
export function OnboardingGuide({ onboarding, balance, i18n = EN_APP }: OnboardingGuideProps) {
  if (onboarding.complete) return null;
  const { steps, nextStepId, completed, total } = onboarding;
  const m = i18n.m.dashboard.guide;

  return (
    <OnboardingVisibility>
      <section aria-labelledby="getting-started-heading">
        <Card className="shadow-xs ring-brand/25">
          <CardHeader>
            <CardTitle>
              {/* Focusable so "Show getting started guide" and Undo can move focus here. */}
              <h2 id="getting-started-heading" tabIndex={-1} className="rounded-sm text-base font-semibold">
                {m.heading}
              </h2>
            </CardTitle>
            <CardDescription>{t(m.progress, { completed, total })}</CardDescription>
            <CardAction>
              <HideGuideButton />
            </CardAction>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
              <div className="h-full rounded-full bg-brand" style={{ width: `${(completed / total) * 100}%` }} />
            </div>

            <ol className="space-y-2">
              {steps.map((step, index) => (
                <StepItem key={step.id} step={step} number={index + 1} isNext={step.id === nextStepId} i18n={i18n} />
              ))}
            </ol>

            <p className="text-sm text-muted-foreground">
              {rich(
                balance !== null ? m.credits : m.creditsWithoutBalance,
                {
                  b: (text) => <span className="font-medium text-foreground">{text}</span>,
                  link: (text) => (
                    <Link
                      href="/dashboard/credits"
                      className="rounded-sm font-medium text-foreground underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                    >
                      {text}
                    </Link>
                  ),
                },
                { balance: balance !== null ? formatNumber(balance, i18n.locale) : "", costs: creditCostsSentence(i18n) },
              )}
            </p>
          </CardContent>
        </Card>
      </section>
    </OnboardingVisibility>
  );
}

function StepItem({ step, number, isNext, i18n }: { step: OnboardingStep; number: number; isNext: boolean; i18n: AppI18n }) {
  const m = i18n.m.dashboard.guide;
  return (
    <li
      className={cn(
        "flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:items-center",
        isNext && "border-brand/40 bg-brand/[0.04] dark:bg-brand/10",
      )}
      aria-current={isNext ? "step" : undefined}
    >
      <div className="flex min-w-0 flex-1 gap-3">
        <span
          className={cn(
            "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-medium",
            step.done ? "bg-brand text-brand-foreground" : "border bg-background text-muted-foreground",
          )}
          aria-hidden="true"
        >
          {step.done ? <Check className="size-3.5" /> : isNext ? number : <Circle className="size-2.5" />}
        </span>
        <div className="min-w-0">
          <p className={cn("flex flex-wrap items-center gap-2 text-sm font-medium", step.done && "text-muted-foreground")}>
            <span>
              {step.title}
              {rich(step.done ? m.stepDone : m.stepNotDone, SR_ONLY)}
            </span>
            {step.optional ? <Badge variant="outline">{m.optional}</Badge> : null}
            {isNext ? <Badge className="bg-brand text-brand-foreground">{m.nextStep}</Badge> : null}
          </p>
          {step.done ? null : <p className="mt-0.5 text-sm text-muted-foreground">{step.description}</p>}
        </div>
      </div>
      <div className="shrink-0 pl-9 sm:pl-0">
        {isNext ? (
          <Button asChild className="h-11 w-full px-4 sm:h-8 sm:w-auto sm:px-2.5">
            <Link href={step.href}>
              {step.actionLabel}
              <ArrowRight aria-hidden="true" />
            </Link>
          </Button>
        ) : (
          <Button asChild variant="ghost" size="sm" className={cn(step.done && "text-muted-foreground")}>
            <Link href={step.href}>{step.actionLabel}</Link>
          </Button>
        )}
      </div>
    </li>
  );
}
