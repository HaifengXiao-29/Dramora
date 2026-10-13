import { Clapperboard, MapPin } from "lucide-react";

import { GenerateEpisodeDialog } from "@/components/episodes/generate-episode-dialog";
import { noDialogueReason, sceneDialogCopy } from "@/components/episodes/labels";
import { Badge } from "@/components/ui/badge";
import type { EpisodeScript, Scene, ScriptLine } from "@/lib/ai/schemas/episode";
import { timeOfDayDisplay, type AppI18n } from "@/lib/i18n/app";
import { useAppI18n } from "@/lib/i18n/app-client";
import { t } from "@/lib/i18n/format";
import { cn } from "@/lib/utils";

/**
 * The structured episode package — per scene: location, time of day,
 * characters, summary, visual and audio direction, transition and scene hook,
 * plus its lines as a screenplay, and (on the current version) regenerating a
 * scene or only its dialogue. Everything shown here was validated against
 * the episode schema before it was stored and again when it was read, and is
 * rendered as text (never as HTML). The labels around it are in the page's
 * language (read from context: it renders inside EpisodeScriptView, a client
 * component); the script's own text stays as written.
 */

type ProductionBreakdownProps = {
  script: EpisodeScript;
  /** Show per-scene regeneration (only on the current version). */
  editable: boolean;
  /** Server-decided cost of regenerating a scene (display only). */
  sceneCost: number;
  /** Server-decided cost of rewriting a scene's dialogue (display only). */
  dialogueCost: number;
  /** Shown in each scene's regeneration dialogs (e.g. text edits won't carry over), or null. */
  sceneWarning: React.ReactNode;
};

export function ProductionBreakdown({ script, editable, sceneCost, dialogueCost, sceneWarning }: ProductionBreakdownProps) {
  const i18n = useAppI18n();
  const copy = i18n.m.episodes.breakdown;
  return (
    <div className="space-y-6">
      <dl className="grid gap-4 rounded-lg border bg-muted/30 p-4 sm:grid-cols-2">
        <Detail label={copy.episodeTitle} value={script.title} className="sm:col-span-2" />
        <Detail label={copy.objective} value={script.objective} />
        <Detail label={copy.openingHook} value={script.openingHook} />
      </dl>

      <nav aria-label={copy.jumpToScene} className="-mx-1 flex flex-wrap gap-1 text-sm">
        {script.scenes.map((scene) => (
          <a
            key={scene.number}
            href={`#scene-${scene.number}`}
            className="inline-flex min-h-11 items-center rounded-md px-3 text-muted-foreground tabular-nums hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none lg:min-h-8 lg:px-2"
          >
            {t(copy.scene, { number: scene.number })}
          </a>
        ))}
      </nav>

      <ol className="space-y-4" aria-label={copy.scenes}>
        {script.scenes.map((scene) => (
          <li key={scene.number}>
            <SceneCard
              scene={scene}
              editable={editable}
              sceneCost={sceneCost}
              dialogueCost={dialogueCost}
              sceneWarning={sceneWarning}
              i18n={i18n}
            />
          </li>
        ))}
      </ol>

      <div className="rounded-lg border-l-2 border-brand bg-muted/50 px-4 py-3">
        <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{copy.endingCliffhanger}</p>
        <p className="mt-1 text-sm leading-relaxed font-medium break-words">{script.endingCliffhanger}</p>
      </div>
    </div>
  );
}

