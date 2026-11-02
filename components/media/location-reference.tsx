"use client";

import { CircleAlert, Coins, ImageIcon, Loader2, Sparkles, TriangleAlert, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { CreditTopUpHint } from "@/components/credits/credit-top-up-hint";
import { ReferenceTile } from "@/components/media/character-reference-card";
import {
  cancelHint,
  creditsLabel,
  focusAfterAction,
  generationsLeft,
  jobStatusCopy,
  joined,
  sentenceGap,
  type CardAction,
  type CardFocusTarget,
} from "@/components/media/labels";
import { locationGenerateState } from "@/components/media/location-labels";
import { newRequestId } from "@/components/stories/request-id";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { MEDIA_LIMITS } from "@/lib/config/media";
import type { LocationMedia } from "@/lib/db/media";
import { useAppI18n } from "@/lib/i18n/app-client";
import { t } from "@/lib/i18n/format";
import {
  approveLocationReferenceAction,
  cancelMediaJobAction,
  clearLocationReferenceAction,
  startLocationReferenceAction,
  type MediaActionResult,
} from "@/lib/media/actions";

/**
 * A location card's reference images (review item R-15, phase 3): generate
 * one (paid, one job per click) from the location's saved text, the newest
 * job's status (with Cancel while it was never sent), and approve the image
 * that becomes the location's visual reference — the character card's rules
 * (character-reference-card.tsx), for a place.
 *
 * Revisions: every generation sends the revision of the saved text the card
 * shows, so a description saved meanwhile (another tab) is never generated
 * from unseen — the server refuses with LOCATION_CHANGED. Unsaved edits in
 * the card's form block generating (the image is made from the saved text).
 *
 * Request ids: a generation gets a fresh id unless it repeats an attempt
 * whose answer never arrived — then the server replays the job instead of
 * charging again. Any answer retires it.
 *
 * Focus moves to a stable element after each action (focusAfterAction: the
 * image's button, the status, Generate), never to the page.
 */

export type LocationReferenceProps = {
  location: { id: string; name: string };
  /** The revision and description of the saved text the card shows (what a generation is made from). */
  shownRevision: number;
  savedDescription: string;
  /** The card's form has unsaved changes. */
  dirty: boolean;
  /** The location's images and newest job, or null when they couldn't be read. */
  media: LocationMedia | null;
  /** The server's cost of one reference image (display only — the server charges). */
  cost: number;
  /** Current balance, or null when it couldn't be read (the server still checks). */
  balance: number | null;
  /** How this user can get more credits right now (getCreditTopUpPath() on the server). */
  creditPath: CreditTopUpPath;
  /** Why the buttons wait (an AI draft running in this tab), or null; busyId names the element that says it. */
  busyReason: string | null;
  busyId: string;
};

export function LocationReference({
  location,
  shownRevision,
  savedDescription,
  dirty,
  media,
  cost,
  balance,
  creditPath,
  busyReason,
  busyId,
}: LocationReferenceProps) {
  const i18n = useAppI18n();
  const m = i18n.m.media.locations.card.references;
  const shared = i18n.m.media.shared;
  const router = useRouter();
  const idPrefix = `location-${location.id}-references`;
  const busy = busyReason !== null;

  const sectionRef = useRef<HTMLElement>(null);
  const pendingFocus = useRef<CardFocusTarget | null>(null);
  const focusAfter = (action: CardAction) => {
    pendingFocus.current = focusAfterAction(action);
  };

  const [starting, startTransition] = useTransition();
  const attempt = useRef<{ id: string; fingerprint: string } | null>(null);
  const [acting, startAction] = useTransition();
  const [actingKey, setActingKey] = useState<string | null>(null);

  // Once nothing runs any more, focus moves to where the last action asked (the heading as fallback).
  useEffect(() => {
    if (acting || starting || pendingFocus.current === null) return;
    const target = pendingFocus.current;
    pendingFocus.current = null;
    const elements = Array.from(sectionRef.current?.querySelectorAll<HTMLElement>("[data-card-focus]") ?? []);
    for (const key of [target, "heading"]) {
      const element = elements.find((candidate) => candidate.dataset.cardFocus === key);
      element?.focus();
      if (element && document.activeElement === element) return;
    }
  });

  if (!media) {
    return (
      <section aria-labelledby={`${idPrefix}-heading`} className="space-y-2">
        <h5 id={`${idPrefix}-heading`} className="text-sm font-medium">
          {m.title}
        </h5>
        <Alert>
          <CircleAlert />
          <AlertTitle>{m.unreadable}</AlertTitle>
          <AlertDescription>{shared.reloadUnchanged}</AlertDescription>
        </Alert>
      </section>
    );
  }

  const job = media.latestJob;
  const references = media.references;
  const left = generationsLeft(media.generationsUsed);
  const approvedId = media.approvedAssetId && references.some((image) => image.id === media.approvedAssetId) ? media.approvedAssetId : null;
  const gate = locationGenerateState(
    { name: location.name, savedDescription, dirty, job, generationsUsed: media.generationsUsed, balance, cost },
    i18n,
  );
  const generateDisabled = starting || gate.reason !== null || gate.insufficient || busy;
  const status = jobStatusCopy(job, i18n);

  function generate() {
    if (generateDisabled) return;
    const fingerprint = `${location.id}:${shownRevision}`;
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { id: newRequestId(), fingerprint };
    const request = { requestId: attempt.current.id, locationId: location.id, shownRevision };
    startTransition(async () => {
      let result: MediaActionResult;
      try {
        result = await startLocationReferenceAction(request);
      } catch {
        // The request may or may not have reached the server: keep the id so a retry replays it.
        focusAfter({ kind: "generate", ok: false });
        toast.error(shared.startConnectionError);
        router.refresh();
        return;
      }
      // The server answered: the next click is a new request.
      attempt.current = null;
      focusAfter({ kind: "generate", ok: result.status === "ok" });
      if (result.status === "ok") toast.success(result.message);
      else toast.error(result.message);
    });
  }

  function run(key: string, action: () => Promise<MediaActionResult>, then: CardAction) {
    setActingKey(key);
    startAction(async () => {
      let result: MediaActionResult;
      try {
        result = await action();
      } catch {
        focusAfter(then);
        toast.error(shared.connectionError);
        router.refresh();
        return;
      }
      focusAfter(then);
      if (result.status === "ok") {
        toast.success(result.message);
      } else {
        toast.error(result.message);
        router.refresh();
      }
    });
  }

  const running = (key: string) => acting && actingKey === key;

  return (
    <section ref={sectionRef} aria-labelledby={`${idPrefix}-heading`} className="space-y-3">
      <div className="space-y-1">
        <h5 id={`${idPrefix}-heading`} className="text-sm font-medium outline-none" tabIndex={-1} data-card-focus="heading">
          {m.title}
        </h5>
        <p className="text-xs text-muted-foreground">{t(m.hint, { cost: creditsLabel(cost, i18n) })}</p>
      </div>

      {status ? (
        <Alert
          role="status"
          variant={status.tone === "failed" ? "destructive" : "default"}
          tabIndex={-1}
          data-card-focus="status"
          className="outline-none"
        >
          {status.tone === "progress" ? (
            <Loader2 className="animate-spin motion-reduce:animate-none" />
          ) : status.tone === "failed" ? (
            <TriangleAlert />
          ) : (
            <X />
          )}
          <AlertTitle>{status.title}</AlertTitle>
          <AlertDescription>
            <p>{status.description}</p>
            {job?.status === "queued" ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  className="mt-2 h-11 px-4 lg:h-8 lg:px-2.5"
                  disabled={acting || busy}
                  aria-disabled={acting || busy}
                  aria-describedby={busy ? `${idPrefix}-cancel-hint ${busyId}` : `${idPrefix}-cancel-hint`}
                  onClick={() => run("cancel", () => cancelMediaJobAction({ jobId: job.id }), { kind: "cancel" })}
                >
                  {running("cancel") ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
                  {running("cancel") ? shared.cancelling : shared.cancelGeneration}
                </Button>
                <p id={`${idPrefix}-cancel-hint`} className="mt-1 text-xs">
                  {cancelHint(i18n)}
                </p>
              </>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-2">
        <Button
          type="button"
          // Wraps instead of overflowing the card on narrow screens.
          className="h-auto min-h-11 max-w-full whitespace-normal px-4 py-2 lg:min-h-8 lg:px-2.5 lg:py-1"
          onClick={generate}
          disabled={generateDisabled}
          aria-disabled={generateDisabled}
          aria-describedby={busy ? busyId : gate.reason || gate.insufficient ? `${idPrefix}-generate-blocked` : `${idPrefix}-generate-left`}
          data-card-focus="generate"
        >
          {/* The visible label starts the accessible name (WCAG 2.5.3); the location's name is added for screen readers. */}
          {starting ? (
            <>
              <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {shared.starting}
              <span className="sr-only">{joined("", t(m.startingSr, { name: location.name }), i18n)}</span>
            </>
          ) : (
            <>
              <Sparkles aria-hidden="true" />
              {m.generate}
              <span className="sr-only">{joined("", t(m.generateSr, { name: location.name }), i18n)}</span>
              <span className="font-normal opacity-80"> · {creditsLabel(cost, i18n)}</span>
            </>
          )}
        </Button>
        {gate.insufficient ? (
          <p id={`${idPrefix}-generate-blocked`} className="flex gap-2 text-sm text-muted-foreground">
            <Coins className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>
              {t(m.notEnough, { cost: creditsLabel(cost, i18n), balance: creditsLabel(balance ?? 0, i18n) })}
              {sentenceGap(i18n)}
              <CreditTopUpHint path={creditPath} i18n={i18n} />
            </span>
          </p>
        ) : gate.reason ? (
          <p id={`${idPrefix}-generate-blocked`} className="text-sm text-muted-foreground">
            {gate.reason}
          </p>
        ) : null}
        <p id={`${idPrefix}-generate-left`} className="text-xs text-muted-foreground tabular-nums">
          {t(m.left, { left, limit: MEDIA_LIMITS.regenerationsPerSubject, name: location.name })}
        </p>
      </div>

      {references.length > 0 ? (
        <div className="space-y-3">
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label={m.title}>
            {references.map((image, index) => (
              <ReferenceTile
                key={image.id}
                image={image}
                label={t(m.imageLabel, { name: location.name, number: references.length - index })}
                approved={image.id === approvedId}
                hasApproved={approvedId !== null}
                disabled={acting || busy}
                describedBy={busy ? busyId : undefined}
                approving={running(`approve:${image.id}`)}
                clearing={running("clear")}
                onApprove={() =>
                  run(`approve:${image.id}`, () => approveLocationReferenceAction({ locationId: location.id, assetId: image.id }), {
                    kind: "approve",
                    imageId: image.id,
                  })
                }
                onClear={() => run("clear", () => clearLocationReferenceAction({ locationId: location.id }), { kind: "clear", imageId: image.id })}
                i18n={i18n}
              />
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">{m.disclaimer}</p>
        </div>
      ) : (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <ImageIcon className="size-4 shrink-0" aria-hidden="true" />
          {m.none}
        </p>
      )}
    </section>
  );
}
