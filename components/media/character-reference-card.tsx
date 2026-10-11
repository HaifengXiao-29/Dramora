"use client";

import { BadgeCheck, CircleAlert, Coins, ImageIcon, Loader2, Sparkles, TriangleAlert, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import { CreditTopUpHint } from "@/components/credits/credit-top-up-hint";
import { FieldError } from "@/components/forms/form-fields";
import {
  CANCEL_HINT,
  creditsLabel,
  focusAfterAction,
  generateState,
  generationsLeft,
  jobStatusCopy,
  type CardAction,
  type CardFocusTarget,
} from "@/components/media/labels";
import {
  afterSave,
  changedElsewhere,
  editField,
  initialProfileForm,
  isDirty,
  loadSaved,
  receiveSaved,
  type ProfileFields,
  type ProfileSnapshot,
} from "@/components/media/profile-form";
import { CHARACTER_ROLE_LABELS } from "@/components/stories/labels";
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
};

const FIELDS: { key: keyof ProfileFields; label: string; hint: string; max: number }[] = [
  {
    key: "appearance",
    label: "Appearance",
    hint: "How they look: age, build, face, hair. Needed before generating.",
    max: MEDIA_LIMITS.appearanceMaxChars,
  },
  { key: "wardrobe", label: "Wardrobe", hint: "What they usually wear.", max: MEDIA_LIMITS.wardrobeMaxChars },
  {
    key: "consistentTraits",
    label: "Consistent traits",
    hint: "Details that should stay the same in every image, e.g. a scar or glasses.",
    max: MEDIA_LIMITS.traitsMaxChars,
  },
];

const SAVE_CONNECTION_ERROR = "We couldn't confirm your description was saved — the connection may have dropped. Please try again.";
const START_CONNECTION_ERROR =
  "We couldn't confirm the generation started — the connection may have dropped. Try again: retrying won't charge you twice.";
const ACTION_CONNECTION_ERROR = "We couldn't confirm that change — the connection may have dropped. Please try again.";
const DISCLAIMER = "A reference guides future images; it doesn't guarantee an identical look.";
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