function SceneCard({
  scene,
  editable,
  sceneCost,
  dialogueCost,
  sceneWarning,
  i18n,
}: {
  scene: Scene;
  editable: boolean;
  sceneCost: number;
  dialogueCost: number;
  sceneWarning: React.ReactNode;
  i18n: AppI18n;
}) {
  const copy = i18n.m.episodes.breakdown;
  const headingId = `scene-${scene.number}-heading`;
  const noDialogueId = `scene-${scene.number}-no-dialogue`;
  const hasDialogue = scene.lines.some((line) => line.kind === "dialogue");
  const sceneCopy = sceneDialogCopy("scene", scene.number, i18n);
  const dialogueCopy = sceneDialogCopy("dialogue", scene.number, i18n);
  const noDialogue = noDialogueReason(i18n);
  // The names are the script's; only the separator follows the language.
  const characters = scene.characters.join(i18n.locale === "zh-CN" ? "、" : ", ");
  const details = [
    { key: "characters", label: copy.characters, value: characters },
    { key: "visual", label: copy.visualDirection, value: scene.visualDirection },
    { key: "audio", label: copy.audioDirection, value: scene.audioDirection },
    ...(scene.transition ? [{ key: "transition", label: copy.transition, value: scene.transition }] : []),
    ...(scene.sceneHook ? [{ key: "hook", label: copy.sceneHook, value: scene.sceneHook }] : []),
  ];

  return (
    <article id={`scene-${scene.number}`} aria-labelledby={headingId} className="scroll-mt-20 rounded-lg border">
      <div className="flex flex-col gap-3 border-b px-3 py-3 sm:flex-row sm:items-start sm:justify-between sm:px-4">
        <div className="flex min-w-0 items-start gap-3">
          <span
            aria-hidden="true"
            className="flex size-7 shrink-0 items-center justify-center rounded-full bg-brand/10 text-xs font-semibold text-brand tabular-nums dark:bg-brand/20"
          >
            {scene.number}
          </span>
          <div className="min-w-0 space-y-1">
            <h3 id={headingId} className="font-semibold break-words">
              {t(copy.scene, { number: scene.number })}
            </h3>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
              <span className="inline-flex min-w-0 items-start gap-1.5 break-words">
                <MapPin className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span className="sr-only">{copy.location} </span>
                {scene.location}
              </span>
              <Badge variant="outline">{timeOfDayDisplay(scene.timeOfDay, i18n)}</Badge>
            </p>
          </div>
        </div>
        {editable ? (
          <div className="flex w-full flex-col gap-1 sm:w-auto sm:items-end">
            <div className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:justify-end">
              <GenerateEpisodeDialog
                operation="scene"
                target={scene.number}
                cost={sceneCost}
                {...sceneCopy}
                warning={sceneWarning}
                triggerLabel={copy.regenerate}
                triggerContext={t(copy.sceneContext, { number: scene.number })}
                variant="ghost"
                size="sm"
                className="w-full justify-center sm:w-auto"
              />
              <GenerateEpisodeDialog
                operation="dialogue"
                target={scene.number}
                cost={dialogueCost}
                {...dialogueCopy}
                warning={sceneWarning}
                disabledReason={hasDialogue ? null : noDialogue}
                describedBy={hasDialogue ? undefined : noDialogueId}
                triggerLabel={copy.regenerateDialogue}
                triggerContext={t(copy.dialogueContext, { number: scene.number })}
                variant="ghost"
                size="sm"
                className="w-full justify-center sm:w-auto"
              />
            </div>
            {hasDialogue ? null : (
              <p id={noDialogueId} className="text-xs text-muted-foreground sm:text-right">
                {noDialogue}
              </p>
            )}
          </div>
        ) : null}
      </div>

      <div className="space-y-5 px-3 py-4 sm:px-4">
        <p className="text-sm leading-relaxed break-words">{scene.summary}</p>
        <dl className="grid gap-4 sm:grid-cols-2">
          {details.map((item) => (
            <Detail key={item.key} label={item.label} value={item.value} />
          ))}
        </dl>
        <div className="space-y-2">
          <p className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
            <Clapperboard className="size-3.5" aria-hidden="true" />
            {copy.actionAndDialogue}
          </p>
          <SceneLines lines={scene.lines} actionLabel={copy.action} />
        </div>
      </div>
    </article>
  );
}

/** The scene's lines, formatted as a screenplay: action, then CHARACTER (direction) and the line. */
function SceneLines({ lines, actionLabel }: { lines: ScriptLine[]; actionLabel: string }) {
  return (
    <div className="space-y-3 rounded-md bg-muted/40 p-3 font-mono text-[0.8125rem] leading-relaxed break-words sm:p-4 sm:text-sm">
      {lines.map((line, index) =>
        line.kind === "dialogue" ? (
          <div key={index} className="pl-2 sm:pl-12">
            <p className="font-semibold uppercase">
              {line.character}
              {line.direction ? (
                <span className="font-normal text-muted-foreground normal-case italic"> ({line.direction})</span>
              ) : null}
            </p>
            <p className="whitespace-pre-wrap sm:pr-12">{line.text}</p>
          </div>
        ) : (
          <p key={index} className="whitespace-pre-wrap">
            <span className="sr-only">{actionLabel} </span>
            {line.text}
          </p>
        ),
      )}
    </div>
  );
}

function Detail({ label, value, className }: { label: string; value: string; className?: string }) {
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <dt className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</dt>
      <dd className="text-sm leading-relaxed break-words">{value}</dd>
    </div>
  );
}
