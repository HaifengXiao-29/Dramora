"use client";

import { CircleAlert, Coins, Loader2, Sparkles } from "lucide-react";
import { useEffect, useRef } from "react";

import { joined } from "@/components/media/labels";
import { castDialogTitle, draftAllLabel, lookDraftGate } from "@/components/media/look-labels";
import { useLookRun, type LookRequest } from "@/components/media/look-run";
import { InsufficientCreditsAlert } from "@/components/stories/generate-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import { VISUAL_BIBLE_LIMITS } from "@/lib/config/visual-bible";
import { creditsLabel } from "@/lib/i18n/app";
import { useAppI18n } from "@/lib/i18n/app-client";
import { t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";
import { cn } from "@/lib/utils";

/**
 * The paid "draft with AI" dialogs of the story page's cast (review item
 * R-15, phase 1): the whole cast's looks (the section's button) and one
 * character's (each card's), sharing LookRunProvider's single running
 * draft. Every trigger states its price; the dialog repeats it with the
 * balance and, when the balance is below it, the server-decided way to get
 * more credits. A trigger is disabled with its reason when no draft can
 * start (no AI provider, a story generation or another draft running).
 */

type DraftDialogProps = {
  /** The dialog's key in the provider (one per button). */
  dialogKey: string;
  request: LookRequest | ((direction: string) => LookRequest);
  cost: number;
  title: string;
  description: string;
  /** What the dialog says before the cost (each a sentence). */
  points?: readonly string[];
  triggerLabel: string;
  /** For screen readers after the trigger's label (e.g. " for Mara"). */
  triggerSr?: string;
  confirmLabel: string;
  /** The redraft's optional direction (its placeholder), or none. */
  directionPlaceholder?: string;
  idPrefix: string;
  variant?: "default" | "outline";
  className?: string;
};

function DraftDialog({
  dialogKey,
  request,
  cost,
  title,
  description,
  points = [],
  triggerLabel,
  triggerSr,
  confirmLabel,
  directionPlaceholder,
  idPrefix,
  variant = "outline",
  className,
}: DraftDialogProps) {
  const i18n = useAppI18n();
  const m = i18n.m.media.looks;
  const dialog = i18n.m.stories.dialog;
  const run = useLookRun();
  const running = run.pending && run.activeKey === dialogKey;
  const gate = lookDraftGate(
    { blockedReason: run.blockedReason, processing: run.processing, runningHere: run.pending && !running, balance: run.balance, cost },
    i18n,
  );
  const open = run.openKey === dialogKey;
  const errorMessage = running ? "" : run.errorFor(dialogKey);
  const direction = run.direction(dialogKey);
  const triggerDisabled = !running && gate.reason !== null;
  const submitDisabled = run.pending || gate.reason !== null || gate.insufficient;
  const messageRef = useRef<HTMLDivElement>(null);

  // Bring a new error into view and focus for keyboard and screen-reader users.
  useEffect(() => {
    if (errorMessage) messageRef.current?.focus();
  }, [errorMessage]);

  return (
    <div className="space-y-2">
      <Dialog open={open} onOpenChange={(next) => (next ? run.openDialog(dialogKey) : run.closeDialog())}>
        <DialogTrigger asChild>
          <Button
            variant={variant}
            // Wraps instead of overflowing a card on narrow screens.
            className={cn("h-auto min-h-11 max-w-full whitespace-normal px-4 py-2 lg:min-h-8 lg:px-2.5 lg:py-1", className)}
            disabled={triggerDisabled}
            aria-disabled={triggerDisabled}
            aria-describedby={triggerDisabled ? `${idPrefix}-blocked` : undefined}
          >
            {/* The visible label starts the accessible name (WCAG 2.5.3). */}
            {running ? (
              <>
                <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                {m.drafting}
                {triggerSr ? <span className="sr-only">{triggerSr}</span> : null}
              </>
            ) : (
              <>
                <Sparkles aria-hidden="true" />
                {triggerLabel}
                {triggerSr ? <span className="sr-only">{triggerSr}</span> : null}
                <span className="font-normal opacity-80"> · {creditsLabel(cost, i18n)}</span>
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
            onSubmit={(event) => {
              event.preventDefault();
              if (submitDisabled) return;
              run.start(dialogKey, typeof request === "function" ? request(direction) : request);
            }}
            className="space-y-5"
            noValidate
            aria-busy={running}
          >
            {points.length > 0 ? (
              <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                {points.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
            ) : null}

            {directionPlaceholder !== undefined ? (
              <div className="space-y-2">
                <Label htmlFor={`${idPrefix}-direction`}>
                  {rich(m.characterDialog.direction, { o: (text) => <span className="font-normal text-muted-foreground">{text}</span> })}
                </Label>
                <p id={`${idPrefix}-direction-hint`} className="text-xs text-muted-foreground">
                  {m.characterDialog.directionHint}
                </p>
                <Textarea
                  id={`${idPrefix}-direction`}
                  name="direction"
                  rows={3}
                  maxLength={VISUAL_BIBLE_LIMITS.directionMax}
                  placeholder={directionPlaceholder}
                  value={direction}
                  onChange={(event) => run.setDirection(dialogKey, event.target.value)}
                  disabled={running}
                  className="min-h-20 resize-y leading-relaxed"
                  aria-describedby={`${idPrefix}-direction-hint ${idPrefix}-direction-count`}
                />
                <p id={`${idPrefix}-direction-count`} className="text-xs text-muted-foreground tabular-nums">
                  {t(i18n.m.media.shared.characterCount, { count: direction.length, max: VISUAL_BIBLE_LIMITS.directionMax })}
                </p>
              </div>
            ) : null}

            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Coins className="size-4 shrink-0" aria-hidden="true" />
              <span>
                {rich(dialog.cost, { b: (text) => <span className="font-medium text-foreground">{text}</span> }, { cost: creditsLabel(cost, i18n) })}
                {" · "}
                {run.balance === null
                  ? dialog.balanceUnavailable
                  : rich(
                      dialog.balance,
                      { b: (text) => <span className={cn("font-medium text-foreground", gate.insufficient && "text-destructive")}>{text}</span> },
                      { balance: creditsLabel(run.balance, i18n) },
                    )}
              </span>
            </p>

            {gate.insufficient ? (
              <InsufficientCreditsAlert id={`${idPrefix}-submit-blocked`} cost={cost} balance={run.balance ?? 0} creditPath={run.creditPath} />
            ) : gate.reason && !running ? (
              <Alert id={`${idPrefix}-submit-blocked`} role="status">
                <CircleAlert />
                <AlertDescription>{gate.reason}</AlertDescription>
              </Alert>
            ) : null}

            {errorMessage ? (
              <div ref={messageRef} tabIndex={-1} className="rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                <Alert variant="destructive">
                  <CircleAlert />
                  <AlertDescription>{errorMessage}</AlertDescription>
                </Alert>
              </div>
            ) : null}

            <div role="status" aria-live="polite">
              {running ? (
                <div className="rounded-lg border bg-muted/40 p-3 text-sm">
                  <p className="font-medium">{m.runningTitle}</p>
                  <p className="mt-1 text-muted-foreground">{m.runningBody}</p>
                </div>
              ) : null}
            </div>

            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5">
                  {running ? dialog.close : dialog.cancel}
                </Button>
              </DialogClose>
              <Button
                type="submit"
                className="h-11 px-4 lg:h-8 lg:px-2.5"
                disabled={submitDisabled}
                aria-disabled={submitDisabled}
                aria-describedby={gate.insufficient || (gate.reason && !running) ? `${idPrefix}-submit-blocked` : undefined}
              >
                {running ? (
                  <>
                    <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                    {m.drafting}
                  </>
                ) : (
                  t(dialog.withCost, { label: confirmLabel, cost: creditsLabel(cost, i18n) })
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {triggerDisabled ? (
        <p id={`${idPrefix}-blocked`} className="text-sm text-muted-foreground">
          {gate.reason}
        </p>
      ) : null}
    </div>
  );
}

/** The section's "Draft looks for all N characters · 10 credits". */
export function CastLooksDialog({ count }: { /** Characters in the current bible. */ count: number }) {
  const i18n = useAppI18n();
  const m = i18n.m.media.looks;
  const run = useLookRun();
  return (
    <DraftDialog
      dialogKey="cast"
      request={{ kind: "cast_looks" }}
      cost={run.costs.cast}
      title={castDialogTitle(count, i18n)}
      description={m.castDialog.description}
      points={[m.castDialog.saved, m.castDialog.review, m.castDialog.minors]}
      triggerLabel={draftAllLabel(count, i18n)}
      confirmLabel={m.castDialog.confirm}
      idPrefix="look-cast"
      variant="default"
      className="w-full sm:w-auto"
    />
  );
}

/** A card's "Draft with AI · 3 credits" (or "Redraft with AI" once it has a suggestion), with an optional direction. */
export function CharacterLookDialog({
  name,
  redraft,
  idPrefix,
}: {
  /** The character's name in the story's current bible (how the server finds it). */
  name: string;
  /** The character already has a suggestion. */
  redraft: boolean;
  /** The card's unique id prefix. */
  idPrefix: string;
}) {
  const i18n = useAppI18n();
  const m = i18n.m.media.looks;
  const run = useLookRun();
  const copy = m.characterDialog;
  return (
    <DraftDialog
      dialogKey={`character:${name}`}
      request={(direction) => ({ kind: "character_look", name, direction })}
      cost={run.costs.character}
      title={t(redraft ? copy.redraftTitle : copy.draftTitle, { name })}
      description={t(copy.description, { name })}
      triggerLabel={redraft ? m.redraftOne : m.draftOne}
      triggerSr={joined("", t(i18n.m.media.shared.srFor, { label: name }), i18n)}
      confirmLabel={redraft ? copy.redraftConfirm : copy.draftConfirm}
      directionPlaceholder={copy.directionPlaceholder}
      idPrefix={`${idPrefix}-look`}
    />
  );
}
