"use client";

import { useRouter } from "next/navigation";
import { createContext, use, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { editOutcomeMessage, extractOutcomeMessage, looksBlockedReason, type VisualBibleRunInProgress } from "@/components/media/location-labels";
import { LookRunProvider, type LookRunProviderProps } from "@/components/media/look-run";
import { newRequestId } from "@/components/stories/request-id";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { useAppI18n } from "@/lib/i18n/app-client";
import { extractLocationsAction } from "@/lib/visual-bible/actions";
import type { ExtractLocationsActionResult, LocationEditActionResult } from "@/lib/visual-bible/types";

/**
 * The story page's locations run (review item R-15, phase 2): one provider
 * around the "Characters & locations" section, so the paid extraction, the
 * free location changes and the cast's AI drafts know about each other. The
 * extraction's action answers only when it is done (a minute or two), and
 * Next serves a tab's server actions one at a time — so while it runs, the
 * cast's drafts are disabled with a reason (LookRunWithLocations) and the
 * Characters subsection says its other buttons wait (ExtractionCastNotice);
 * while a look draft runs, the location changes wait with a reason
 * (useLookRunPending in the Locations subsection).
 *
 * Request ids: an extraction gets a fresh id unless it repeats an attempt
 * whose answer never arrived (dropped connection) on the same story version
 * — then it reuses it, so the server replays it instead of charging again.
 * Any answer from the server retires it.
 *
 * Success copy comes from the dictionary (by the action's outcome); a
 * refusal or failure shows the server's message as it arrives.
 */

type LocationRunValue = {
  storyId: string;
  /** The story version the page shows (the server refuses, without charging, if it changed since). */
  baseStoryVersionId: string;
  /** Current balance, or null when it couldn't be read (the server still checks). */
  balance: number | null;
  /** How this user can get more credits (decided on the server). */
  creditPath: CreditTopUpPath;
  /** The server's cost of an extraction (display only — the server charges). */
  cost: number;
  /** Why no extraction can start (the page's: no AI provider, a story generation running), or null. */
  blockedReason: string | null;
  /** The visual-bible run in progress on the server (another tab, or before a reload), of any kind. */
  processing: VisualBibleRunInProgress | null;
  /** An extraction started in this tab is running. */
  extracting: boolean;
  /** The free change being saved from this tab ("" when none). */
  editingKey: string;
  dialogOpen: boolean;
  setDialogOpen: (open: boolean) => void;
  /** The last refusal or failure of the extraction ("" when there is none). */
  extractError: string;
  extract: () => void;
  /**
   * Runs a free change (one at a time from this tab): its toast, then the
   * page's refresh. Resolves with the server's answer, or null when the
   * connection dropped (said in a toast: `connectionError`, or the shared one).
   */
  edit: (key: string, action: () => Promise<LocationEditActionResult>, connectionError?: string) => Promise<LocationEditActionResult | null>;
};

const LocationRunContext = createContext<LocationRunValue | null>(null);

export type LocationRunProviderProps = {
  storyId: string;
  baseStoryVersionId: string;
  balance: number | null;
  creditPath: CreditTopUpPath;
  cost: number;
  blockedReason: string | null;
  processing: VisualBibleRunInProgress | null;
  children: React.ReactNode;
};

export function LocationRunProvider({
  storyId,
  baseStoryVersionId,
  balance,
  creditPath,
  cost,
  blockedReason,
  processing,
  children,
}: LocationRunProviderProps) {
  const i18n = useAppI18n();
  const m = i18n.m.media.locations;
  const router = useRouter();
  const [extracting, startExtraction] = useTransition();
  const [, startEdit] = useTransition();
  const [editingKey, setEditingKey] = useState("");
  const [dialogOpen, setDialogOpenState] = useState(false);
  /** The dialog's state, readable after an await (state in the closure would be stale). */
  const dialogOpenRef = useRef(false);
  const [extractError, setExtractError] = useState("");
  const attempt = useRef<{ id: string; fingerprint: string } | null>(null);

  function setDialogOpen(open: boolean) {
    dialogOpenRef.current = open;
    setDialogOpenState(open);
    // A previous answer is stale once the dialog is reopened (unless the extraction is still running).
    if (open && !extracting) setExtractError("");
  }

  function extract() {
    if (extracting) return;
    const fingerprint = baseStoryVersionId;
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { id: newRequestId(), fingerprint };
    const requestId = attempt.current.id;
    setExtractError("");

    startExtraction(async () => {
      let result: ExtractLocationsActionResult;
      try {
        result = await extractLocationsAction({ requestId, storyId, baseStoryVersionId });
      } catch {
        // The request may or may not have reached the server: keep the id so a retry replays it.
        setExtractError(m.connectionError);
        if (!dialogOpenRef.current) toast.error(m.connectionError);
        router.refresh();
        return;
      }
      // The server answered: the next extraction is a new request.
      attempt.current = null;
      if (result.status === "ok") {
        toast.success(extractOutcomeMessage(result, i18n));
        if (dialogOpenRef.current) setDialogOpen(false);
      } else {
        setExtractError(result.message);
        // Closed while it ran: tell the user anyway.
        if (!dialogOpenRef.current) toast.error(result.message);
      }
      // The locations, the balance and the run's status changed: show them.
      router.refresh();
    });
  }

  function edit(
    key: string,
    action: () => Promise<LocationEditActionResult>,
    connectionError: string = i18n.m.media.shared.connectionError,
  ): Promise<LocationEditActionResult | null> {
    setEditingKey(key);
    return new Promise((resolve) => {
      startEdit(async () => {
        let result: LocationEditActionResult | null = null;
        try {
          result = await action();
        } catch {
          toast.error(connectionError);
        }
        if (result?.status === "ok") toast.success(editOutcomeMessage(result, i18n));
        else if (result) toast.error(result.message);
        setEditingKey((current) => (current === key ? "" : current));
        // A refusal means the page is out of date (a stale revision, a script changed): show what's saved now.
        router.refresh();
        resolve(result);
      });
    });
  }

  const value: LocationRunValue = {
    storyId,
    baseStoryVersionId,
    balance,
    creditPath,
    cost,
    blockedReason,
    processing,
    extracting,
    editingKey,
    dialogOpen,
    setDialogOpen,
    extractError: extracting ? "" : extractError,
    extract,
    edit,
  };

  return <LocationRunContext value={value}>{children}</LocationRunContext>;
}

/** The section's locations run; only inside LocationRunProvider. */
export function useLocationRun(): LocationRunValue {
  const value = use(LocationRunContext);
  if (!value) throw new Error("useLocationRun must be used inside LocationRunProvider.");
  return value;
}

/**
 * Phase 1's LookRunProvider (the cast's AI drafts), told about locations:
 * no draft starts while an extraction runs — in this tab (its action would
 * wait behind it) or on the server (one visual-bible run per story at a
 * time). The page's own reason comes first. Outside a LocationRunProvider it
 * is LookRunProvider with the server's state only.
 */
export function LookRunWithLocations({
  locationsProcessing,
  blockedReason,
  processing,
  ...props
}: LookRunProviderProps & {
  /** A location extraction of this story is in progress on the server. */
  locationsProcessing: boolean;
}) {
  const i18n = useAppI18n();
  const run = use(LocationRunContext);
  const extractingHere = run?.extracting ?? false;
  return (
    <LookRunProvider
      {...props}
      blockedReason={looksBlockedReason(blockedReason, { extractingHere, locationsProcessing }, i18n)}
      processing={processing || locationsProcessing}
    />
  );
}

/**
 * The Characters subsection's polite status while an extraction runs in
 * this tab: the cast's buttons still work, but their actions wait behind it.
 * Always in the accessibility tree (empty and visually hidden when there is
 * nothing to say), so the change is announced.
 */
export function ExtractionCastNotice() {
  const m = useAppI18n().m.media.locations.busy;
  const extracting = use(LocationRunContext)?.extracting ?? false;
  return (
    <p role="status" aria-live="polite" className={extracting ? "text-sm text-muted-foreground" : "sr-only"}>
      {extracting ? m.cast : ""}
    </p>
  );
}
