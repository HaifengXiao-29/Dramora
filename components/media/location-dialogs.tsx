"use client";

import { CircleAlert, Coins, GitMerge, Loader2, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { joined, quotedName } from "@/components/media/labels";
import { extractDialogCopy, extractLabel, locationExtractGate, mergeTargets } from "@/components/media/location-labels";
import { useLocationRun } from "@/components/media/location-run";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { creditsLabel } from "@/lib/i18n/app";
import { useAppI18n } from "@/lib/i18n/app-client";
import { plural, t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";
import { cn } from "@/lib/utils";
import type { LocationSceneSummary } from "@/lib/visual-bible/types";

/**
 * The Locations subsection's dialogs (review item R-15, phase 2): the paid
 * extraction (its price on the trigger and again with the balance in the
 * dialog; below the cost, the server-decided way to get more credits), and
 * the free merge and removal of one location, each confirmed in a dialog
 * that says what happens to its scenes. Focus stays inside an open dialog
 * (Radix) and returns to its trigger when it closes.
 */

export function ExtractLocationsDialog({
  summary,
  locationCount,
  runningHere,
}: {
  summary: LocationSceneSummary;
  /** Locations the story has (a later extraction reuses them). */
  locationCount: number;
  /** A look draft started in this tab is running (this tab's actions run one at a time). */
  runningHere: boolean;
}) {
  const i18n = useAppI18n();
  const m = i18n.m.media.locations;
  const dialog = i18n.m.stories.dialog;
  const run = useLocationRun();
  const running = run.extracting;
  const hasLocations = locationCount > 0;
  const copy = extractDialogCopy(hasLocations, i18n);
  const gate = locationExtractGate(
    {
      blockedReason: run.blockedReason,
      runningHere,
      processing: run.processing?.kind ?? null,
      summary,
      locationCount,
      balance: run.balance,
      cost: run.cost,
    },
    i18n,
  );
  const triggerDisabled = !running && gate.reason !== null;
  const submitDisabled = running || gate.reason !== null || gate.insufficient;
  const errorMessage = run.extractError;
  const messageRef = useRef<HTMLDivElement>(null);
  const idPrefix = "location-extract";
  const points = [m.dialog.kept, ...(hasLocations ? [m.dialog.again] : []), m.dialog.review];

  // Bring a new error into view and focus for keyboard and screen-reader users.
  useEffect(() => {
    if (errorMessage) messageRef.current?.focus();
  }, [errorMessage]);

  return (
    <div className="space-y-2">
      <Dialog open={run.dialogOpen} onOpenChange={run.setDialogOpen}>
        <DialogTrigger asChild>
          <Button
            className="h-auto min-h-11 w-full max-w-full whitespace-normal px-4 py-2 sm:w-auto lg:min-h-8 lg:px-2.5 lg:py-1"
            disabled={triggerDisabled}
            aria-disabled={triggerDisabled}
            aria-describedby={triggerDisabled ? `${idPrefix}-blocked` : undefined}
          >
            {/* The visible label starts the accessible name (WCAG 2.5.3). */}
            {running ? (
              <>
                <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                {m.extracting}
              </>
            ) : (
              <>
                <Sparkles aria-hidden="true" />
                {extractLabel(hasLocations, i18n)}
                <span className="font-normal opacity-80"> · {creditsLabel(run.cost, i18n)}</span>
              </>
            )}
          </Button>
        </DialogTrigger>
        <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{copy.title}</DialogTitle>
            <DialogDescription>{m.dialog.description}</DialogDescription>
          </DialogHeader>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (submitDisabled) return;
              run.extract();
            }}
            className="space-y-5"
            noValidate
            aria-busy={running}
          >
            <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              {summary.unmapped > 0 ? <li>{plural(m.dialog.scenes, summary.unmapped, i18n.locale)}</li> : null}
              {points.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>

            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Coins className="size-4 shrink-0" aria-hidden="true" />
              <span>
                {rich(dialog.cost, { b: (text) => <span className="font-medium text-foreground">{text}</span> }, { cost: creditsLabel(run.cost, i18n) })}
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
              <InsufficientCreditsAlert id={`${idPrefix}-submit-blocked`} cost={run.cost} balance={run.balance ?? 0} creditPath={run.creditPath} />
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
                    {m.extracting}
                  </>
                ) : (
                  t(dialog.withCost, { label: copy.confirm, cost: creditsLabel(run.cost, i18n) })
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

type LocationActionDialogProps = {
  /** The location's id (unique ids for labels) and saved name. */
  locationId: string;
  name: string;
  /** Why the card's changes wait (an AI draft running in this tab), or null. */
  busyReason: string | null;
  /** The id of the element that says why (busyReason). */
  busyId: string;
};

/** "Merge into…": its scenes move to the chosen location, it is removed; the other location's text stays (free). */
export function MergeLocationDialog({
  locationId,
  name,
  locations,
  busyReason,
  busyId,
  onMerge,
}: LocationActionDialogProps & {
  /** Every location of the story (the others are the choices). */
  locations: readonly { id: string; name: string }[];
  /** Merges into the chosen location; resolves true when the server merged them (the dialog then closes). */
  onMerge: (targetId: string) => Promise<boolean>;
}) {
  const i18n = useAppI18n();
  const m = i18n.m.media.locations.card;
  const dialog = i18n.m.stories.dialog;
  const run = useLocationRun();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState("");
  const targets = mergeTargets(locationId, locations);
  const merging = run.editingKey === `merge:${locationId}`;
  const idPrefix = `location-${locationId}-merge`;
  const chosen = targets.some((option) => option.value === target) ? target : "";
  const triggerDisabled = busyReason !== null || targets.length === 0;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setTarget("");
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className="h-11 px-3 lg:h-8 lg:px-2.5"
          disabled={triggerDisabled}
          aria-disabled={triggerDisabled}
          aria-describedby={busyReason ? busyId : undefined}
        >
          <GitMerge aria-hidden="true" />
          {m.merge}
          <span className="sr-only">{joined("", t(m.mergeSr, { name: quotedName(name, i18n) }), i18n)}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t(m.mergeDialog.title, { name: quotedName(name, i18n) })}</DialogTitle>
          <DialogDescription>{t(m.mergeDialog.description, { name: quotedName(name, i18n) })}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (!chosen || merging || busyReason) return;
            if (await onMerge(chosen)) setOpen(false);
          }}
          className="space-y-5"
          noValidate
          aria-busy={merging}
        >
          <div className="space-y-2">
            <Label htmlFor={`${idPrefix}-target`}>{m.mergeDialog.target}</Label>
            <Select value={chosen} onValueChange={setTarget} disabled={merging}>
              <SelectTrigger id={`${idPrefix}-target`} className="h-11 w-full lg:h-8">
                <SelectValue placeholder={m.mergeDialog.placeholder} />
              </SelectTrigger>
              <SelectContent>
                {targets.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {busyReason ? (
            <Alert role="status">
              <CircleAlert />
              <AlertDescription>{busyReason}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5">
                {dialog.cancel}
              </Button>
            </DialogClose>
            <Button
              type="submit"
              className="h-11 px-4 lg:h-8 lg:px-2.5"
              disabled={!chosen || merging || busyReason !== null}
              aria-disabled={!chosen || merging || busyReason !== null}
            >
              {merging ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
              {merging ? m.mergeDialog.merging : m.mergeDialog.confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** "Remove": the location is deleted and its scenes are unmapped again (free; confirmed first). */
export function RemoveLocationDialog({
  locationId,
  name,
  busyReason,
  busyId,
  onRemove,
}: LocationActionDialogProps & {
  /** Removes it; resolves true when the server removed it (the dialog then closes). */
  onRemove: () => Promise<boolean>;
}) {
  const i18n = useAppI18n();
  const m = i18n.m.media.locations.card;
  const dialog = i18n.m.stories.dialog;
  const run = useLocationRun();
  const [open, setOpen] = useState(false);
  const removing = run.editingKey === `remove:${locationId}`;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className="h-11 px-3 text-destructive lg:h-8 lg:px-2.5"
          disabled={busyReason !== null}
          aria-disabled={busyReason !== null}
          aria-describedby={busyReason ? busyId : undefined}
        >
          <Trash2 aria-hidden="true" />
          {m.remove}
          <span className="sr-only">{joined("", t(i18n.m.media.shared.srTarget, { label: name }), i18n)}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t(m.removeDialog.title, { name: quotedName(name, i18n) })}</DialogTitle>
          <DialogDescription>{m.removeDialog.description}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (removing || busyReason) return;
            if (await onRemove()) setOpen(false);
          }}
          className="space-y-5"
          noValidate
          aria-busy={removing}
        >
          {busyReason ? (
            <Alert role="status">
              <CircleAlert />
              <AlertDescription>{busyReason}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5">
                {dialog.cancel}
              </Button>
            </DialogClose>
            <Button
              type="submit"
              variant="destructive"
              className="h-11 px-4 lg:h-8 lg:px-2.5"
              disabled={removing || busyReason !== null}
              aria-disabled={removing || busyReason !== null}
            >
              {removing ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
              {removing ? m.removeDialog.removing : m.removeDialog.confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
