"use client";

import { History, Link2 } from "lucide-react";
import Link from "next/link";

import {
  locationSceneDetail,
  locationSceneLabel,
  moveOptions,
  moveTarget,
  type ScenePlacement,
} from "@/components/media/location-labels";
import { useLocationRun } from "@/components/media/location-run";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAppI18n } from "@/lib/i18n/app-client";
import { t } from "@/lib/i18n/format";
import { moveSceneAction } from "@/lib/visual-bible/actions";
import type { LocationScene } from "@/lib/visual-bible/types";

/**
 * Scenes in the Locations subsection (review item R-15, phase 2): each one
 * named by its episode and scene number (a link to the episode page), with
 * the script's own place and time, a badge when it was kept from the
 * earlier script or is based on an earlier script (then the earlier
 * script's text, never shown as current), and a "Move to…" select that maps
 * the scene of the episode's CURRENT script (free; the server refuses a
 * script that changed meanwhile). Every current scene is listed exactly
 * once in the subsection, so each one can be moved.
 */

export type SceneListProps = {
  scenes: readonly LocationScene[];
  /** Where these scenes stand now (under a location, under "No location", or with no mapping of their current script). */
  placement: ScenePlacement;
  /**
   * How they are shown: a location's current scenes ("Kept from the earlier
   * script" on a carried one), the scenes an earlier script mapped to it
   * ("Based on an earlier script", with that script's text), or plainly
   * (the "Not mapped yet" and "No location" lists: the current script's
   * text, whatever a scene's status says — its location may be gone).
   */
  variant: "current" | "earlier" | "plain";
  /** Every location of the story (the move choices). */
  locations: readonly { id: string; name: string }[];
  /** The list's accessible name. */
  label: string;
  /** Why moves wait (an AI draft running in this tab), or null. */
  busyReason: string | null;
  /** The id of the element that says why (busyReason). */
  busyId: string;
  /** Where keyboard focus goes after a move (the scene leaves this list): an element id. */
  focusAfterMove: string;
};

export function SceneList({ scenes, placement, variant, locations, label, busyReason, busyId, focusAfterMove }: SceneListProps) {
  return (
    <ul className="divide-y rounded-lg border" aria-label={label}>
      {scenes.map((scene) => (
        <SceneItem
          key={`${scene.episodeVersionId}:${scene.sceneNumber}`}
          scene={scene}
          placement={placement}
          variant={variant}
          locations={locations}
          busyReason={busyReason}
          busyId={busyId}
          focusAfterMove={focusAfterMove}
        />
      ))}
    </ul>
  );
}

function SceneItem({
  scene,
  placement,
  variant,
  locations,
  busyReason,
  busyId,
  focusAfterMove,
}: Omit<SceneListProps, "scenes" | "label"> & { scene: LocationScene }) {
  const i18n = useAppI18n();
  const m = i18n.m.media.locations.scene;
  const run = useLocationRun();
  const label = locationSceneLabel(scene, i18n);
  const badge =
    variant === "current" && scene.status === "carried"
      ? { icon: <Link2 aria-hidden="true" />, text: m.carried }
      : variant === "earlier"
        ? { icon: <History aria-hidden="true" />, text: m.outdated }
        : null;
  const key = `move:${scene.episodeVersionId}:${scene.sceneNumber}`;
  const moving = run.editingKey === key;
  const selectId = `location-move-${scene.episodeVersionId}-${scene.sceneNumber}`;
  const options = moveOptions(placement, locations, i18n);
  const disabled = busyReason !== null || moving || options.length === 0;

  function move(value: string) {
    const locationId = moveTarget(value);
    void run
      .edit(key, () =>
        moveSceneAction({
          storyId: run.storyId,
          episodeId: scene.episodeId,
          episodeVersionId: scene.episodeVersionId,
          sceneNumber: scene.sceneNumber,
          locationId,
        }),
      )
      .then((result) => {
        // The scene leaves this list: keep keyboard focus on the page (the list's heading, else the subsection's).
        if (result?.status !== "ok") return;
        window.requestAnimationFrame(() => {
          const target = document.getElementById(focusAfterMove) ?? document.getElementById("character-references-locations-heading");
          target?.focus();
        });
      });
  }

  return (
    <li className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 space-y-1">
        <p className="text-sm break-words">
          <Link
            href={`/dashboard/stories/${run.storyId}/episodes/${scene.episodeNumber}`}
            className="rounded-sm font-medium underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            {label}
          </Link>
          <span className="text-muted-foreground"> · {locationSceneDetail(scene, i18n, variant === "earlier")}</span>
        </p>
        {badge ? (
          <Badge variant="outline">
            {badge.icon}
            {badge.text}
          </Badge>
        ) : null}
      </div>
      <div className="shrink-0">
        <Label htmlFor={selectId} className="sr-only">
          {t(m.moveLabel, { scene: label })}
        </Label>
        <Select value="" onValueChange={move} disabled={disabled}>
          <SelectTrigger
            id={selectId}
            className="h-11 w-full sm:w-48 lg:h-8"
            aria-describedby={busyReason ? busyId : undefined}
          >
            <SelectValue placeholder={moving ? m.moving : m.movePlaceholder} />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </li>
  );
}
