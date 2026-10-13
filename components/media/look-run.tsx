"use client";

import { useRouter } from "next/navigation";
import { createContext, use, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { lookOutcomeMessage } from "@/components/media/look-labels";
import { newRequestId } from "@/components/stories/request-id";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { useAppI18n } from "@/lib/i18n/app-client";
import { draftCastLooksAction, redraftCharacterLookAction } from "@/lib/visual-bible/actions";
import type { VisualBibleActionResult, VisualBibleRunKind } from "@/lib/visual-bible/types";

/**
 * Drafting looks with AI on one story (review item R-15, phase 1): the
 * "Character references" section shares one provider between its whole-cast
 * button and every card's "Draft / Redraft with AI", so one draft runs at a
 * time and everything else knows it. The actions answer only when the draft
 * is done (a minute or two), and Next serves a tab's server actions one at a
 * time — so while a draft runs, the section's other server-action buttons
 * (save, generate, approve, cancel) are disabled with a reason
 * (useLookRunPending) instead of silently waiting behind it.
 *
 * Request ids: a draft gets a fresh id unless it repeats an attempt whose
 * answer never arrived (dropped connection) — same draft, same direction,
 * same story version — then it reuses it, so the server replays it instead
 * of charging again. Any answer from the server retires it.
 *
 * Success copy comes from the dictionary (by the action's outcome); a
 * refusal or failure shows the server's message as it arrives.
 */

export type LookRequest = { kind: "cast_looks" } | { kind: "character_look"; name: string; direction: string };

export type LookCosts = { cast: number; character: number };

type LookRunValue = {
  storyId: string;
  /** The story version the page shows (the server refuses, without charging, if it changed since). */
  baseStoryVersionId: string;
  /** Current balance, or null when it couldn't be read (the server still checks). */
  balance: number | null;
  /** How this user can get more credits (decided on the server). */
  creditPath: CreditTopUpPath;
  costs: LookCosts;
  /** Why no draft can start (the page's: no AI provider, a story generation running), or null. */
  blockedReason: string | null;
  /** A draft of this story is in progress on the server (another tab, or before a reload). */
  processing: boolean;
  /** A draft started in this tab is running. */
  pending: boolean;
  /** Which dialog started it ("" when none). */
  activeKey: string;
  openKey: string;
  openDialog: (key: string) => void;
  closeDialog: () => void;
  direction: (key: string) => string;
  setDirection: (key: string, value: string) => void;
  /** The last refusal or failure of the draft started from `key` ("" when there is none). */
  errorFor: (key: string) => string;
  start: (key: string, request: LookRequest) => void;
};

const LookRunContext = createContext<LookRunValue | null>(null);

export type LookRunProviderProps = {
  storyId: string;
  baseStoryVersionId: string;
  balance: number | null;
  creditPath: CreditTopUpPath;
  costs: LookCosts;
  blockedReason: string | null;
  processing: boolean;
  children: React.ReactNode;
};

const NO_ERROR = { key: "", message: "" };

export function LookRunProvider({
  storyId,
  baseStoryVersionId,
  balance,
  creditPath,
  costs,
  blockedReason,
  processing,
  children,
}: LookRunProviderProps) {
  const i18n = useAppI18n();
  const m = i18n.m.media.looks;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [activeKey, setActiveKey] = useState("");
  const [openKey, setOpenKey] = useState("");
  /** The open dialog, readable after an await (state in the closure would be stale). */
  const openKeyRef = useRef("");
  const [directions, setDirections] = useState<Readonly<Record<string, string>>>({});
  const [error, setError] = useState(NO_ERROR);
  const attempt = useRef<{ id: string; fingerprint: string } | null>(null);

  function setOpen(key: string) {
    openKeyRef.current = key;
    setOpenKey(key);
  }

  function start(key: string, request: LookRequest) {
    if (pending) return;
    const direction = request.kind === "character_look" ? request.direction.trim() : "";
    const name = request.kind === "character_look" ? request.name : "";
    const fingerprint = JSON.stringify([request.kind, name, direction, baseStoryVersionId]);
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { id: newRequestId(), fingerprint };
    const requestId = attempt.current.id;
    setActiveKey(key);
    setError(NO_ERROR);

    startTransition(async () => {
      let result: VisualBibleActionResult;
      try {
        result =
          request.kind === "cast_looks"
            ? await draftCastLooksAction({ requestId, storyId, baseStoryVersionId })
            : await redraftCharacterLookAction({
                requestId,
                storyId,
                baseStoryVersionId,
                characterName: request.name,
                ...(direction ? { direction } : {}),
              });
      } catch {
        // The request may or may not have reached the server: keep the id so a retry replays it.
        setError({ key, message: m.connectionError });
        if (openKeyRef.current !== key) toast.error(m.connectionError);
        router.refresh();
        return;
      }
      // The server answered: the next draft is a new request.
      attempt.current = null;
      if (result.status === "ok") {
        const kind: VisualBibleRunKind = request.kind;
        toast.success(lookOutcomeMessage(result, { kind, name: request.kind === "character_look" ? request.name : null }, i18n));
        setDirections((current) => ({ ...current, [key]: "" }));
        if (openKeyRef.current === key) setOpen("");
      } else {
        setError({ key, message: result.message });
        // Closed while it ran: tell the user anyway.
        if (openKeyRef.current !== key) toast.error(result.message);
      }
      // The suggestions, the balance and the run's status changed: show them.
      router.refresh();
    });
  }

  const value: LookRunValue = {
    storyId,
    baseStoryVersionId,
    balance,
    creditPath,
    costs,
    blockedReason,
    processing,
    pending,
    activeKey,
    openKey,
    openDialog: (key) => {
      setOpen(key);
      // A previous answer is stale once its dialog is reopened (unless its draft is still running).
      if (!(pending && activeKey === key) && error.key === key) setError(NO_ERROR);
    },
    closeDialog: () => setOpen(""),
    direction: (key) => directions[key] ?? "",
    setDirection: (key, text) => setDirections((current) => ({ ...current, [key]: text })),
    errorFor: (key) => (error.key === key ? error.message : ""),
    start,
  };

  return <LookRunContext value={value}>{children}</LookRunContext>;
}

/** The section's draft state; only inside LookRunProvider. */
export function useLookRun(): LookRunValue {
  const value = use(LookRunContext);
  if (!value) throw new Error("useLookRun must be used inside LookRunProvider.");
  return value;
}

/**
 * Whether a draft started in this tab is running — false outside a
 * LookRunProvider (a card rendered on its own), so such a card renders as
 * it always did.
 */
export function useLookRunPending(): boolean {
  return use(LookRunContext)?.pending ?? false;
}
