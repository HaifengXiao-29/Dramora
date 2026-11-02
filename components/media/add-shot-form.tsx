"use client";

import { Loader2, Plus } from "lucide-react";
import { useActionState, useId, useState } from "react";
import { toast } from "sonner";

import { FieldError } from "@/components/forms/form-fields";
import { joined } from "@/components/media/labels";
import { ShotLocationField } from "@/components/media/shot-location";
import {
  KEYFRAME_COST,
  SHOTS_FOCUS,
  audioInline,
  audioLabel,
  clipCost,
  creditsLabel,
  defaultCharacters,
  type ShotScene,
} from "@/components/media/shot-labels";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { MEDIA_LIMITS, VIDEO_AUDIO_MODES, VIDEO_DURATIONS, type VideoAudioMode } from "@/lib/config/media";
import type { ShotLocations } from "@/lib/db/media";
import { useAppI18n } from "@/lib/i18n/app-client";
import { plural, t } from "@/lib/i18n/format";
import { createShotAction, type CreateShotState } from "@/lib/media/actions";

/**
 * Adds a shot (free) to a scene of the pinned script version. The prompt
 * starts from the scene's visual direction and first action lines (until the
 * user edits it, choosing another scene starts it again); the characters are
 * the scene's, and only those with an approved reference can be chosen (up
 * to three; fixed once the shot is added). The clip length and sound set the
 * clip's price, shown before anything is generated. The server checks the
 * version, the scene, the characters and the shot limit again. The scenes'
 * labels and the characters' reasons come in the page's language
 * (shotScenes(…, i18n) on the server); the form's own copy from useAppI18n().
 *
 * Locations (review item R-15, phase 4): with `locations`, the form also
 * has the shot's location, chosen from the scene's location on the story
 * page to start with (again for another scene, until the user picks one).
 */

export type AddShotFormProps = {
  /** The pinned version (a completed, generated one). */
  episodeVersionId: string;
  scenes: readonly ShotScene[];
  /** Shots this version can still take (MEDIA_LIMITS.shotsPerVersion). */
  remaining: number;
  /** The story's locations and the version's scene mappings (R-15 phase 4); absent or null: no location field. */
  locations?: ShotLocations | null;
};

const initialState: CreateShotState = { status: "idle" };

type Draft = {
  sceneNumber: number;
  prompt: string;
  /** The user changed the prompt (choosing another scene keeps it then). */
  promptEdited: boolean;
  durationSeconds: number;
  audioMode: VideoAudioMode;
  characterIds: string[];
  /** The shot's location, or null. */
  locationId: string | null;
  /** The user chose the location (choosing another scene keeps it then). */
  locationEdited: boolean;
};

/** The scene's mapped location, when it is one of the choices. */
function sceneLocation(locations: ShotLocations | null | undefined, sceneNumber: number): string | null {
  const id = locations?.sceneLocations[sceneNumber] ?? null;
  return id !== null && locations?.locations.some((location) => location.id === id) ? id : null;
}

function draftFor(scene: ShotScene | undefined, locations: ShotLocations | null | undefined, previous?: Draft): Draft {
  const sceneNumber = scene?.number ?? 1;
  return {
    locationId: previous?.locationEdited ? previous.locationId : sceneLocation(locations, sceneNumber),
    locationEdited: previous?.locationEdited ?? false,
    sceneNumber: scene?.number ?? 1,
    prompt: previous?.promptEdited ? previous.prompt : (scene?.promptDraft ?? ""),
    promptEdited: previous?.promptEdited ?? false,
    durationSeconds: previous?.durationSeconds ?? VIDEO_DURATIONS[0],
    audioMode: previous?.audioMode ?? "native",
    characterIds: scene ? defaultCharacters(scene.cast) : [],
  };
}

