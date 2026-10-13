"use client";

import { CircleAlert, Coins, Loader2, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";

import { CreditTopUpHint } from "@/components/credits/credit-top-up-hint";
import {
  BRIEF_FIELD_ORDER,
  briefFieldId,
  briefFingerprint,
  checkBrief,
  type BriefErrors,
  type BriefField,
  type BriefOption,
  type StoryBriefValues,
} from "@/components/stories/brief-values";
import { newRequestId } from "@/components/stories/request-id";
import { StoryBriefFields } from "@/components/stories/story-brief-fields";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { storyOperationCost } from "@/lib/config/stories";
import { creditsLabel } from "@/lib/i18n/app";
import { useAppI18n } from "@/lib/i18n/app-client";
import { formatNumber, t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";
import { createStoryAction, type StoryFormState } from "@/lib/stories/actions";
import { cn } from "@/lib/utils";

type NewStoryFormProps = {
  projects: BriefOption[];
  analyses: BriefOption[];
  defaults: StoryBriefValues;
  /** Current balance, or null when it couldn't be read. */
  balance: number | null;
  /** False when no AI provider is configured in this environment. */
  available: boolean;
  /** How this user can get more credits right now (getCreditTopUpPath() on the server). */
  creditPath: CreditTopUpPath;
  cancelHref: string;
};

const ID_PREFIX = "new-story";
const AMOUNT = "font-medium text-foreground";
const initialState: StoryFormState = { status: "idle" };

/** True for Next.js control flow (the success redirect), which must propagate. */
function isNavigation(error: unknown): boolean {
  try {
    unstable_rethrow(error);
    return false;
  } catch {
    return true;
  }
}

export function NewStoryForm({
  projects,
  analyses,
  defaults,
  balance,
  available,
  creditPath,
  cancelHref,
}: NewStoryFormProps) {
  const i18n = useAppI18n();
  const m = i18n.m.stories.newForm;
  const [values, setValues] = useState<StoryBriefValues>(defaults);
  /** Errors found before submitting; replaced by the server's answer on the next submission. */
  const [localErrors, setLocalErrors] = useState<BriefErrors | null>(null);

  /**
   * One request id per submission. A retry of the same brief (double click,
   * dropped connection) reuses it, so the server returns the story it already
   * created instead of creating (and charging for) another one.
   */
  const attempt = useRef<{ id: string; fingerprint: string } | null>(null);
  const submitting = useRef(false);
  const messageRef = useRef<HTMLDivElement>(null);

  const [state, formAction, pending] = useActionState(
    async (previous: StoryFormState, formData: FormData): Promise<StoryFormState> => {
      // The brief only: switching between "Save" and "Create & generate" keeps the id.
      const fingerprint = briefFingerprint(formData);
      if (attempt.current?.fingerprint !== fingerprint) attempt.current = { id: newRequestId(), fingerprint };
      formData.set("requestId", attempt.current.id);

      try {
        // An error keeps the id: resubmitting the same brief is always safe (the server
        // returns the story it may already have created); a changed brief gets a new id.
        return await createStoryAction(previous, formData);
      } catch (error) {
        if (isNavigation(error)) {
          attempt.current = null;
          throw error;
        }
        // The request may or may not have reached the server: keep the id so a retry replays it.
        return { status: "error", message: m.connectionError };
      } finally {
        submitting.current = false;
      }
    },
    initialState,
  );

  // Move focus to the first problem the server reported.
  useEffect(() => {
    if (state.status !== "error") return;
    const field = BRIEF_FIELD_ORDER.find((name) => state.fieldErrors?.[name]?.length);
    if (field) document.getElementById(briefFieldId(ID_PREFIX, field))?.focus();
    else messageRef.current?.focus();
  }, [state]);

  const shown = localErrors ? { status: "error" as const, fieldErrors: localErrors } : state;
  const errors: BriefErrors = pending ? {} : (shown.fieldErrors ?? {});
  const formMessage = !pending && !localErrors && state.status === "error" ? state.message : undefined;

  const episodeCount = Number(values.episodeCount) || 0;
  const cost = storyOperationCost("story", episodeCount);
  const outlineCost = storyOperationCost("outline", episodeCount);
  const insufficient = balance !== null && balance < cost;
  const generates = available && !insufficient;

  function update(field: BriefField, value: string) {
    setValues((current) => ({ ...current, [field]: value }));
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    if (submitting.current) {
      event.preventDefault();
      return;
    }
    const found = checkBrief(values, i18n);
    const first = BRIEF_FIELD_ORDER.find((name) => found[name]);
    if (first) {
      event.preventDefault();
      setLocalErrors(found);
      document.getElementById(briefFieldId(ID_PREFIX, first))?.focus();
      return;
    }
    setLocalErrors(null);
    submitting.current = true;
  }

  return (
    <form action={formAction} onSubmit={handleSubmit} className="space-y-6" noValidate aria-busy={pending}>
      {/* Saving never charges: the server generates only when the button says so. */}
      <input type="hidden" name="intent" value={generates ? "generate" : "save"} />
      {!available ? (
        <Alert>
          <CircleAlert />
          <AlertTitle>{m.unavailableTitle}</AlertTitle>
          <AlertDescription>{m.unavailableBody}</AlertDescription>
        </Alert>
      ) : null}

      <StoryBriefFields
        idPrefix={ID_PREFIX}
        values={values}
        onChange={update}
        errors={errors}
        disabled={pending}
        projects={projects}
        analyses={analyses}
      />

      <div className="space-y-4 border-t pt-5">
        {formMessage ? (
          <div ref={messageRef} tabIndex={-1} className="rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
            <Alert variant="destructive">
              <CircleAlert />
              <AlertDescription>{formMessage}</AlertDescription>
            </Alert>
          </div>
        ) : null}

        {available && insufficient ? (
          <Alert id="new-story-blocked-reason" role="status">
            <TriangleAlert />
            <AlertTitle>{m.insufficientTitle}</AlertTitle>
            <AlertDescription>
              <p>
                {rich(
                  m.insufficientBody,
                  { hint: () => <CreditTopUpHint path={creditPath} i18n={i18n} /> },
                  { cost: creditsLabel(cost, i18n), balance: creditsLabel(balance ?? 0, i18n) },
                )}
              </p>
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="space-y-1.5 text-sm text-muted-foreground">
          <p className="flex items-start gap-2">
            <Coins className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>
              {rich(m.costAndBalance, {
                cost: () =>
                  rich(
                    generates ? m.costGenerates : m.costSaves,
                    { b: (text) => <span className={AMOUNT}>{text}</span> },
                    { cost: creditsLabel(cost, i18n) },
                  ),
                balance: () =>
                  balance === null
                    ? m.balanceUnavailable
                    : rich(
                        m.balance,
                        { b: (text) => <span className={cn(AMOUNT, insufficient && "text-destructive")}>{text}</span> },
                        { balance: creditsLabel(balance, i18n) },
                      ),
              })}
            </span>
          </p>
          <p className="pl-6 text-xs">
            {t(m.outlineNote, { cost: creditsLabel(outlineCost, i18n), count: formatNumber(episodeCount, i18n.locale) })}
          </p>
        </div>

        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-end">
          <Button asChild variant="outline" className="h-11 px-4 lg:h-9">
            <Link href={cancelHref}>{m.cancel}</Link>
          </Button>
          <Button
            type="submit"
            size="lg"
            className="h-11 w-full px-4 sm:w-auto lg:h-9"
            disabled={pending}
            aria-disabled={pending}
            aria-describedby={available && insufficient ? "new-story-blocked-reason" : undefined}
          >
            {pending ? (
              <>
                <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                {generates ? m.writing : m.saving}
              </>
            ) : generates ? (
              t(m.createAndGenerate, { cost: creditsLabel(cost, i18n) })
            ) : available ? (
              m.saveBrief
            ) : (
              m.saveWithoutGenerating
            )}
          </Button>
        </div>

        <div role="status" aria-live="polite">
          {pending && generates ? (
            <p className="text-sm font-medium">{m.writingStatus}</p>
          ) : null}
        </div>
      </div>
    </form>
  );
}
