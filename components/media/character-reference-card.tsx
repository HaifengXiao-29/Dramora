"use client";

import { BadgeCheck, CircleAlert, Coins, ImageIcon, Loader2, Sparkles, TriangleAlert, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { CreditTopUpHint } from "@/components/credits/credit-top-up-hint";
import { FieldError } from "@/components/forms/form-fields";
import {
  cancelHint,
  creditsLabel,
  focusAfterAction,
  generateState,
  generationsLeft,
  jobStatusCopy,
  joined,
  sentenceGap,
  type CardAction,
  type CardFocusTarget,
} from "@/components/media/labels";
import type { CardLook } from "@/components/media/look-labels";
import { useLookRunPending } from "@/components/media/look-run";
import { CardLookArea } from "@/components/media/look-suggestion";
import {
  afterSave,
  applySuggestion,
  changedElsewhere,
  editField,
  initialProfileForm,
  isDirty,
  loadSaved,
  receiveSaved,
  type ProfileFields,
  type ProfileSnapshot,
} from "@/components/media/profile-form";
import { characterRoleLabel } from "@/components/stories/labels";
import { newRequestId } from "@/components/stories/request-id";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { CHARACTER_ROLES } from "@/lib/ai/schemas/story";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { MEDIA_LIMITS } from "@/lib/config/media";
import type { CharacterMedia, CharacterReferenceImage } from "@/lib/db/media";
import type { AppI18n } from "@/lib/i18n/app";
import { useAppI18n } from "@/lib/i18n/app-client";
import { t } from "@/lib/i18n/format";
import {
  approveReferenceAction,
  cancelMediaJobAction,
  clearReferenceAction,
  saveCharacterProfileAction,
  startCharacterReferenceAction,
  type MediaActionResult,
  type SaveCharacterProfileState,
} from "@/lib/media/actions";
import { cn } from "@/lib/utils";

/**
 * One character of the story's current bible: its visual profile (free to
 * save), reference images (paid, one job per click), the newest job's
 * status, and approving the image that becomes its visual reference.
 *
 * Revisions: the form starts from the saved profile and sends that
 * profile's revision with every save and generation, so a description saved
 * meanwhile (another tab) is never overwritten or generated from unseen —
 * the server refuses with PROFILE_CHANGED. A newer saved profile replaces
 * the form only while it has no unsaved changes (also once changes made
 * meanwhile were undone by hand); otherwise the card offers to load it. An
 * older one — the page catching up after this card's own save — is ignored.
 *
 * Request ids: a generation gets a fresh id unless it repeats an attempt
 * whose answer never arrived (dropped connection) — then it reuses it, so the
 * server replays the job instead of charging again. Any answer retires it.
 *
 * Focus: a control that is disabled while its action runs, or that goes
 * away once it has finished, would drop keyboard focus to the page. After
 * each action focus moves to a stable element of the card instead
 * (focusAfterAction(): data-card-focus targets, the heading as fallback),
 * and each image keeps one button whatever its label.
 *
 * Copy: the page's language (useAppI18n(), the `media` dictionary); the
 * server's messages (toasts, field errors) are shown as they arrive.
 *
 * AI looks (review item R-15): on the story page the card also gets its
 * drafted look (`look`) and shows it as a suggestion next to the form
 * (look-suggestion.tsx) — using it only fills the form, and the Save above
 * is the confirmation. While a draft runs in this tab (LookRunProvider) the
 * card's server-action buttons wait with a reason: the tab's actions run
 * one at a time. Without `look` and outside the provider it renders as it
 * always did.
 */

type CharacterRole = (typeof CHARACTER_ROLES)[number];

export type CharacterReferenceCardProps = {
  storyId: string;
  /** The character's name in the story's current bible (how the profile is found and created). */
  name: string;
  role: CharacterRole;
  /** The saved profile with its images and newest job, or null before the first save. */
  media: CharacterMedia | null;
  /** The server's cost of one reference image (display only — the server charges). */
  cost: number;
  /** Current balance, or null when it couldn't be read (the server still checks). */
  balance: number | null;
  /** How this user can get more credits right now (getCreditTopUpPath() on the server). */
  creditPath: CreditTopUpPath;
  /** The character's AI-drafted look (the story page only; R-15): its suggestion, draft button and status. */
  look?: CardLook;
};

/** The profile's fields (their labels and hints: the dictionary's `media.references.fields`). */
const FIELDS: { key: keyof ProfileFields; max: number }[] = [
  { key: "appearance", max: MEDIA_LIMITS.appearanceMaxChars },
  { key: "wardrobe", max: MEDIA_LIMITS.wardrobeMaxChars },
  { key: "consistentTraits", max: MEDIA_LIMITS.traitsMaxChars },
];

const initialSave: SaveCharacterProfileState = { status: "idle" };

function snapshotOf(media: CharacterMedia | null): ProfileSnapshot {
  const profile = media?.profile;
  return {
    revision: profile?.profileRevision ?? 0,
    appearance: profile?.appearance ?? "",
    wardrobe: profile?.wardrobe ?? "",
    consistentTraits: profile?.consistentTraits ?? "",
  };
}

export function CharacterReferenceCard({ storyId, name, role, media, cost, balance, creditPath, look }: CharacterReferenceCardProps) {
  const i18n = useAppI18n();
  // A draft started in this tab is running (LookRunProvider): server actions here would wait behind it.
  const lookBusy = useLookRunPending();
  const m = i18n.m.media;
  const router = useRouter();
  const profile = media?.profile ?? null;
  const incoming = snapshotOf(media);
  // Unique per card whatever the name's script (ids only link labels, hints and errors).
  const idPrefix = `character-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;

  // The saved profile the form started from (its revision goes with every save and generation) and the edits.
  const [form, setForm] = useState(() => initialProfileForm(incoming));
  // A newer saved profile arrived (a save here, another tab, a refresh): taken unless there are unsaved edits —
  // also once edits made meanwhile were undone; an older one (the page catching up) is ignored. receiveSaved
  // answers the same state when there's nothing to take.
  const received = receiveSaved(form, incoming);
  if (received !== form) setForm(received);
  const { base, draft } = form;
  const dirty = isDirty(form);

  // Where keyboard focus goes after the running action (see focusAfterAction).
  const cardRef = useRef<HTMLLIElement>(null);
  const pendingFocus = useRef<CardFocusTarget | null>(null);
  const focusAfter = (action: CardAction) => {
    pendingFocus.current = focusAfterAction(action);
  };

  const [saveState, saveAction, saving] = useActionState(
    async (previous: SaveCharacterProfileState, formData: FormData): Promise<SaveCharacterProfileState> => {
      let state: SaveCharacterProfileState;
      try {
        state = await saveCharacterProfileAction(previous, formData);
      } catch {
        focusAfter({ kind: "save", ok: false });
        toast.error(m.references.saveConnectionError);
        return { status: "error", message: m.references.saveConnectionError };
      }
      focusAfter({ kind: "save", ok: state.status === "success" });
      if (state.status === "success" && state.saved) {
        const { revision, appearance, wardrobe, consistentTraits } = state.saved;
        setForm((current) => afterSave(current, { revision, appearance, wardrobe, consistentTraits }));
        toast.success(state.message ?? m.references.saved);
      } else {
        toast.error(state.message ?? m.references.saveConnectionError);
        // e.g. saved in another tab: show the newer description (the edits stay, with an offer to load it).
        router.refresh();
      }
      return state;
    },
    initialSave,
  );

  const [starting, startTransition] = useTransition();
  const attempt = useRef<{ id: string; fingerprint: string } | null>(null);
  const [acting, startAction] = useTransition();
  const [actingKey, setActingKey] = useState<string | null>(null);

  // Once nothing runs any more (the card shows the result), focus moves to where the last action asked.
  useEffect(() => {
    if (acting || starting || saving || pendingFocus.current === null) return;
    const target = pendingFocus.current;
    pendingFocus.current = null;
    const elements = Array.from(cardRef.current?.querySelectorAll<HTMLElement>("[data-card-focus]") ?? []);
    for (const key of [target, "heading"]) {
      const element = elements.find((candidate) => candidate.dataset.cardFocus === key);
      element?.focus();
      if (element && document.activeElement === element) return;
    }
  });

  const job = media?.latestJob ?? null;
  const references = media?.references ?? [];
  const used = media?.generationsUsed ?? 0;
  const left = generationsLeft(used);
  const approvedId = profile?.approvedAssetId && references.some((image) => image.id === profile.approvedAssetId) ? profile.approvedAssetId : null;
  const gate = generateState(
    {
      name,
      saved: profile ? { appearance: base.appearance } : null,
      dirty,
      job,
      generationsUsed: used,
      balance,
      cost,
    },
    i18n,
  );
  const generateDisabled = starting || gate.reason !== null || gate.insufficient || lookBusy;
  const lookBusyId = `${idPrefix}-look-busy`;
  const status = jobStatusCopy(job, i18n);
  const fieldErrors = saveState.status === "error" ? saveState.fieldErrors : undefined;
  const staleEdits = !saving && changedElsewhere(form, incoming);

  function generate() {
    if (generateDisabled || !profile) return;
    const fingerprint = `${profile.id}:${base.revision}`;
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { id: newRequestId(), fingerprint };
    const request = { requestId: attempt.current.id, characterId: profile.id, shownRevision: base.revision };
    startTransition(async () => {
      let result: MediaActionResult;
      try {
        result = await startCharacterReferenceAction(request);
      } catch {
        // The request may or may not have reached the server: keep the id so a retry replays it.
        focusAfter({ kind: "generate", ok: false });
        toast.error(m.shared.startConnectionError);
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
        toast.error(m.shared.connectionError);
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

  const busy = (key: string) => acting && actingKey === key;

  /** An AI suggestion moved into the form (unsaved, like typed edits); focus goes to its first field. */
  function applyLook(fields: Partial<ProfileFields>) {
    setForm((current) => applySuggestion(current, fields));
    const first = FIELDS.find((field) => fields[field.key] !== undefined);
    if (first) cardRef.current?.querySelector<HTMLElement>(`#${idPrefix}-${first.key}`)?.focus();
  }

  return (
    <li ref={cardRef} className="flex min-w-0 flex-col gap-5 rounded-lg border p-4" aria-labelledby={`${idPrefix}-name`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 id={`${idPrefix}-name`} className="font-semibold break-words outline-none" tabIndex={-1} data-card-focus="heading">
          {name}
        </h3>
        <Badge variant="secondary">{characterRoleLabel(role, i18n)}</Badge>
        {approvedId ? (
          <Badge variant="outline">
            <BadgeCheck aria-hidden="true" />
            {m.shared.approvedReference}
          </Badge>
        ) : null}
      </div>

      {lookBusy ? (
        <p id={lookBusyId} className="text-sm text-muted-foreground">
          {m.looks.sectionBusy}
        </p>
      ) : null}

      {look ? (
        <CardLookArea
          idPrefix={idPrefix}
          name={name}
          look={look}
          saved={profile ? { fields: { appearance: base.appearance, wardrobe: base.wardrobe, consistentTraits: base.consistentTraits }, updatedAt: profile.updatedAt } : null}
          form={draft}
          disabled={saving}
          onUse={applyLook}
        />
      ) : null}

      <form action={saveAction} className="space-y-4" noValidate aria-busy={saving}>
        <input type="hidden" name="storyId" value={storyId} />
        <input type="hidden" name="name" value={name} />
        <input type="hidden" name="shownRevision" value={base.revision} />
        {FIELDS.map((field) => {
          const id = `${idPrefix}-${field.key}`;
          const errors = fieldErrors?.[field.key];
          const copy = m.references.fields[field.key];
          return (
            <div key={field.key} className="space-y-2">
              <Label htmlFor={id}>
                {copy.label}
                {field.key === "appearance" ? null : (
                  <>
                    {sentenceGap(i18n)}
                    <span className="font-normal text-muted-foreground">{m.shared.optional}</span>
                  </>
                )}
              </Label>
              <p id={`${id}-hint`} className="text-xs text-muted-foreground">
                {copy.hint}
              </p>
              <Textarea
                id={id}
                name={field.key}
                data-card-focus={field.key === "appearance" ? "appearance" : undefined}
                rows={field.key === "appearance" ? 3 : 2}
                maxLength={field.max}
                value={draft[field.key]}
                onChange={(event) => {
                  const value = event.target.value;
                  setForm((current) => editField(current, field.key, value));
                }}
                disabled={saving}
                className="min-h-16 resize-y leading-relaxed"
                aria-invalid={errors?.length ? true : undefined}
                aria-describedby={[errors?.length ? `${id}-error` : null, `${id}-hint`, `${id}-count`].filter(Boolean).join(" ")}
              />
              <FieldError id={`${id}-error`} errors={errors} />
              <p id={`${id}-count`} className="text-xs text-muted-foreground tabular-nums">
                {t(m.shared.characterCount, { count: draft[field.key].length, max: field.max })}
              </p>
            </div>
          );
        })}

        {staleEdits ? (
          <Alert role="status">
            <CircleAlert />
            <AlertTitle>{m.references.stale.title}</AlertTitle>
            <AlertDescription>
              <p>{m.references.stale.body}</p>
              <Button
                type="button"
                variant="outline"
                className="mt-2 h-11 px-4 lg:h-8 lg:px-2.5"
                onClick={() => {
                  focusAfter({ kind: "load-saved" });
                  setForm(loadSaved(incoming));
                }}
              >
                {m.references.stale.load}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="submit"
            variant="outline"
            className="h-11 px-4 lg:h-8 lg:px-2.5"
            data-card-focus="save"
            disabled={saving || !dirty || lookBusy}
            aria-disabled={saving || !dirty || lookBusy}
            aria-describedby={lookBusy ? lookBusyId : undefined}
          >
            {saving ? (
              <>
                <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                {m.shared.saving}
              </>
            ) : (
              m.references.save
            )}
          </Button>
          <span className="text-xs text-muted-foreground">{dirty ? m.shared.unsaved : m.shared.savingFree}</span>
        </div>
      </form>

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
                  disabled={acting || lookBusy}
                  aria-disabled={acting || lookBusy}
                  aria-describedby={lookBusy ? `${idPrefix}-cancel-hint ${lookBusyId}` : `${idPrefix}-cancel-hint`}
                  onClick={() => run("cancel", () => cancelMediaJobAction({ jobId: job.id }), { kind: "cancel" })}
                >
                  {busy("cancel") ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
                  {busy("cancel") ? m.shared.cancelling : m.shared.cancelGeneration}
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
          aria-describedby={
            lookBusy ? lookBusyId : gate.reason || gate.insufficient ? `${idPrefix}-generate-blocked` : `${idPrefix}-generate-left`
          }
          data-card-focus="generate"
        >
          {/* The visible label starts the accessible name (WCAG 2.5.3); the character's name is added for screen readers. */}
          {starting ? (
            <>
              <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {m.shared.starting}
              <span className="sr-only">{joined("", t(m.references.startingSr, { name }), i18n)}</span>
            </>
          ) : (
            <>
              <Sparkles aria-hidden="true" />
              {m.references.generate}
              <span className="sr-only">{joined("", t(m.references.generateSr, { name }), i18n)}</span>
              <span className="font-normal opacity-80"> · {creditsLabel(cost, i18n)}</span>
            </>
          )}
        </Button>
        {gate.insufficient ? (
          <p id={`${idPrefix}-generate-blocked`} className="flex gap-2 text-sm text-muted-foreground">
            <Coins className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>
              {t(m.references.notEnough, { cost: creditsLabel(cost, i18n), balance: creditsLabel(balance ?? 0, i18n) })}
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
          {t(m.references.left, { left, limit: MEDIA_LIMITS.regenerationsPerSubject, name })}
        </p>
      </div>

      {references.length > 0 ? (
        <div className="space-y-3">
          <h4 className="text-sm font-medium">{m.references.imagesTitle}</h4>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {references.map((image, index) => (
              <ReferenceTile
                key={image.id}
                image={image}
                label={t(m.references.imageLabel, { name, number: references.length - index })}
                approved={image.id === approvedId}
                hasApproved={approvedId !== null}
                disabled={acting || lookBusy}
                describedBy={lookBusy ? lookBusyId : undefined}
                approving={busy(`approve:${image.id}`)}
                clearing={busy("clear")}
                onApprove={() =>
                  profile &&
                  run(`approve:${image.id}`, () => approveReferenceAction({ characterId: profile.id, assetId: image.id }), {
                    kind: "approve",
                    imageId: image.id,
                  })
                }
                onClear={() =>
                  profile && run("clear", () => clearReferenceAction({ characterId: profile.id }), { kind: "clear", imageId: image.id })
                }
                i18n={i18n}
              />
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">{m.references.disclaimer}</p>
        </div>
      ) : (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <ImageIcon className="size-4 shrink-0" aria-hidden="true" />
          {m.references.none}
        </p>
      )}
    </li>
  );
}

/** One reference image with its approve / use instead / clear button (character and location cards). */
export function ReferenceTile({
  image,
  label,
  approved,
  hasApproved,
  disabled,
  describedBy,
  approving,
  clearing,
  onApprove,
  onClear,
  i18n,
}: {
  image: Pick<CharacterReferenceImage, "id" | "width" | "height">;
  label: string;
  approved: boolean;
  hasApproved: boolean;
  disabled: boolean;
  /** Why the buttons are disabled, when it isn't the image's own action (an AI draft running). */
  describedBy?: string;
  approving: boolean;
  clearing: boolean;
  onApprove: () => void;
  onClear: () => void;
  i18n: AppI18n;
}) {
  const m = i18n.m.media.shared;
  return (
    <li className="min-w-0 space-y-2">
      <div className={cn("overflow-hidden rounded-lg border bg-muted", approved && "ring-2 ring-brand")}>
        {/* eslint-disable-next-line @next/next/no-img-element -- same-origin, session-checked route; next/image can't forward the session */}
        <img
          src={`/api/media/assets/${image.id}`}
          loading="lazy"
          alt={label}
          width={image.width}
          height={image.height}
          className="aspect-[9/16] h-auto w-full object-cover"
        />
      </div>
      {/* One button per image whatever its label (approve / use instead / clear), so it keeps keyboard focus when the approval changes. */}
      <div className="flex flex-wrap items-center gap-2">
        {approved ? (
          <Badge>
            <BadgeCheck aria-hidden="true" />
            {m.approvedReference}
          </Badge>
        ) : null}
        <Button
          type="button"
          variant={approved ? "ghost" : "outline"}
          className={cn("h-11 px-3 lg:h-7 lg:px-2.5 lg:text-[0.8rem]", !approved && "w-full")}
          data-card-focus={`tile:${image.id}`}
          disabled={disabled}
          aria-disabled={disabled}
          aria-describedby={describedBy}
          onClick={approved ? onClear : onApprove}
        >
          {(approved ? clearing : approving) ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
          {approved ? (
            <>
              {m.clearApproval}
              <span className="sr-only">{joined("", t(m.srOf, { label }), i18n)}</span>
            </>
          ) : (
            <>
              {hasApproved ? m.useInstead : m.approve}
              <span className="sr-only">{joined("", t(m.srTarget, { label }), i18n)}</span>
            </>
          )}
        </Button>
      </div>
    </li>
  );
}