export function AddShotForm({ episodeVersionId, scenes, remaining, locations }: AddShotFormProps) {
  const i18n = useAppI18n();
  const m = i18n.m.media;
  const idPrefix = `add-shot-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const [draft, setDraft] = useState<Draft>(() => draftFor(scenes[0], locations));
  const scene = scenes.find((candidate) => candidate.number === draft.sceneNumber) ?? scenes[0];

  const [state, action, pending] = useActionState(async (previous: CreateShotState, formData: FormData): Promise<CreateShotState> => {
    let result: CreateShotState;
    try {
      result = await createShotAction(previous, formData);
    } catch {
      toast.error(m.addShot.connectionError);
      return { status: "error", message: m.addShot.connectionError };
    }
    if (result.status === "success") {
      toast.success(result.message ?? m.addShot.added);
      // Ready for the next shot of the same scene: its suggested prompt again.
      setDraft((current) => ({
        ...draftFor(scenes.find((candidate) => candidate.number === current.sceneNumber), locations),
        durationSeconds: current.durationSeconds,
        audioMode: current.audioMode,
      }));
    } else {
      toast.error(result.message ?? m.addShot.connectionError);
    }
    return result;
  }, initialState);

  const fieldErrors = state.status === "error" ? state.fieldErrors : undefined;
  const cost = clipCost(draft.durationSeconds, draft.audioMode);
  // Only characters the scene offers now count (an approval withdrawn meanwhile unchecks one: a disabled box isn't sent).
  const selectable = new Set((scene?.cast ?? []).filter((member) => member.selectable && member.characterId).map((member) => member.characterId));
  const chosen = draft.characterIds.filter((id) => selectable.has(id));
  const full = chosen.length >= MEDIA_LIMITS.maxCharactersPerShot;
  const formError = state.status === "error" && !fieldErrors?.prompt && !fieldErrors?.characterIds ? state.message : null;
  const keyframePrice = creditsLabel(KEYFRAME_COST, i18n);
  const pricing =
    cost !== null
      ? t(m.addShot.pricedClip, {
          keyframe: keyframePrice,
          clip: creditsLabel(cost, i18n),
          seconds: draft.durationSeconds,
          audio: audioInline(draft.audioMode, i18n),
        })
      : t(m.addShot.priced, { keyframe: keyframePrice });
  // Close to the limit, the form says how many shots the version can still take.
  const intro = remaining <= 5 ? joined(pricing, plural(m.addShot.remaining, remaining, i18n.locale), i18n) : pricing;

  if (!scene) return null;

  return (
    <form action={action} className="space-y-4 rounded-lg border border-dashed p-4" noValidate aria-busy={pending} aria-labelledby={`${idPrefix}-heading`}>
      <div className="space-y-1">
        <h3 id={`${idPrefix}-heading`} className="text-base font-semibold outline-none" tabIndex={-1} data-shots-focus={SHOTS_FOCUS.addShot}>
          {m.addShot.title}
        </h3>
        <p className="text-sm text-muted-foreground">{intro}</p>
      </div>

      <input type="hidden" name="episodeVersionId" value={episodeVersionId} />

      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-scene`}>{m.shared.scene}</Label>
        <select
          id={`${idPrefix}-scene`}
          name="sceneNumber"
          value={String(draft.sceneNumber)}
          onChange={(event) => {
            const next = scenes.find((candidate) => candidate.number === Number(event.target.value));
            setDraft((current) => draftFor(next, locations, current));
          }}
          disabled={pending}
          className="h-11 w-full min-w-0 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 lg:h-9"
          aria-invalid={fieldErrors?.sceneNumber?.length ? true : undefined}
          aria-describedby={fieldErrors?.sceneNumber?.length ? `${idPrefix}-scene-error` : undefined}
        >
          {scenes.map((candidate) => (
            <option key={candidate.number} value={candidate.number}>
              {candidate.label}
            </option>
          ))}
        </select>
        <FieldError id={`${idPrefix}-scene-error`} errors={fieldErrors?.sceneNumber} />
      </div>

      {locations ? (
        <div className="space-y-1">
          <ShotLocationField
            id={`${idPrefix}-location`}
            choices={locations.locations}
            value={draft.locationId}
            onChange={(locationId) => setDraft((current) => ({ ...current, locationId, locationEdited: true }))}
            disabled={pending}
            note={!draft.locationEdited && draft.locationId !== null ? m.shotLocation.preselected : null}
          />
          <FieldError id={`${idPrefix}-location-error`} errors={fieldErrors?.locationId} />
        </div>
      ) : null}

      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-prompt`}>{m.shared.prompt}</Label>
        <p id={`${idPrefix}-prompt-hint`} className="text-xs text-muted-foreground">
          {m.addShot.promptHint}
        </p>
        <Textarea
          id={`${idPrefix}-prompt`}
          name="prompt"
          rows={4}
          maxLength={MEDIA_LIMITS.promptMaxChars}
          value={draft.prompt}
          onChange={(event) => {
            const value = event.target.value;
            setDraft((current) => ({ ...current, prompt: value, promptEdited: true }));
          }}
          disabled={pending}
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

      <fieldset className="space-y-2" aria-describedby={`${idPrefix}-characters-hint`}>
        <legend className="text-sm font-medium">{m.shared.characters}</legend>
        <p id={`${idPrefix}-characters-hint`} className="text-xs text-muted-foreground">
          {t(m.addShot.charactersHint, { max: MEDIA_LIMITS.maxCharactersPerShot })}
        </p>
        {scene.cast.length > 0 ? (
          <ul className="space-y-1.5">
            {scene.cast.map((member, index) => {
              const id = `${idPrefix}-character-${index}`;
              const checked = member.characterId !== null && chosen.includes(member.characterId);
              const off = pending || !member.selectable || !member.characterId || (full && !checked);
              return (
                <li key={member.name} className="flex flex-col gap-0.5">
                  <label htmlFor={id} className={`flex min-h-11 items-center gap-2 text-sm lg:min-h-8 ${off && !checked ? "text-muted-foreground" : ""}`}>
                    <input
                      id={id}
                      type="checkbox"
                      name="characterIds"
                      value={member.characterId ?? ""}
                      checked={checked}
                      disabled={off}
                      aria-describedby={member.reason ? `${id}-reason` : undefined}
                      onChange={(event) => {
                        const characterId = member.characterId;
                        if (!characterId) return;
                        const on = event.target.checked;
                        setDraft((current) => ({
                          ...current,
                          characterIds: on
                            ? [...current.characterIds.filter((candidate) => candidate !== characterId), characterId]
                            : current.characterIds.filter((candidate) => candidate !== characterId),
                        }));
                      }}
                      className="size-4 accent-primary"
                    />
                    {member.name}
                  </label>
                  {member.reason ? (
                    <p id={`${id}-reason`} className="pl-6 text-xs text-muted-foreground">
                      {member.reason}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        <FieldError id={`${idPrefix}-characters-error`} errors={fieldErrors?.characterIds} />
      </fieldset>

      <div className="flex flex-wrap gap-x-8 gap-y-4">
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{m.shared.clipLength}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {VIDEO_DURATIONS.map((seconds) => (
              <label key={seconds} htmlFor={`${idPrefix}-duration-${seconds}`} className="flex min-h-11 items-center gap-2 text-sm lg:min-h-8">
                <input
                  id={`${idPrefix}-duration-${seconds}`}
                  type="radio"
                  name="durationSeconds"
                  value={seconds}
                  checked={draft.durationSeconds === seconds}
                  onChange={() => setDraft((current) => ({ ...current, durationSeconds: seconds }))}
                  disabled={pending}
                  className="size-4 accent-primary"
                />
                {t(m.shared.seconds, { seconds })}
              </label>
            ))}
          </div>
          <FieldError id={`${idPrefix}-duration-error`} errors={fieldErrors?.durationSeconds} />
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{m.shared.sound}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {VIDEO_AUDIO_MODES.map((mode) => (
              <label key={mode} htmlFor={`${idPrefix}-audio-${mode}`} className="flex min-h-11 items-center gap-2 text-sm lg:min-h-8">
                <input
                  id={`${idPrefix}-audio-${mode}`}
                  type="radio"
                  name="audioMode"
                  value={mode}
                  checked={draft.audioMode === mode}
                  onChange={() => setDraft((current) => ({ ...current, audioMode: mode }))}
                  disabled={pending}
                  className="size-4 accent-primary"
                />
                {audioLabel(mode, i18n)}
              </label>
            ))}
          </div>
          <FieldError id={`${idPrefix}-audio-error`} errors={fieldErrors?.audioMode} />
        </fieldset>
      </div>

      {formError ? (
        <p role="alert" className="text-sm text-destructive">
          {formError}
        </p>
      ) : null}

      <Button type="submit" variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5" disabled={pending} aria-disabled={pending}>
        {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Plus aria-hidden="true" />}
        {pending ? m.addShot.adding : m.addShot.add}
      </Button>
    </form>
  );
}
