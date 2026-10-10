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
import { creditsLabel } from "@/components/stories/labels";
import { newRequestId } from "@/components/stories/request-id";
import { StoryBriefFields } from "@/components/stories/story-brief-fields";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { formatCredits } from "@/lib/config/credits";
import { storyOperationCost } from "@/lib/config/stories";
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
const CONNECTION_ERROR =
  "We couldn't confirm your story was saved — the connection may have dropped. Try again: resubmitting the same brief won't create it twice or charge you twice.";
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
        return { status: "error", message: CONNECTION_ERROR };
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
    const found = checkBrief(values);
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
          <AlertTitle>The Story Generator isn&apos;t available here</AlertTitle>
          <AlertDescription>
            No AI provider is configured in this environment, so stories can&apos;t be generated. You can still save
            your brief and generate it later. Nothing will be charged.
          </AlertDescription>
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
            <AlertTitle>Not enough credits to generate</AlertTitle>
            <AlertDescription>
              <p>
                Generating the story costs {creditsLabel(cost)} and you have {creditsLabel(balance ?? 0)}. You can save
                the brief now and generate it from the story page later. <CreditTopUpHint path={creditPath} />
              </p>
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="space-y-1.5 text-sm text-muted-foreground">
          <p className="flex items-start gap-2">
            <Coins className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>
              {generates ? (
                <>
                  Generating the story costs <span className="font-medium text-foreground">{creditsLabel(cost)}</span>{" "}
                  — overview, characters, world and season arc.
                </>
              ) : (
                <>
                  Saving the brief is free. Generating the story costs{" "}
                  <span className="font-medium text-foreground">{creditsLabel(cost)}</span>.
                </>
              )}{" "}
              {balance === null ? (
                "Balance unavailable."
              ) : (
                <>
                  You have{" "}
                  <span className={cn("font-medium text-foreground", insufficient && "text-destructive")}>
                    {formatCredits(balance)} {balance === 1 ? "credit" : "credits"}
                  </span>
                  .
                </>
              )}
            </span>
          </p>
          <p className="pl-6 text-xs">
            The episode outline is a separate step from the story page: {creditsLabel(outlineCost)} for {episodeCount}{" "}
            episodes. If a generation fails, your credits are refunded automatically.
          </p>
        </div>

        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-end">
          <Button asChild variant="outline" className="h-11 px-4 lg:h-9">
            <Link href={cancelHref}>Cancel</Link>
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
                {generates ? "Writing your story…" : "Saving…"}
              </>
            ) : generates ? (
              `Create & generate · ${creditsLabel(cost)}`
            ) : available ? (
              "Save brief"
            ) : (
              "Save brief without generating"
            )}
          </Button>
        </div>

        <div role="status" aria-live="polite">
          {pending && generates ? (
            <p className="text-sm font-medium">
              Writing your story — this usually takes under a minute. If you leave, it keeps going and appears in
              Stories when it&apos;s ready.
            </p>
          ) : null}
        </div>
      </div>
    </form>
  );
}
