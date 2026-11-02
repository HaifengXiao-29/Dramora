"use client";

import { BadgeCheck, CircleAlert, Clapperboard, Coins, Download, ImageIcon, Loader2, Sparkles, Trash2, TriangleAlert, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useRef, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";

import { CreditTopUpHint } from "@/components/credits/credit-top-up-hint";
import { FieldError } from "@/components/forms/form-fields";
import { joined, sentenceGap } from "@/components/media/labels";
import {
  KEYFRAME_COST,
  audioInline,
  audioLabel,
  clipCost,
  clipGenerateState,
  creditsLabel,
  durationLabel,
  focusAfterShotAction,
  focusFirst,
  keyframeGenerateState,
  measuredDuration,
  shotGenerationsLeft,
  shotCancelHint,
  shotJobStatusCopy,
  shotRemovalFocusOrder,
  type ShotAction,
  type ShotFocusTarget,
  type ShotGenerateState,
  type ShotStatusCopy,
  type VideoProviderKind,
} from "@/components/media/shot-labels";
import { afterShotSave, editShot, initialShotForm, isShotDirty, receiveShot, shotChangedElsewhere, type ShotSnapshot } from "@/components/media/shot-form";
import { ShotLocationField, ShotLocationLine, shotLocationLine } from "@/components/media/shot-location";
import { newRequestId } from "@/components/stories/request-id";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { MEDIA_LIMITS, VIDEO_AUDIO_MODES, VIDEO_DURATIONS, type VideoAudioMode } from "@/lib/config/media";
import type { ShotClip, ShotJob, ShotJobKind, ShotKeyframe, ShotLocationChoice, ShotMedia } from "@/lib/db/media";
import type { AppI18n } from "@/lib/i18n/app";
import { useAppI18n } from "@/lib/i18n/app-client";
import { t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";
import {
  approveKeyframeAction,
  cancelMediaJobAction,
  removeShotAction,
  selectTakeAction,
  startClipAction,
  startKeyframeAction,
  updateShotAction,
  type MediaActionResult,
  type UpdateShotState,
} from "@/lib/media/actions";
import { cn } from "@/lib/utils";

/**
 * One shot of the pinned script version: its direction (prompt, clip length,
 * sound — free to edit), its keyframes (paid; approve the one the clip
 * starts from), and its clips (paid; gated on an approved keyframe), each
 * take previewed and downloaded through the same-origin, session-checked
 * asset route, one of them selected as the shot's take.
 *
 * Revisions: the form starts from the saved direction and sends its
 * revision with every save and every keyframe or clip start, so a direction
 * edited meanwhile (another tab) is never overwritten, priced or generated
 * from unseen — the server refuses with SHOT_CHANGED. A newer saved
 * direction replaces the form only while it has no unsaved changes;
 * otherwise the card offers to load it. Generating needs the edits saved
 * first (the server generates from what is saved).
 *
 * Request ids: a start gets a fresh id unless it repeats an attempt whose
 * answer never arrived (dropped connection) — then it reuses it, so the
 * server replays the job instead of charging again. Any answer retires it.
 *
 * Focus: after each action focus moves to a stable element of the card
 * (focusAfterShotAction(): data-shot-focus targets, the heading as fallback),
 * and each keyframe and take keeps one button whatever its label. A removed
 * card goes away, so focus leaves it first (shotRemovalFocusOrder(): the next
 * or previous shot of the scene, the add-shot form, the section heading).
 *
 * Copy: the page's language (useAppI18n(), the `media` dictionary); `title`
 * and `sceneLabel` come translated from the section. The server's messages
 * (toasts, field errors) are shown as they arrive.
 */

export type ShotCardCharacter = {
  id: string;
  name: string;
  /** Has an approved reference; null when the profiles couldn't be read (the server decides then). */
  approved: boolean | null;
};

export type ShotCardProps = {
  entry: ShotMedia;
  /** The shot's place in its scene, e.g. "Shot 2" (in the page's language). */
  title: string;
  /** Its scene, e.g. "Scene 3 · Town archive · Day" (part of accessible names). */
  sceneLabel: string;
  characters: readonly ShotCardCharacter[];
  /** Current balance, or null when it couldn't be read (the server still checks). */
  balance: number | null;
  /** How this user can get more credits right now (getCreditTopUpPath() on the server). */
  creditPath: CreditTopUpPath;
  /** Who makes the clips (the server's answer). */
  videoProvider: VideoProviderKind;
  /** The story page, where character references are approved. */
  storyHref: string;
  /** The shots next to this one in its scene (ids), where focus goes after it was removed. */
  neighbours: { next: string | null; previous: string | null };
  /**
   * The story's locations (R-15 phase 4): the card shows the shot's and its form can change it. Absent or null
   * (none, or unreadable): no location field — a save then keeps the shot's location as it is.
   */
  locations?: readonly ShotLocationChoice[] | null;
};

const initialSave: UpdateShotState = { status: "idle" };

function snapshotOf(entry: ShotMedia): ShotSnapshot {
  const { shot } = entry;
  return { revision: shot.revision, prompt: shot.prompt, durationSeconds: shot.durationSeconds, audioMode: shot.audioMode, locationId: shot.locationId };
}

export function ShotCard({ entry, title, sceneLabel, characters, balance, creditPath, videoProvider, storyHref, neighbours, locations }: ShotCardProps) {
  const i18n = useAppI18n();
  const m = i18n.m.media;
  const router = useRouter();
  const { shot } = entry;
  const incoming = snapshotOf(entry);
  const idPrefix = `shot-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const name = t(m.shotCard.name, { scene: sceneLabel, shot: title });

  // The saved direction the form started from (its revision goes with every save and start) and the edits.
  const [form, setForm] = useState(() => initialShotForm(incoming));
  // A newer saved direction arrived (a save here, another tab, a refresh): taken unless there are unsaved edits —
  // also once edits made meanwhile were undone. receiveShot answers the same state when there's nothing to take.
  const received = receiveShot(form, incoming);
  if (received !== form) setForm(received);
  const { base, draft } = form;
  const dirty = isShotDirty(form);

  // Where keyboard focus goes after the running action (see focusAfterShotAction).
  const cardRef = useRef<HTMLLIElement>(null);
  const pendingFocus = useRef<ShotFocusTarget | null>(null);
  const focusAfter = (action: ShotAction) => {
    pendingFocus.current = focusAfterShotAction(action);
  };

  const [saveState, saveAction, saving] = useActionState(
    async (previous: UpdateShotState, formData: FormData): Promise<UpdateShotState> => {
      let state: UpdateShotState;
      try {
        state = await updateShotAction(previous, formData);
      } catch {
        focusAfter({ kind: "save", ok: false });
        toast.error(m.shotCard.saveConnectionError);
        return { status: "error", message: m.shotCard.saveConnectionError };
      }
      focusAfter({ kind: "save", ok: state.status === "success" });
      if (state.status === "success" && state.saved) {
        const { revision, prompt, durationSeconds, audioMode, locationId } = state.saved;
        setForm((current) => afterShotSave(current, { revision, prompt, durationSeconds, audioMode, locationId }));
        toast.success(state.message ?? m.shotCard.saved);
      } else {
        toast.error(state.message ?? m.shotCard.saveConnectionError);
        // e.g. edited in another tab: show the newer direction (the edits stay, with an offer to load it).
        router.refresh();
      }
      return state;
    },
    initialSave,
  );

  const [starting, startTransition] = useTransition();
  const [startingKind, setStartingKind] = useState<ShotJobKind | null>(null);
  const attempts = useRef<Partial<Record<ShotJobKind, { id: string; fingerprint: string }>>>({});
  const [acting, startAction] = useTransition();
  const [actingKey, setActingKey] = useState<string | null>(null);

  // Once nothing runs any more (the card shows the result), focus moves to where the last action asked.
  useEffect(() => {
    if (acting || starting || saving || pendingFocus.current === null) return;
    const target = pendingFocus.current;
    pendingFocus.current = null;
    const elements = Array.from(cardRef.current?.querySelectorAll<HTMLElement>("[data-shot-focus]") ?? []);
    for (const key of [target, "heading"]) {
      const element = elements.find((candidate) => candidate.dataset.shotFocus === key);
      element?.focus();
      if (element && document.activeElement === element) return;
    }
  });

  const keyframeIds = new Set(entry.keyframes.map((image) => image.id));
  const approvedKeyframe = shot.keyframeAssetId && keyframeIds.has(shot.keyframeAssetId) ? shot.keyframeAssetId : null;
  const selectedTake = shot.selectedTakeAssetId && entry.takes.some((take) => take.id === shot.selectedTakeAssetId) ? shot.selectedTakeAssetId : null;
  const missingReferences = characters.filter((character) => character.approved === false).map((character) => character.name);
  const locationLine = locations ? shotLocationLine(locations, base.locationId, i18n) : null;
  const clipPrice = clipCost(base.durationSeconds, base.audioMode);

  const keyframeGate = keyframeGenerateState(
    {
      dirty,
      missingReferences,
      job: entry.keyframeJob,
      used: entry.keyframesUsed,
      balance,
      cost: KEYFRAME_COST,
    },
    i18n,
  );
  const clipGate = clipGenerateState(
    {
      dirty,
      // The server checks the approved keyframe (ready, this shot's) again before charging.
      keyframeApproved: approvedKeyframe !== null,
      job: entry.clipJob,
      used: entry.clipsUsed,
      balance,
      cost: clipPrice,
    },
    i18n,
  );
  const fieldErrors = saveState.status === "error" ? saveState.fieldErrors : undefined;
  const staleEdits = !saving && shotChangedElsewhere(form, incoming);

  function generate(kind: ShotJobKind) {
    const gate = kind === "keyframe" ? keyframeGate : clipGate;
    if (starting || gate.reason !== null || gate.insufficient) return;
    const fingerprint = `${shot.id}:${base.revision}`;
    if (attempts.current[kind]?.fingerprint !== fingerprint) attempts.current[kind] = { id: newRequestId(), fingerprint };
    const request = { requestId: (attempts.current[kind] as { id: string }).id, shotId: shot.id, shotRevision: base.revision };
    setStartingKind(kind);
    startTransition(async () => {
      let result: MediaActionResult;
      try {
        result = kind === "keyframe" ? await startKeyframeAction(request) : await startClipAction(request);
      } catch {
        // The request may or may not have reached the server: keep the id so a retry replays it.
        focusAfter({ kind: "generate", job: kind, ok: false });
        toast.error(m.shared.startConnectionError);
        router.refresh();
        return;
      }
      // The server answered: the next click is a new request.
      delete attempts.current[kind];
      focusAfter({ kind: "generate", job: kind, ok: result.status === "ok" });
      if (result.status === "ok") toast.success(result.message);
      else toast.error(result.message);
    });
  }

  /** Runs a card action; `onOk` replaces the focus move when it succeeded (a removal: the card goes away). */
  function run(key: string, action: () => Promise<MediaActionResult>, then: ShotAction, onOk?: () => void) {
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
      if (result.status === "ok" && onOk) onOk();
      else focusAfter(then);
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
    <li ref={cardRef} className="flex min-w-0 flex-col gap-5 rounded-lg border p-4" aria-labelledby={`${idPrefix}-title`} data-shot-id={shot.id}>
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h4 id={`${idPrefix}-title`} className="font-semibold outline-none" tabIndex={-1} data-shot-focus="heading">
            {title}
            <span className="sr-only">{joined("", t(m.shared.srOf, { label: sceneLabel }), i18n)}</span>
          </h4>
          <Badge variant="secondary">
            {durationLabel(base.durationSeconds, i18n)} · {audioLabel(base.audioMode, i18n)}
          </Badge>
          {approvedKeyframe ? (
            <Badge variant="outline">
              <BadgeCheck aria-hidden="true" />
              {m.shotCard.keyframeApproved}
            </Badge>
          ) : null}
          {selectedTake ? (
            <Badge variant="outline">
              <BadgeCheck aria-hidden="true" />
              {m.shotCard.takeSelected}
            </Badge>
          ) : null}
        </div>
        <p className="text-sm text-muted-foreground">
          {characters.length > 0
            ? rich(m.shotCard.characters, {
                // The names are data: the tag only marks where they go (they never pass through the template).
                names: () => (
                  <span className="text-foreground">
                    {characters.map((character) => character.name).reduce((first, second) => t(m.shared.list, { first, second }))}
                  </span>
                ),
              })
            : m.shotCard.noCharacters}
        </p>
        {locationLine ? <ShotLocationLine line={locationLine} /> : null}
      </div>

      <form action={saveAction} className="space-y-4" noValidate aria-busy={saving}>
        <input type="hidden" name="shotId" value={shot.id} />
        <input type="hidden" name="shotRevision" value={base.revision} />
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-prompt`}>{m.shared.prompt}</Label>
          <p id={`${idPrefix}-prompt-hint`} className="text-xs text-muted-foreground">
            {m.shotCard.promptHint}
          </p>
          <Textarea
            id={`${idPrefix}-prompt`}
            name="prompt"
            data-shot-focus="prompt"
            rows={4}
            maxLength={MEDIA_LIMITS.promptMaxChars}
            value={draft.prompt}
            onChange={(event) => {
              const value = event.target.value;
              setForm((current) => editShot(current, { prompt: value }));
            }}
            disabled={saving}
            className="min-h-20 resize-y leading-relaxed"
            aria-invalid={fieldErrors?.prompt?.length ? true : undefined}
            aria-describedby={[fieldErrors?.prompt?.length ? `${idPrefix}-prompt-error` : null, `${idPrefix}-prompt-hint`, `${idPrefix}-prompt-count`]
              .filter(Boolean)
              .join(" ")}
          />
          <FieldError id={`${idPrefix}-prompt-error`} errors={fieldErrors?.prompt} />
          <p id={`${idPrefix}-prompt-count`} className="text-xs text-muted-foreground tabular-nums">
            {t(m.shared.characterCount, { count: draft.prompt.length, max: MEDIA_LIMITS.promptMaxChars })}
          </p>
        </div>

        {locations ? (
          <ShotLocationField
            id={`${idPrefix}-location`}
            choices={locations}
            value={draft.locationId}
            onChange={(locationId) => setForm((current) => editShot(current, { locationId }))}
            disabled={saving}
          />
        ) : null}

        <div className="flex flex-wrap gap-x-8 gap-y-4">
          <ChoiceGroup
            idPrefix={`${idPrefix}-duration`}
            legend={m.shared.clipLength}
            name="durationSeconds"
            value={String(draft.durationSeconds)}
            options={VIDEO_DURATIONS.map((seconds) => ({ value: String(seconds), label: t(m.shared.seconds, { seconds }) }))}
            disabled={saving}
            errors={fieldErrors?.durationSeconds}
            onChange={(value) => setForm((current) => editShot(current, { durationSeconds: Number(value) }))}
          />
          <ChoiceGroup
            idPrefix={`${idPrefix}-audio`}
            legend={m.shared.sound}
            name="audioMode"
            value={draft.audioMode}
            options={VIDEO_AUDIO_MODES.map((mode) => ({ value: mode, label: audioLabel(mode, i18n) }))}
            disabled={saving}
            errors={fieldErrors?.audioMode}
            onChange={(value) => setForm((current) => editShot(current, { audioMode: value as VideoAudioMode }))}
          />
        </div>

        {staleEdits ? (
          <Alert role="status">
            <CircleAlert />
            <AlertTitle>{m.shotCard.stale.title}</AlertTitle>
            <AlertDescription>
              <p>{m.shotCard.stale.body}</p>
              <Button
                type="button"
                variant="outline"
                className="mt-2 h-11 px-4 lg:h-8 lg:px-2.5"
                onClick={() => {
                  focusAfter({ kind: "load-saved" });
                  setForm(initialShotForm(incoming));
                }}
              >
                {m.shotCard.stale.load}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="submit"
            variant="outline"
            className="h-11 px-4 lg:h-8 lg:px-2.5"
            data-shot-focus="save"
            disabled={saving || !dirty}
            aria-disabled={saving || !dirty}
          >
            {saving ? (
              <>
                <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                {m.shared.saving}
              </>
            ) : (
              <>
                {m.shotCard.save}
                <span className="sr-only">{joined("", t(m.shared.srOf, { label: name }), i18n)}</span>
              </>
            )}
          </Button>
          <span className="text-xs text-muted-foreground">{dirty ? m.shared.unsaved : m.shared.savingFree}</span>
        </div>
      </form>

      <section aria-labelledby={`${idPrefix}-keyframe-heading`} className="space-y-3 border-t pt-4">
        <div className="space-y-1">
          <h5 id={`${idPrefix}-keyframe-heading`} className="text-sm font-semibold">
            {m.shared.keyframe}
          </h5>
          <p className="text-xs text-muted-foreground">{m.shotCard.keyframeHint}</p>
        </div>
        <JobStatus
          copy={shotJobStatusCopy(entry.keyframeJob, "keyframe", videoProvider, i18n)}
          job={entry.keyframeJob}
          kind="keyframe"
          idPrefix={idPrefix}
          acting={acting}
          cancelling={busy("cancel:keyframe")}
          onCancel={(job) => run("cancel:keyframe", () => cancelMediaJobAction({ jobId: job.id }), { kind: "cancel", job: "keyframe" })}
          i18n={i18n}
        />
        <GenerateButton
          kind="keyframe"
          idPrefix={idPrefix}
          label={m.shotCard.generateKeyframe}
          srName={name}
          cost={KEYFRAME_COST}
          gate={keyframeGate}
          starting={starting && startingKind === "keyframe"}
          disabled={starting}
          balance={balance}
          creditPath={creditPath}
          leftText={t(m.shotCard.keyframesLeft, { left: shotGenerationsLeft(entry.keyframesUsed), limit: MEDIA_LIMITS.regenerationsPerSubject })}
          notEnough={m.shotCard.notEnoughKeyframe}
          onClick={() => generate("keyframe")}
          blockedExtra={
            missingReferences.length > 0 && !dirty ? (
              <>
                {sentenceGap(i18n)}
                {rich(m.shotCard.openStory, {
                  link: (text) => (
                    <Link href={storyHref} className="font-medium text-foreground underline underline-offset-4">
                      {text}
                    </Link>
                  ),
                })}
              </>
            ) : null
          }
          i18n={i18n}
        />
        {entry.keyframes.length > 0 ? (
          <div className="space-y-2">
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label={t(m.shotCard.keyframes, { name })}>
              {entry.keyframes.map((image, index) => (
                <KeyframeTile
                  key={image.id}
                  image={image}
                  label={t(m.shotCard.keyframeLabel, { name, number: entry.keyframes.length - index })}
                  approved={image.id === approvedKeyframe}
                  hasApproved={approvedKeyframe !== null}
                  disabled={acting}
                  busy={busy(`keyframe:${image.id}`)}
                  onToggle={(approved) =>
                    run(
                      `keyframe:${image.id}`,
                      () => approveKeyframeAction({ shotId: shot.id, assetId: approved ? null : image.id }),
                      { kind: "approve-keyframe", assetId: image.id },
                    )
                  }
                  i18n={i18n}
                />
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">{m.shotCard.keyframeDisclaimer}</p>
          </div>
        ) : (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <ImageIcon className="size-4 shrink-0" aria-hidden="true" />
            {m.shotCard.noKeyframes}
          </p>
        )}
      </section>

      <section aria-labelledby={`${idPrefix}-clip-heading`} className="space-y-3 border-t pt-4">
        <div className="space-y-1">
          <h5 id={`${idPrefix}-clip-heading`} className="text-sm font-semibold">
            {m.shared.clip}
          </h5>
          <p className="text-xs text-muted-foreground">
            {t(m.shotCard.clipHint, { duration: durationLabel(base.durationSeconds, i18n), audio: audioInline(base.audioMode, i18n) })}
          </p>
        </div>
        <JobStatus
          copy={shotJobStatusCopy(entry.clipJob, "video_clip", videoProvider, i18n)}
          job={entry.clipJob}
          kind="video_clip"
          idPrefix={idPrefix}
          acting={acting}
          cancelling={busy("cancel:video_clip")}
          onCancel={(job) => run("cancel:video_clip", () => cancelMediaJobAction({ jobId: job.id }), { kind: "cancel", job: "video_clip" })}
          i18n={i18n}
        />
        <GenerateButton
          kind="video_clip"
          idPrefix={idPrefix}
          label={m.shotCard.generateClip}
          srName={name}
          cost={clipPrice}
          gate={clipGate}
          starting={starting && startingKind === "video_clip"}
          disabled={starting}
          balance={balance}
          creditPath={creditPath}
          leftText={t(m.shotCard.clipsLeft, { left: shotGenerationsLeft(entry.clipsUsed), limit: MEDIA_LIMITS.regenerationsPerSubject })}
          notEnough={m.shotCard.notEnoughClip}
          onClick={() => generate("video_clip")}
          blockedExtra={null}
          i18n={i18n}
        />
        {entry.takes.length > 0 ? (
          <ul className="grid gap-4 sm:grid-cols-2" aria-label={t(m.shotCard.takes, { name })}>
            {entry.takes.map((take, index) => (
              <TakeTile
                key={take.id}
                take={take}
                label={t(m.shotCard.take.label, { name, number: entry.takes.length - index })}
                number={entry.takes.length - index}
                selected={take.id === selectedTake}
                hasSelected={selectedTake !== null}
                disabled={acting}
                busy={busy(`take:${take.id}`)}
                onToggle={(selected) =>
                  run(`take:${take.id}`, () => selectTakeAction({ shotId: shot.id, assetId: selected ? null : take.id }), {
                    kind: "select-take",
                    assetId: take.id,
                  })
                }
                i18n={i18n}
              />
            ))}
          </ul>
        ) : (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Clapperboard className="size-4 shrink-0" aria-hidden="true" />
            {m.shotCard.noClips}
          </p>
        )}
      </section>

      {entry.hasJobs ? null : (
        <div className="border-t pt-4">
          <Button
            type="button"
            variant="ghost"
            className="h-11 px-3 text-muted-foreground lg:h-8 lg:px-2.5"
            data-shot-focus="remove"
            disabled={acting}
            aria-disabled={acting}
            onClick={() =>
              run("remove", () => removeShotAction({ shotId: shot.id }), { kind: "remove" }, () => {
                // The card goes away with the refreshed page: focus leaves it now, or it would drop to the page.
                focusFirst(document, shotRemovalFocusOrder(neighbours));
              })
            }
          >
            {busy("remove") ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Trash2 aria-hidden="true" />}
            {m.shotCard.remove}
            <span className="sr-only">{joined("", t(m.shared.srTarget, { label: name }), i18n)}</span>
          </Button>
          <p className="mt-1 text-xs text-muted-foreground">{m.shotCard.removeHint}</p>
        </div>
      )}
    </li>
  );
}

function ChoiceGroup({
  idPrefix,
  legend,
  name,
  value,
  options,
  disabled,
  errors,
  onChange,
}: {
  idPrefix: string;
  legend: string;
  name: string;
  value: string;
  options: { value: string; label: string }[];
  disabled: boolean;
  errors?: string[];
  onChange: (value: string) => void;
}) {
  return (
    <fieldset className="space-y-2" aria-describedby={errors?.length ? `${idPrefix}-error` : undefined}>
      <legend className="text-sm font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {options.map((option) => (
          <label key={option.value} htmlFor={`${idPrefix}-${option.value}`} className="flex min-h-11 items-center gap-2 text-sm lg:min-h-8">
            <input
              id={`${idPrefix}-${option.value}`}
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
              disabled={disabled}
              className="size-4 accent-primary"
            />
            {option.label}
          </label>
        ))}
      </div>
      <FieldError id={`${idPrefix}-error`} errors={errors} />
    </fieldset>
  );
}

function JobStatus({
  copy,
  job,
  kind,
  idPrefix,
  acting,
  cancelling,
  onCancel,
  i18n,
}: {
  copy: ShotStatusCopy | null;
  job: ShotJob | null;
  kind: ShotJobKind;
  idPrefix: string;
  acting: boolean;
  cancelling: boolean;
  onCancel: (job: ShotJob) => void;
  i18n: AppI18n;
}) {
  if (!copy || !job) return null;
  const m = i18n.m.media;
  return (
    <Alert
      role="status"
      variant={copy.tone === "failed" ? "destructive" : "default"}
      tabIndex={-1}
      data-shot-focus={`status:${kind}`}
      className="outline-none"
    >
      {copy.tone === "progress" ? (
        <Loader2 className="animate-spin motion-reduce:animate-none" />
      ) : copy.tone === "failed" ? (
        <TriangleAlert />
      ) : (
        <X />
      )}
      <AlertTitle>{copy.title}</AlertTitle>
      <AlertDescription>
        <p>{copy.description}</p>
        {copy.cancellable ? (
          <>
            <Button
              type="button"
              variant="outline"
              className="mt-2 h-11 px-4 lg:h-8 lg:px-2.5"
              disabled={acting}
              aria-disabled={acting}
              aria-describedby={`${idPrefix}-${kind}-cancel-hint`}
              onClick={() => onCancel(job)}
            >
              {cancelling ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
              {cancelling ? m.shared.cancelling : kind === "keyframe" ? m.shotCard.cancelKeyframe : m.shotCard.cancelClip}
            </Button>
            <p id={`${idPrefix}-${kind}-cancel-hint`} className="mt-1 text-xs">
              {shotCancelHint(i18n)}
            </p>
          </>
        ) : copy.noCancel ? (
          <p className="mt-1 text-xs">{copy.noCancel}</p>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

function GenerateButton({
  kind,
  idPrefix,
  label,
  srName,
  cost,
  gate,
  starting,
  disabled,
  balance,
  creditPath,
  leftText,
  notEnough,
  onClick,
  blockedExtra,
  i18n,
}: {
  kind: ShotJobKind;
  idPrefix: string;
  label: string;
  srName: string;
  cost: number | null;
  gate: ShotGenerateState;
  starting: boolean;
  disabled: boolean;
  balance: number | null;
  creditPath: CreditTopUpPath;
  /** "3 of 5 keyframe generations left for this shot." */
  leftText: string;
  /** The "not enough credits" sentence's template ({cost}, {balance}). */
  notEnough: string;
  onClick: () => void;
  blockedExtra: ReactNode;
  i18n: AppI18n;
}) {
  const m = i18n.m.media.shared;
  const blocked = gate.reason !== null || gate.insufficient;
  const off = disabled || blocked;
  return (
    <div className="space-y-2">
      <Button
        type="button"
        // Wraps instead of overflowing the card on narrow screens.
        className="h-auto min-h-11 max-w-full whitespace-normal px-4 py-2 lg:min-h-8 lg:px-2.5 lg:py-1"
        onClick={onClick}
        disabled={off}
        aria-disabled={off}
        aria-describedby={blocked ? `${idPrefix}-${kind}-blocked` : `${idPrefix}-${kind}-left`}
        data-shot-focus={`generate:${kind}`}
      >
        {/* The visible label starts the accessible name (WCAG 2.5.3); the shot is added for screen readers. */}
        {starting ? (
          <>
            <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {m.starting}
            <span className="sr-only">{joined("", t(m.srTarget, { label: srName }), i18n)}</span>
          </>
        ) : (
          <>
            <Sparkles aria-hidden="true" />
            {label}
            <span className="sr-only">{joined("", t(m.srFor, { label: srName }), i18n)}</span>
            {cost !== null ? <span className="font-normal opacity-80"> · {creditsLabel(cost, i18n)}</span> : null}
          </>
        )}
      </Button>
      {gate.insufficient && cost !== null ? (
        <p id={`${idPrefix}-${kind}-blocked`} className="flex gap-2 text-sm text-muted-foreground">
          <Coins className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>
            {t(notEnough, { cost: creditsLabel(cost, i18n), balance: creditsLabel(balance ?? 0, i18n) })}
            {sentenceGap(i18n)}
            <CreditTopUpHint path={creditPath} i18n={i18n} />
          </span>
        </p>
      ) : gate.reason ? (
        <p id={`${idPrefix}-${kind}-blocked`} className="text-sm text-muted-foreground">
          {gate.reason}
          {blockedExtra}
        </p>
      ) : null}
      <p id={`${idPrefix}-${kind}-left`} className="text-xs text-muted-foreground tabular-nums">
        {leftText}
      </p>
    </div>
  );
}

function KeyframeTile({
  image,
  label,
  approved,
  hasApproved,
  disabled,
  busy,
  onToggle,
  i18n,
}: {
  image: ShotKeyframe;
  label: string;
  approved: boolean;
  hasApproved: boolean;
  disabled: boolean;
  busy: boolean;
  onToggle: (approved: boolean) => void;
  i18n: AppI18n;
}) {
  const m = i18n.m.media;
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
            {m.shotCard.approvedKeyframe}
          </Badge>
        ) : null}
        <Button
          type="button"
          variant={approved ? "ghost" : "outline"}
          className={cn("h-11 px-3 lg:h-7 lg:px-2.5 lg:text-[0.8rem]", !approved && "w-full")}
          data-shot-focus={`keyframe:${image.id}`}
          disabled={disabled}
          aria-disabled={disabled}
          onClick={() => onToggle(approved)}
        >
          {busy ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
          {approved ? (
            <>
              {m.shared.clearApproval}
              <span className="sr-only">{joined("", t(m.shared.srOf, { label }), i18n)}</span>
            </>
          ) : (
            <>
              {hasApproved ? m.shared.useInstead : m.shared.approve}
              <span className="sr-only">{joined("", t(m.shared.srTarget, { label }), i18n)}</span>
            </>
          )}
        </Button>
      </div>
    </li>
  );
}

function TakeTile({
  take,
  label,
  number,
  selected,
  hasSelected,
  disabled,
  busy,
  onToggle,
  i18n,
}: {
  take: ShotClip;
  label: string;
  number: number;
  selected: boolean;
  hasSelected: boolean;
  disabled: boolean;
  busy: boolean;
  onToggle: (selected: boolean) => void;
  i18n: AppI18n;
}) {
  const m = i18n.m.media;
  const copy = m.shotCard.take;
  const src = `/api/media/assets/${take.id}`;
  const length = measuredDuration(take.durationMs, i18n);
  // "Take 2 · 8.0 s · silent": the parts that are known.
  const details = [
    t(copy.number, { number }),
    length,
    take.hasAudio === null ? null : audioInline(take.hasAudio ? "native" : "off", i18n),
  ].filter((part): part is string => Boolean(part));
  return (
    <li className="min-w-0 space-y-2">
      <div className={cn("overflow-hidden rounded-lg border bg-black", selected && "ring-2 ring-brand")}>
        {/* Same-origin, session-checked route (Range requests supported); only metadata loads until played. */}
        <video
          controls
          playsInline
          preload="metadata"
          src={src}
          width={take.width}
          height={take.height}
          aria-label={label}
          className="aspect-[9/16] h-auto w-full object-contain"
        >
          <a href={`${src}?download=1`}>{t(copy.download, { label })}</a>
        </video>
      </div>
      <p className="text-xs text-muted-foreground tabular-nums">{details.join(" · ")}</p>
      {/* One select button per take whatever its label, so it keeps keyboard focus when the selection changes. */}
      <div className="flex flex-wrap items-center gap-2">
        {selected ? (
          <Badge>
            <BadgeCheck aria-hidden="true" />
            {copy.selected}
          </Badge>
        ) : null}
        <Button
          type="button"
          variant={selected ? "ghost" : "outline"}
          className="h-11 px-3 lg:h-7 lg:px-2.5 lg:text-[0.8rem]"
          data-shot-focus={`take:${take.id}`}
          disabled={disabled}
          aria-disabled={disabled}
          onClick={() => onToggle(selected)}
        >
          {busy ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : null}
          {selected ? (
            <>
              {copy.clearSelection}
              <span className="sr-only">{joined("", t(m.shared.srOf, { label }), i18n)}</span>
            </>
          ) : (
            <>
              {hasSelected ? copy.useInstead : copy.select}
              <span className="sr-only">{joined("", t(m.shared.srTarget, { label }), i18n)}</span>
            </>
          )}
        </Button>
        <Button asChild variant="outline" className="h-11 px-3 lg:h-7 lg:px-2.5 lg:text-[0.8rem]">
          <a href={`${src}?download=1`} download>
            <Download aria-hidden="true" />
            {copy.downloadButton}
            <span className="sr-only">{joined("", t(m.shared.srTarget, { label }), i18n)}</span>
          </a>
        </Button>
      </div>
    </li>
  );
}
