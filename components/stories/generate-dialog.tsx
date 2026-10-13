"use client";

import { CircleAlert, Coins, Loader2, RotateCcw, Sparkles, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { createContext, use, useActionState, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { CreditTopUpHint } from "@/components/credits/credit-top-up-hint";
import { FieldError } from "@/components/forms/form-fields";
import { newRequestId } from "@/components/stories/request-id";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { STORY_LIMITS, type StoryOperation } from "@/lib/config/stories";
import { creditsLabel } from "@/lib/i18n/app";
import { useAppI18n } from "@/lib/i18n/app-client";
import { t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";
import { generateStoryAction, type GenerateStoryState } from "@/lib/stories/actions";
import { cn } from "@/lib/utils";

/**
 * Paid generations on one story. A story runs one generation at a time, so the
 * page shares a single action (and pending state) between all its "Generate" /
 * "Regenerate" dialogs: while one runs, the others are disabled.
 *
 * Request ids: a submission gets a fresh id unless it repeats an attempt whose
 * answer never arrived (dropped connection) — then it reuses that id, so the
 * server replays the earlier request instead of charging again. Any answer from
 * the server (success or error) retires the id, so every opening of a dialog
 * after that starts a new request. A "Try again" dialog (`fresh`) for a failed
 * generation the page shows always starts a new request when it opens: that
 * attempt is over (failed and refunded), so replaying it would only fail again.
 */

type GenerationResult = { key: string; state: GenerateStoryState };

type GenerationContextValue = {
  balance: number | null;
  blockedReason: string | null;
  /** How this user can get more credits (decided on the server). */
  creditPath: CreditTopUpPath;
  /** The brief's episode count as the page shows it (an outline's size and cost). */
  episodeCount: number;
  openKey: string | null;
  activeKey: string | null;
  /** When the running generation was submitted (ms since epoch). */
  startedAt: number;
  pending: boolean;
  result: GenerationResult | null;
  direction: string;
  setDirection: (value: string) => void;
  /** Opens one dialog (`dialogKey`); `direction` prefills a dialog opened afresh, `fresh` starts a new request. */
  openDialog: (dialogKey: string, options?: { direction?: string; fresh?: boolean }) => void;
  closeDialog: () => void;
  /** `key` is the generation (operation and target); `dialogKey` the dialog it was submitted from. */
  markSubmitted: (key: string, dialogKey: string) => void;
  formAction: (formData: FormData) => void;
};

const GenerationContext = createContext<GenerationContextValue | null>(null);
/** The story's id (static for the page); the dialogs send it in a hidden field. */
const StoryIdContext = createContext<string>("");
/**
 * The version this page shows as current ("" for none). Sent with every
 * generation: the server refuses (without charging) if the story changed since,
 * e.g. in another tab, so a stale page can't rewrite the wrong character or episode.
 */
const BaseVersionContext = createContext<string>("");

const initialState: GenerateStoryState = { status: "idle" };

function generationKey(operation: StoryOperation, target: number | null | undefined): string {
  return `${operation}:${target ?? ""}`;
}

type StoryGenerationProviderProps = {
  storyId: string;
  /** The story's current version as rendered, or null before the first generation. */
  baseVersionId: string | null;
  /** Current balance, or null when it couldn't be read (the server still checks). */
  balance: number | null;
  /** Why nothing can be generated right now (no AI provider, a generation running), or null. */
  blockedReason: string | null;
  /** How this user can get more credits right now (getCreditTopUpPath() on the server). */
  creditPath: CreditTopUpPath;
  /**
   * The brief's episode count as rendered (an outline's size and cost). Sent
   * with every generation: the server refuses an outline (without charging)
   * if the brief changed since, so the cost charged is the one shown.
   */
  episodeCount: number;
  children: React.ReactNode;
};

export function StoryGenerationProvider({
  storyId,
  baseVersionId,
  balance,
  blockedReason,
  creditPath,
  episodeCount,
  children,
}: StoryGenerationProviderProps) {
  const m = useAppI18n().m.stories.dialog;
  const router = useRouter();
  const [openKey, setOpenKey] = useState<string | null>(null);
  /** The latest open dialog, readable after an await (state in the closure would be stale). */
  const openKeyRef = useRef<string | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  /** The dialog the running generation was submitted from (several dialogs can start the same generation). */
  const submittedFromRef = useRef<string | null>(null);
  const [startedAt, setStartedAt] = useState(0);
  const [draft, setDraft] = useState({ key: "", direction: "" });
  const [result, setResult] = useState<GenerationResult | null>(null);
  const attempt = useRef<{ id: string; fingerprint: string } | null>(null);

  function setOpen(key: string | null) {
    openKeyRef.current = key;
    setOpenKey(key);
  }

  const [, formAction, pending] = useActionState(
    async (previous: GenerateStoryState, formData: FormData): Promise<GenerateStoryState> => {
      const operation = String(formData.get("operation") ?? "");
      const target = String(formData.get("target") ?? "");
      const key = `${operation}:${target}`;
      const fingerprint = `${key}\u0000${String(formData.get("direction") ?? "")}`;
      if (attempt.current?.fingerprint !== fingerprint) attempt.current = { id: newRequestId(), fingerprint };
      formData.set("requestId", attempt.current.id);

      let state: GenerateStoryState;
      try {
        state = await generateStoryAction(previous, formData);
      } catch {
        // The request may or may not have reached the server: keep the id so a retry replays it.
        state = { status: "error", message: m.connectionError };
        setResult({ key, state });
        if (openKeyRef.current === null || openKeyRef.current !== submittedFromRef.current) toast.error(m.connectionError);
        router.refresh();
        return state;
      }

      // The server answered: the next submission is a new request.
      attempt.current = null;
      const submittedFromOpen = openKeyRef.current !== null && openKeyRef.current === submittedFromRef.current;
      if (state.status === "success") {
        setResult(null);
        setDraft({ key: "", direction: "" });
        if (submittedFromOpen) setOpen(null);
        toast.success(state.message ?? m.generated);
      } else {
        setResult({ key, state });
        // Closed while it ran: tell the user anyway.
        if (!submittedFromOpen) toast.error(state.message ?? m.fallbackError);
      }
      // Credits and versions changed (or a generation is already running): show them.
      router.refresh();
      return state;
    },
    initialState,
  );

  const value: GenerationContextValue = {
    balance,
    blockedReason,
    creditPath,
    episodeCount,
    openKey,
    activeKey,
    startedAt,
    pending,
    result,
    direction: draft.direction,
    setDirection: (direction) => setDraft((current) => ({ ...current, direction })),
    openDialog: (dialogKey, options = {}) => {
      setOpen(dialogKey);
      // Each dialog keeps its own unsent direction; switching dialogs starts empty (or prefilled).
      if (draft.key !== dialogKey) setDraft({ key: dialogKey, direction: options.direction ?? "" });
      // A retry of a finished (failed) attempt is a new request, never a replay of it.
      if (options.fresh && !pending) attempt.current = null;
      // A previous answer is stale once a dialog is reopened (unless its generation is still running).
      if (!(pending && submittedFromRef.current === dialogKey)) setResult(null);
    },
    closeDialog: () => setOpen(null),
    markSubmitted: (key, dialogKey) => {
      submittedFromRef.current = dialogKey;
      setActiveKey(key);
      setStartedAt(Date.now());
      setResult(null);
    },
    formAction,
  };

  return (
    <GenerationContext value={value}>
      <StoryIdContext value={storyId}>
        <BaseVersionContext value={baseVersionId ?? ""}>{children}</BaseVersionContext>
      </StoryIdContext>
    </GenerationContext>
  );
}

function useGeneration(): GenerationContextValue & { storyId: string; baseVersionId: string } {
  const context = use(GenerationContext);
  const storyId = use(StoryIdContext);
  const baseVersionId = use(BaseVersionContext);
  if (!context) throw new Error("GenerateDialog must be used inside StoryGenerationProvider.");
  return { ...context, storyId, baseVersionId };
}

type GenerateDialogProps = {
  operation: StoryOperation;
  /** Character index (0-based) or episode number. */
  target?: number;
  /** Server-decided cost (display only — the server charges). */
  cost: number;
  /** Dialog heading, e.g. "Regenerate episode 4?". */
  title: string;
  /** What will happen, in plain words. */
  description: string;
  /** Visible trigger text, e.g. "Regenerate"; the cost is appended. */
  triggerLabel: string;
  /** What the trigger applies to, for its accessible name (e.g. the character's name). */
  triggerContext?: string;
  /** Confirm button text, e.g. "Regenerate episode"; the cost is appended. */
  confirmLabel: string;
  directionPlaceholder?: string;
  variant?: "default" | "outline" | "ghost" | "secondary";
  size?: "default" | "sm";
  className?: string;
  /**
   * Names a second dialog for the same operation and target (e.g. "retry"),
   * so it opens on its own; both show the generation while it runs.
   */
  instance?: string;
  /** Prefills the direction when the dialog opens afresh (e.g. a failed attempt's). */
  initialDirection?: string | null;
  /** Every opening starts a new request (see the request-id note above). */
  fresh?: boolean;
  /** "retry" shows a retry icon on the trigger instead of the sparkles. */
  icon?: "sparkles" | "retry";
};

export function GenerateDialog({
  operation,
  target,
  cost,
  title,
  description,
  triggerLabel,
  triggerContext,
  confirmLabel,
  directionPlaceholder,
  variant = "outline",
  size = "default",
  className,
  instance,
  initialDirection,
  fresh = false,
  icon = "sparkles",
}: GenerateDialogProps) {
  const i18n = useAppI18n();
  const m = i18n.m.stories.dialog;
  const generation = useGeneration();
  const key = generationKey(operation, target);
  const dialogKey = instance ? `${instance}|${key}` : key;
  const running = generation.pending && generation.activeKey === key;
  const otherRunning = generation.pending && generation.activeKey !== key;
  const open = generation.openKey === dialogKey;
  const insufficient = generation.balance !== null && generation.balance < cost;
  const ownResult = generation.result?.key === key ? generation.result.state : null;
  const errorMessage = !running && ownResult?.status === "error" ? ownResult : null;
  const directionErrors = errorMessage?.fieldErrors?.direction;
  const fieldPrefix = `generate-${instance ? `${instance}-` : ""}${operation}-${target ?? "all"}`;
  const TriggerIcon = icon === "retry" ? RotateCcw : Sparkles;
  const messageRef = useRef<HTMLDivElement>(null);

  // Bring a new error into view and focus for keyboard and screen-reader users.
  useEffect(() => {
    if (errorMessage && !directionErrors) messageRef.current?.focus();
  }, [errorMessage, directionErrors]);

  const triggerDisabled = !running && (generation.blockedReason !== null || otherRunning);
  const submitDisabled = generation.pending || insufficient || generation.blockedReason !== null;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) =>
        next
          ? generation.openDialog(dialogKey, { direction: initialDirection ?? undefined, fresh })
          : generation.closeDialog()
      }
    >
      <DialogTrigger asChild>
        <Button
          variant={variant}
          className={cn(
            size === "sm" ? "h-11 px-3 lg:h-7 lg:px-2.5 lg:text-[0.8rem]" : "h-11 px-4 lg:h-8 lg:px-2.5",
            className,
          )}
          disabled={triggerDisabled}
          aria-disabled={triggerDisabled}
          // The visible text plus what it applies to (e.g. the character's name).
          aria-label={
            running
              ? triggerContext
                ? t(m.generatingContext, { context: triggerContext })
                : m.generating
              : triggerContext
                ? t(m.withContextAndCost, { label: triggerLabel, context: triggerContext, cost: creditsLabel(cost, i18n) })
                : t(m.withCost, { label: triggerLabel, cost: creditsLabel(cost, i18n) })
          }
        >
          {running ? (
            <>
              <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {m.generating}
            </>
          ) : (
            <>
              <TriggerIcon aria-hidden="true" />
              {triggerLabel}
              <span className="font-normal opacity-80">· {creditsLabel(cost, i18n)}</span>
            </>
          )}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <form
          action={generation.formAction}
          onSubmit={(event) => {
            if (submitDisabled) {
              event.preventDefault();
              return;
            }
            generation.markSubmitted(key, dialogKey);
          }}
          className="space-y-5"
          noValidate
          aria-busy={running}
        >
          <input type="hidden" name="storyId" value={generation.storyId} />
          <input type="hidden" name="baseVersionId" value={generation.baseVersionId} />
          <input type="hidden" name="operation" value={operation} />
          <input type="hidden" name="target" value={target ?? ""} />
          <input type="hidden" name="shownEpisodeCount" value={generation.episodeCount} />

          <div className="space-y-2">
            <Label htmlFor={`${fieldPrefix}-direction`}>
              {rich(m.direction, { o: (text) => <span className="font-normal text-muted-foreground">{text}</span> })}
            </Label>
            <p id={`${fieldPrefix}-direction-hint`} className="text-xs text-muted-foreground">
              {m.directionHint}
            </p>
            <Textarea
              id={`${fieldPrefix}-direction`}
              name="direction"
              rows={3}
              maxLength={STORY_LIMITS.directionMax}
              placeholder={directionPlaceholder ?? i18n.m.stories.directionPlaceholders.default}
              value={generation.direction}
              onChange={(event) => generation.setDirection(event.target.value)}
              disabled={running}
              className="min-h-20 resize-y leading-relaxed"
              aria-invalid={directionErrors?.length ? true : undefined}
              aria-describedby={[
                directionErrors?.length ? `${fieldPrefix}-direction-error` : null,
                `${fieldPrefix}-direction-hint`,
                `${fieldPrefix}-direction-count`,
              ]
                .filter(Boolean)
                .join(" ")}
            />
            <FieldError id={`${fieldPrefix}-direction-error`} errors={directionErrors} />
            <p id={`${fieldPrefix}-direction-count`} className="text-xs text-muted-foreground tabular-nums">
              {t(m.directionCount, { count: generation.direction.length, max: STORY_LIMITS.directionMax })}
            </p>
          </div>

          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Coins className="size-4 shrink-0" aria-hidden="true" />
            <span>
              {rich(
                m.cost,
                { b: (text) => <span className="font-medium text-foreground">{text}</span> },
                { cost: creditsLabel(cost, i18n) },
              )}
              {" · "}
              {generation.balance === null
                ? m.balanceUnavailable
                : rich(
                    m.balance,
                    {
                      b: (text) => (
                        <span className={cn("font-medium text-foreground", insufficient && "text-destructive")}>{text}</span>
                      ),
                    },
                    { balance: creditsLabel(generation.balance, i18n) },
                  )}
            </span>
          </p>

          {insufficient ? (
            <InsufficientCreditsAlert
              id={`${fieldPrefix}-blocked`}
              cost={cost}
              balance={generation.balance ?? 0}
              creditPath={generation.creditPath}
            />
          ) : generation.blockedReason ? (
            <Alert id={`${fieldPrefix}-blocked`} role="status">
              <CircleAlert />
              <AlertDescription>{generation.blockedReason}</AlertDescription>
            </Alert>
          ) : null}

          {errorMessage?.message ? (
            <div ref={messageRef} tabIndex={-1} className="rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
              <Alert variant="destructive">
                <CircleAlert />
                <AlertDescription>{errorMessage.message}</AlertDescription>
              </Alert>
            </div>
          ) : null}

          <div role="status" aria-live="polite">
            {running ? (
              <div className="rounded-lg border bg-muted/40 p-3 text-sm">
                <p className="font-medium">{m.runningTitle}</p>
                <p className="mt-1 text-muted-foreground">{m.runningBody}</p>
                <Elapsed since={generation.startedAt} />
              </div>
            ) : null}
          </div>

          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5">
                {running ? m.close : m.cancel}
              </Button>
            </DialogClose>
            <Button
              type="submit"
              className="h-11 px-4 lg:h-8 lg:px-2.5"
              disabled={submitDisabled}
              aria-disabled={submitDisabled}
              aria-describedby={insufficient || generation.blockedReason ? `${fieldPrefix}-blocked` : undefined}
            >
              {running ? (
                <>
                  <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  {m.generating}
                </>
              ) : (
                t(m.withCost, { label: confirmLabel, cost: creditsLabel(cost, i18n) })
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The cost is more than the balance: says by how much, then how to get more credits (server-decided). */
export function InsufficientCreditsAlert({
  id,
  cost,
  balance,
  creditPath,
}: {
  id: string;
  cost: number;
  balance: number;
  creditPath: CreditTopUpPath;
}) {
  const i18n = useAppI18n();
  const m = i18n.m.stories.dialog;
  return (
    <Alert id={id} role="status">
      <TriangleAlert />
      <AlertTitle>{m.insufficientTitle}</AlertTitle>
      <AlertDescription>
        <p>
          {rich(
            m.insufficientBody,
            { hint: () => <CreditTopUpHint path={creditPath} i18n={i18n} /> },
            { cost: creditsLabel(cost, i18n), balance: creditsLabel(balance, i18n) },
          )}
        </p>
      </AlertDescription>
    </Alert>
  );
}

/** Time since the generation started (decorative; the status text carries the meaning). */
function Elapsed({ since }: { since: number }) {
  const m = useAppI18n().m.stories.dialog;
  const [now, setNow] = useState(since);

  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  const minutes = Math.floor(seconds / 60);
  return (
    <p className="mt-2 text-xs text-muted-foreground tabular-nums" aria-hidden="true">
      {t(m.elapsed, { time: `${minutes}:${String(seconds % 60).padStart(2, "0")}` })}
    </p>
  );
}
