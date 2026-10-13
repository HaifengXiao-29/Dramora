"use client";

import { CircleAlert, Coins, Loader2, Sparkles, TriangleAlert } from "lucide-react";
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
import { EPISODE_LIMITS, type EpisodeOperation } from "@/lib/config/episodes";
import { generateEpisodeAction, type GenerateEpisodeState } from "@/lib/episodes/actions";
import { creditsLabel } from "@/lib/i18n/app";
import { useAppI18n } from "@/lib/i18n/app-client";
import { formatNumber, t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";
import { cn } from "@/lib/utils";

/**
 * Paid script changes of one episode (write / rewrite the script, regenerate a
 * scene or its dialogue, try a failed change again). An episode runs one
 * script change at a time, so the page shares a single action (and pending
 * state) between all its dialogs: while one runs, the others — and the script
 * editor — are disabled.
 *
 * Request ids: a submission gets a fresh id unless it repeats an attempt whose
 * answer never arrived (dropped connection) — then it reuses that id, so the
 * server replays the earlier request instead of charging again. Any answer from
 * the server (success or error) retires the id, so every opening of a dialog
 * after that starts a new request.
 */

type GenerationResult = { key: string; state: GenerateEpisodeState };

type EpisodeGenerationContextValue = {
  balance: number | null;
  /** How this user can get more credits (decided on the server). */
  creditPath: CreditTopUpPath;
  blockedReason: string | null;
  openKey: string | null;
  activeKey: string | null;
  /** When the running change was submitted (ms since epoch). */
  startedAt: number;
  pending: boolean;
  result: GenerationResult | null;
  direction: string;
  setDirection: (value: string) => void;
  /** Opens a dialog; a dialog opened afresh starts with `initialDirection` (default empty). */
  openDialog: (key: string, initialDirection?: string) => void;
  closeDialog: () => void;
  markSubmitted: (key: string) => void;
  formAction: (formData: FormData) => void;
};

type EpisodeIdentity = {
  storyId: string;
  episodeNumber: number;
  /**
   * The version this page shows as current ("" for none). Sent with every
   * change: the server refuses (without charging) if the episode changed since,
   * e.g. in another tab, so a stale page can't rewrite the wrong scene.
   */
  baseVersionId: string;
};

const EpisodeGenerationContext = createContext<EpisodeGenerationContextValue | null>(null);
/** Static for the page; the dialogs send it in hidden fields. */
const EpisodeIdentityContext = createContext<EpisodeIdentity>({ storyId: "", episodeNumber: 0, baseVersionId: "" });

const initialState: GenerateEpisodeState = { status: "idle" };

/** A dialog's key: its operation and target, unless it names its own (e.g. a retry of a failed change). */
function generationKey(operation: EpisodeOperation, target: number | null | undefined): string {
  return `${operation}:${target ?? ""}`;
}

type EpisodeGenerationProviderProps = {
  storyId: string;
  episodeNumber: number;
  /** The episode's current version as rendered, or null before its first script. */
  baseVersionId: string | null;
  /** Current balance, or null when it couldn't be read (the server still checks). */
  balance: number | null;
  /** How this user can get more credits (lib/billing/credit-path.server.ts), for "not enough credits" messages. */
  creditPath: CreditTopUpPath;
  /** Why nothing can be generated right now (no AI provider, a change running), or null. */
  blockedReason: string | null;
  children: React.ReactNode;
};

export function EpisodeGenerationProvider({
  storyId,
  episodeNumber,
  baseVersionId,
  balance,
  creditPath,
  blockedReason,
  children,
}: EpisodeGenerationProviderProps) {
  const router = useRouter();
  const { m } = useAppI18n();
  const copy = m.episodes.dialog;
  const [openKey, setOpenKey] = useState<string | null>(null);
  /** The latest open dialog, readable after an await (state in the closure would be stale). */
  const openKeyRef = useRef<string | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [startedAt, setStartedAt] = useState(0);
  const [draft, setDraft] = useState({ key: "", direction: "" });
  const [result, setResult] = useState<GenerationResult | null>(null);
  const attempt = useRef<{ id: string; fingerprint: string } | null>(null);
  /** The dialog that submitted the running change (set on submit, before the action runs). */
  const submittedKey = useRef<string | null>(null);

  function setOpen(key: string | null) {
    openKeyRef.current = key;
    setOpenKey(key);
  }

  const [, formAction, pending] = useActionState(
    async (previous: GenerateEpisodeState, formData: FormData): Promise<GenerateEpisodeState> => {
      const operation = String(formData.get("operation") ?? "");
      const target = String(formData.get("target") ?? "");
      const key = submittedKey.current ?? `${operation}:${target}`;
      // Per dialog: a retry dialog's submission is a new request, even with the failed attempt's direction.
      const fingerprint = `${key}\u0000${operation}:${target}\u0000${String(formData.get("direction") ?? "")}`;
      if (attempt.current?.fingerprint !== fingerprint) attempt.current = { id: newRequestId(), fingerprint };
      formData.set("requestId", attempt.current.id);

      let state: GenerateEpisodeState;
      try {
        state = await generateEpisodeAction(previous, formData);
      } catch {
        // The request may or may not have reached the server: keep the id so a retry replays it.
        state = { status: "error", message: copy.connectionError };
        setResult({ key, state });
        if (openKeyRef.current !== key) toast.error(copy.connectionError);
        router.refresh();
        return state;
      }

      // The server answered: the next submission is a new request.
      attempt.current = null;
      if (state.status === "success") {
        setResult(null);
        setDraft({ key: "", direction: "" });
        if (openKeyRef.current === key) setOpen(null);
        toast.success(state.message ?? copy.success);
      } else {
        setResult({ key, state });
        // Closed while it ran: tell the user anyway.
        if (openKeyRef.current !== key) toast.error(state.message ?? copy.fallbackError);
      }
      // Credits and versions changed (or a change is already running): show them.
      router.refresh();
      return state;
    },
    initialState,
  );

  const value: EpisodeGenerationContextValue = {
    balance,
    creditPath,
    blockedReason,
    openKey,
    activeKey,
    startedAt,
    pending,
    result,
    direction: draft.direction,
    setDirection: (direction) => setDraft((current) => ({ ...current, direction })),
    openDialog: (key, initialDirection = "") => {
      setOpen(key);
      // Each dialog keeps its own unsent direction; switching dialogs starts afresh.
      if (draft.key !== key) setDraft({ key, direction: initialDirection });
      // A previous answer for this dialog is stale once it's reopened (unless it's still running).
      if (!(pending && activeKey === key)) setResult(null);
    },
    closeDialog: () => setOpen(null),
    markSubmitted: (key) => {
      submittedKey.current = key;
      setActiveKey(key);
      setStartedAt(Date.now());
      setResult(null);
    },
    formAction,
  };

  return (
    <EpisodeGenerationContext value={value}>
      <EpisodeIdentityContext value={{ storyId, episodeNumber, baseVersionId: baseVersionId ?? "" }}>
        {children}
      </EpisodeIdentityContext>
    </EpisodeGenerationContext>
  );
}

function useEpisodeGeneration(): EpisodeGenerationContextValue & EpisodeIdentity {
  const context = use(EpisodeGenerationContext);
  const identity = use(EpisodeIdentityContext);
  if (!context) throw new Error("GenerateEpisodeDialog must be used inside EpisodeGenerationProvider.");
  return { ...context, ...identity };
}

/** True while a script change submitted from this page is running (the editor waits for it). */
export function useEpisodeGenerationPending(): boolean {
  return use(EpisodeGenerationContext)?.pending ?? false;
}

type GenerateEpisodeDialogProps = {
  operation: EpisodeOperation;
  /** Scene number (for "scene" and "dialogue"). */
  target?: number;
  /**
   * Identifies this dialog when another one has the same operation and target
   * (e.g. "Try again" on a failed change next to the scene's own button).
   */
  dialogKey?: string;
  /** The direction a freshly opened dialog starts with (e.g. the failed attempt's). */
  initialDirection?: string;
  /** Server-decided cost (display only — the server charges). */
  cost: number;
  /** Dialog heading, e.g. "Regenerate scene 4?". */
  title: string;
  /** What will happen, in plain words. */
  description: string;
  /** What the result includes, listed in the dialog. */
  includes?: readonly string[];
  /** A caution shown above the direction field (e.g. text edits won't carry over). */
  warning?: React.ReactNode;
  /** Visible trigger text, e.g. "Regenerate"; the cost is appended. */
  triggerLabel: string;
  /** What the trigger applies to, for its accessible name (e.g. "scene 4"; in the page's language). */
  triggerContext?: string;
  /** Confirm button text, e.g. "Regenerate scene"; the cost is appended. */
  confirmLabel: string;
  /** The direction field's example (default: a general one). */
  directionPlaceholder?: string;
  /** Why this particular change isn't possible (beyond the page-wide reasons), or null. */
  disabledReason?: string | null;
  /** Id of the text next to the trigger that explains why it's disabled (aria-describedby). */
  describedBy?: string;
  variant?: "default" | "outline" | "ghost" | "secondary";
  size?: "default" | "sm";
  className?: string;
};

export function GenerateEpisodeDialog({
  operation,
  target,
  dialogKey,
  initialDirection,
  cost,
  title,
  description,
  includes,
  warning,
  triggerLabel,
  triggerContext,
  confirmLabel,
  directionPlaceholder,
  disabledReason = null,
  describedBy,
  variant = "outline",
  size = "default",
  className,
}: GenerateEpisodeDialogProps) {
  const generation = useEpisodeGeneration();
  const i18n = useAppI18n();
  const copy = i18n.m.episodes.dialog;
  const costs = i18n.m.episodes.cost;
  const costLabel = creditsLabel(cost, i18n);
  const key = dialogKey ?? generationKey(operation, target);
  const running = generation.pending && generation.activeKey === key;
  const otherRunning = generation.pending && generation.activeKey !== key;
  const open = generation.openKey === key;
  const insufficient = generation.balance !== null && generation.balance < cost;
  const blockedReason = generation.blockedReason ?? disabledReason;
  const ownResult = generation.result?.key === key ? generation.result.state : null;
  const errorMessage = !running && ownResult?.status === "error" ? ownResult : null;
  const directionErrors = errorMessage?.fieldErrors?.direction;
  const fieldPrefix = dialogKey
    ? `generate-${dialogKey.replace(/[^a-z0-9]+/gi, "-")}`
    : `generate-${operation}-${target ?? "all"}`;
  const messageRef = useRef<HTMLDivElement>(null);

  // Bring a new error into view and focus for keyboard and screen-reader users.
  useEffect(() => {
    if (errorMessage && !directionErrors) messageRef.current?.focus();
  }, [errorMessage, directionErrors]);

  // Not enough credits or not possible here: the page says why next to the controls.
  const triggerDisabled = !running && (blockedReason !== null || otherRunning || insufficient);
  const submitDisabled = generation.pending || insufficient || blockedReason !== null;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? generation.openDialog(key, initialDirection) : generation.closeDialog())}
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
          aria-describedby={describedBy}
          // The visible text plus what it applies to (e.g. the scene).
          aria-label={
            running
              ? triggerContext
                ? t(copy.writingWithContext, { context: triggerContext })
                : copy.writing
              : t(triggerContext ? copy.triggerLabelWithContext : copy.triggerLabel, {
                  label: triggerLabel,
                  context: triggerContext ?? "",
                  cost: costLabel,
                })
          }
        >
          {running ? (
            <>
              <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {copy.writing}
            </>
          ) : (
            <>
              <Sparkles aria-hidden="true" />
              {triggerLabel}
              <span className="font-normal opacity-80">· {costLabel}</span>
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
            generation.markSubmitted(key);
          }}
          className="space-y-5"
          noValidate
          aria-busy={running}
        >
          <input type="hidden" name="storyId" value={generation.storyId} />
          <input type="hidden" name="episodeNumber" value={generation.episodeNumber} />
          <input type="hidden" name="baseVersionId" value={generation.baseVersionId} />
          <input type="hidden" name="operation" value={operation} />
          <input type="hidden" name="target" value={target ?? ""} />

          {includes?.length ? (
            <div className="rounded-lg border bg-muted/40 p-3 text-sm">
              <p className="font-medium">{copy.includes}</p>
              <ul className="mt-1.5 list-disc space-y-1 pl-5 text-muted-foreground">
                {includes.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {warning ? (
            <Alert role="note">
              <TriangleAlert />
              <AlertDescription>{warning}</AlertDescription>
            </Alert>
          ) : null}

          <div className="space-y-2">
            <Label htmlFor={`${fieldPrefix}-direction`}>
              {rich(copy.direction, {
                optional: (text) => <span className="font-normal text-muted-foreground">{text}</span>,
              })}
            </Label>
            <p id={`${fieldPrefix}-direction-hint`} className="text-xs text-muted-foreground">
              {copy.directionHint}
            </p>
            <Textarea
              id={`${fieldPrefix}-direction`}
              name="direction"
              rows={3}
              maxLength={EPISODE_LIMITS.directionMax}
              placeholder={directionPlaceholder ?? copy.defaultPlaceholder}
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
              {t(copy.count, {
                count: formatNumber(generation.direction.length, i18n.locale),
                max: formatNumber(EPISODE_LIMITS.directionMax, i18n.locale),
              })}
            </p>
          </div>

          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Coins className="size-4 shrink-0" aria-hidden="true" />
            <span>
              {rich(costs.cost, { amount: (text) => <span className="font-medium text-foreground">{text}</span> }, { amount: costLabel })}
              {" · "}
              {generation.balance === null
                ? costs.balanceUnavailable
                : rich(
                    costs.youHave,
                    {
                      amount: (text) => (
                        <span className={cn("font-medium text-foreground", insufficient && "text-destructive")}>{text}</span>
                      ),
                    },
                    { amount: creditsLabel(generation.balance, i18n) },
                  )}
            </span>
          </p>

          {insufficient ? (
            <Alert id={`${fieldPrefix}-blocked`} role="status">
              <TriangleAlert />
              <AlertTitle>{copy.notEnoughCredits}</AlertTitle>
              <AlertDescription>
                <p>
                  {rich(
                    copy.insufficient,
                    { hint: () => <CreditTopUpHint path={generation.creditPath} i18n={i18n} /> },
                    { cost: costLabel, balance: creditsLabel(generation.balance ?? 0, i18n) },
                  )}
                </p>
              </AlertDescription>
            </Alert>
          ) : blockedReason ? (
            <Alert id={`${fieldPrefix}-blocked`} role="status">
              <CircleAlert />
              <AlertDescription>{blockedReason}</AlertDescription>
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
                <p className="font-medium">{copy.runningTitle}</p>
                <p className="mt-1 text-muted-foreground">{copy.runningDescription}</p>
                <Elapsed since={generation.startedAt} />
              </div>
            ) : null}
          </div>

          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5">
                {running ? copy.close : copy.cancel}
              </Button>
            </DialogClose>
            <Button
              type="submit"
              className="h-11 px-4 lg:h-8 lg:px-2.5"
              disabled={submitDisabled}
              aria-disabled={submitDisabled}
              aria-describedby={insufficient || blockedReason ? `${fieldPrefix}-blocked` : undefined}
            >
              {running ? (
                <>
                  <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  {copy.writing}
                </>
              ) : (
                t(copy.confirm, { label: confirmLabel, cost: costLabel })
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Time since the change started (decorative; the status text carries the meaning). */
function Elapsed({ since }: { since: number }) {
  const { m } = useAppI18n();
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
      {t(m.episodes.dialog.elapsed, { time: `${minutes}:${String(seconds % 60).padStart(2, "0")}` })}
    </p>
  );
}