export function CharacterReferenceCard({ storyId, name, role, media, cost, balance, creditPath }: CharacterReferenceCardProps) {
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
        toast.error(SAVE_CONNECTION_ERROR);
        return { status: "error", message: SAVE_CONNECTION_ERROR };
      }
      focusAfter({ kind: "save", ok: state.status === "success" });
      if (state.status === "success" && state.saved) {
        const { revision, appearance, wardrobe, consistentTraits } = state.saved;
        setForm((current) => afterSave(current, { revision, appearance, wardrobe, consistentTraits }));
        toast.success(state.message ?? "Description saved.");
      } else {
        toast.error(state.message ?? SAVE_CONNECTION_ERROR);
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
  const gate = generateState({
    name,
    saved: profile ? { appearance: base.appearance } : null,
    dirty,
    job,
    generationsUsed: used,
    balance,
    cost,
  });
  const generateDisabled = starting || gate.reason !== null || gate.insufficient;
  const status = jobStatusCopy(job);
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
        toast.error(START_CONNECTION_ERROR);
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
        toast.error(ACTION_CONNECTION_ERROR);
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

  return (
    <li ref={cardRef} className="flex min-w-0 flex-col gap-5 rounded-lg border p-4" aria-labelledby={`${idPrefix}-name`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 id={`${idPrefix}-name`} className="font-semibold break-words outline-none" tabIndex={-1} data-card-focus="heading">
          {name}
        </h3>
        <Badge variant="secondary">{CHARACTER_ROLE_LABELS[role]}</Badge>
        {approvedId ? (
          <Badge variant="outline">
            <BadgeCheck aria-hidden="true" />
            Approved reference
          </Badge>
        ) : null}
      </div>

      <form action={saveAction} className="space-y-4" noValidate aria-busy={saving}>
        <input type="hidden" name="storyId" value={storyId} />
        <input type="hidden" name="name" value={name} />
        <input type="hidden" name="shownRevision" value={base.revision} />
        {FIELDS.map((field) => {
          const id = `${idPrefix}-${field.key}`;
          const errors = fieldErrors?.[field.key];
          return (
            <div key={field.key} className="space-y-2">
              <Label htmlFor={id}>
                {field.label}
                {field.key === "appearance" ? null : (
                  <>
                    {" "}
                    <span className="font-normal text-muted-foreground">(optional)</span>
                  </>
                )}
              </Label>
              <p id={`${id}-hint`} className="text-xs text-muted-foreground">
                {field.hint}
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
                {draft[field.key].length} / {field.max} characters
              </p>
            </div>
          );
        })}

        {staleEdits ? (
          <Alert role="status">
            <CircleAlert />
            <AlertTitle>This description was saved somewhere else</AlertTitle>
            <AlertDescription>
              <p>It changed after you started editing (another tab?). Load the saved description to keep working from it — your unsaved edits here are discarded.</p>
              <Button
                type="button"
                variant="outline"
                className="mt-2 h-11 px-4 lg:h-8 lg:px-2.5"
                onClick={() => {
                  focusAfter({ kind: "load-saved" });
                  setForm(loadSaved(incoming));
                }}
              >
                Load the saved description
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
            disabled={saving || !dirty}
            aria-disabled={saving || !dirty}
          >
            {saving ? (
              <>
                <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                Saving…
              </>
            ) : (
              "Save description"
            )}
          </Button>
          <span className="text-xs text-muted-foreground">{dirty ? "Unsaved changes" : "Saving is free."}</span>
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
                  disabled={acting}
                  aria-disabled={acting}
                  aria-describedby={`${idPrefix}-cancel-hint`}
                  onClick={() => run("cancel", () => cancelMediaJobAction({ jobId: job.id }), { kind: "cancel" })}
                >
                  {busy("cancel") ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
                  {busy("cancel") ? "Cancelling…" : "Cancel generation"}
                </Button>
                <p id={`${idPrefix}-cancel-hint`} className="mt-1 text-xs">
                  {CANCEL_HINT}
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
          aria-describedby={gate.reason || gate.insufficient ? `${idPrefix}-generate-blocked` : `${idPrefix}-generate-left`}
          data-card-focus="generate"
        >
          {/* The visible label starts the accessible name (WCAG 2.5.3); the character's name is added for screen readers. */}
          {starting ? (
            <>
              <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              Starting…<span className="sr-only"> a reference image of {name}</span>
            </>
          ) : (
            <>
              <Sparkles aria-hidden="true" />
              Generate reference<span className="sr-only"> image of {name}</span>
              <span className="font-normal opacity-80"> · {creditsLabel(cost)}</span>
            </>
          )}
        </Button>
        {gate.insufficient ? (
          <p id={`${idPrefix}-generate-blocked`} className="flex gap-2 text-sm text-muted-foreground">
            <Coins className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>
              Not enough credits: a reference image costs {creditsLabel(cost)} and you have {creditsLabel(balance ?? 0)}.{" "}
              <CreditTopUpHint path={creditPath} />
            </span>
          </p>
        ) : gate.reason ? (
          <p id={`${idPrefix}-generate-blocked`} className="text-sm text-muted-foreground">
            {gate.reason}
          </p>
        ) : null}
        <p id={`${idPrefix}-generate-left`} className="text-xs text-muted-foreground tabular-nums">
          {left} of {MEDIA_LIMITS.regenerationsPerSubject} generations left for {name}.
        </p>
      </div>

      {references.length > 0 ? (
        <div className="space-y-3">
          <h4 className="text-sm font-medium">Reference images</h4>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {references.map((image, index) => (
              <ReferenceTile
                key={image.id}
                image={image}
                label={`${name} — reference image ${references.length - index}`}
                approved={image.id === approvedId}
                hasApproved={approvedId !== null}
                disabled={acting}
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
              />
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">{DISCLAIMER}</p>
        </div>
      ) : (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <ImageIcon className="size-4 shrink-0" aria-hidden="true" />
          No reference images yet.
        </p>
      )}
    </li>
  );
}

function ReferenceTile({
  image,
  label,
  approved,
  hasApproved,
  disabled,
  approving,
  clearing,
  onApprove,
  onClear,
}: {
  image: CharacterReferenceImage;
  label: string;
  approved: boolean;
  hasApproved: boolean;
  disabled: boolean;
  approving: boolean;
  clearing: boolean;
  onApprove: () => void;
  onClear: () => void;
}) {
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
            Approved reference
          </Badge>
        ) : null}
        <Button
          type="button"
          variant={approved ? "ghost" : "outline"}
          className={cn("h-11 px-3 lg:h-7 lg:px-2.5 lg:text-[0.8rem]", !approved && "w-full")}
          data-card-focus={`tile:${image.id}`}
          disabled={disabled}
          aria-disabled={disabled}
          onClick={approved ? onClear : onApprove}
        >
          {(approved ? clearing : approving) ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
          {approved ? (
            <>
              Clear approval<span className="sr-only"> of {label}</span>
            </>
          ) : (
            <>
              {hasApproved ? "Use this instead" : "Approve"}
              <span className="sr-only"> {label}</span>
            </>
          )}
        </Button>
      </div>
    </li>
  );
}
