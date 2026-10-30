"use client";

import { Loader2, Plus } from "lucide-react";
import { useState } from "react";

import { sentenceGap } from "@/components/media/labels";
import { useLocationRun } from "@/components/media/location-run";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { VISUAL_BIBLE_LOCATION_LIMITS } from "@/lib/config/visual-bible";
import { useAppI18n } from "@/lib/i18n/app-client";
import { t } from "@/lib/i18n/format";
import { createLocationAction } from "@/lib/visual-bible/actions";

/**
 * "Add a location" (review item R-15, phase 2): a name and an optional
 * description (the day and night notes are on the location's card once it
 * exists). Free; the server checks the story's cap and that no other
 * location has the name. The form keeps what was typed until the location
 * is added.
 */

const EMPTY = { name: "", description: "" };

export function AddLocationForm({
  locationCount,
  busyReason,
  busyId,
}: {
  /** Locations the story has (none can be added at the cap). */
  locationCount: number;
  /** Why changes wait (an AI draft running in this tab), or null. */
  busyReason: string | null;
  /** The id of the element that says why (busyReason). */
  busyId: string;
}) {
  const i18n = useAppI18n();
  const m = i18n.m.media.locations;
  const shared = i18n.m.media.shared;
  const run = useLocationRun();
  const [draft, setDraft] = useState(EMPTY);
  const adding = run.editingKey === "create";
  const full = locationCount >= VISUAL_BIBLE_LOCATION_LIMITS.perStory;
  const reason = full ? t(m.add.limit, { limit: VISUAL_BIBLE_LOCATION_LIMITS.perStory }) : busyReason;
  const reasonId = full ? "location-add-limit" : busyId;
  const submitDisabled = adding || reason !== null || draft.name.trim() === "";
  const idPrefix = "location-add";

  async function add() {
    if (submitDisabled) return;
    const result = await run.edit("create", () => createLocationAction({ storyId: run.storyId, ...draft }), m.add.connectionError);
    if (result?.status === "ok") {
      setDraft(EMPTY);
      window.requestAnimationFrame(() => document.getElementById(`${idPrefix}-name`)?.focus());
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void add();
      }}
      className="space-y-4 rounded-lg border border-dashed p-4"
      noValidate
      aria-busy={adding}
      aria-labelledby={`${idPrefix}-heading`}
    >
      <h4 id={`${idPrefix}-heading`} className="text-base font-semibold">
        {m.add.title}
      </h4>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-name`}>{m.card.fields.name.label}</Label>
        <Input
          id={`${idPrefix}-name`}
          name="name"
          required
          maxLength={VISUAL_BIBLE_LOCATION_LIMITS.nameMax}
          value={draft.name}
          disabled={adding || full}
          onChange={(event) => {
            const value = event.target.value;
            setDraft((current) => ({ ...current, name: value }));
          }}
          className="h-11 lg:h-8"
          aria-describedby={`${idPrefix}-name-count`}
        />
        <p id={`${idPrefix}-name-count`} className="text-xs text-muted-foreground tabular-nums">
          {t(shared.characterCount, { count: draft.name.length, max: VISUAL_BIBLE_LOCATION_LIMITS.nameMax })}
        </p>
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-description`}>
          {m.card.fields.description.label}
          {sentenceGap(i18n)}
          <span className="font-normal text-muted-foreground">{shared.optional}</span>
        </Label>
        <p id={`${idPrefix}-description-hint`} className="text-xs text-muted-foreground">
          {m.card.fields.description.hint}
        </p>
        <Textarea
          id={`${idPrefix}-description`}
          name="description"
          rows={3}
          maxLength={VISUAL_BIBLE_LOCATION_LIMITS.descriptionMax}
          value={draft.description}
          disabled={adding || full}
          onChange={(event) => {
            const value = event.target.value;
            setDraft((current) => ({ ...current, description: value }));
          }}
          className="min-h-16 resize-y leading-relaxed"
          aria-describedby={`${idPrefix}-description-hint ${idPrefix}-description-count`}
        />
        <p id={`${idPrefix}-description-count`} className="text-xs text-muted-foreground tabular-nums">
          {t(shared.characterCount, { count: draft.description.length, max: VISUAL_BIBLE_LOCATION_LIMITS.descriptionMax })}
        </p>
      </div>
      {full ? (
        <p id={reasonId} className="text-sm text-muted-foreground">
          {reason}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          variant="outline"
          className="h-11 px-4 lg:h-8 lg:px-2.5"
          disabled={submitDisabled}
          aria-disabled={submitDisabled}
          aria-describedby={reason ? reasonId : undefined}
        >
          {adding ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Plus aria-hidden="true" />}
          {adding ? m.add.adding : m.add.submit}
        </Button>
        <span className="text-xs text-muted-foreground">{shared.savingFree}</span>
      </div>
    </form>
  );
}
