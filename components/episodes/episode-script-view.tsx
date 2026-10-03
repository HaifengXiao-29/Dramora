"use client";

import { CircleAlert, Coins, FileText, Info, ListOrdered, PenLine, Sparkles } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { GenerateEpisodeDialog, useEpisodeGenerationPending } from "@/components/episodes/generate-episode-dialog";
import { creditsLabel, EPISODE_INCLUDES, scriptFileName } from "@/components/episodes/labels";
import { ProductionBreakdown } from "@/components/episodes/production-breakdown";
import { ScreenplayText } from "@/components/episodes/screenplay-text";
import { CopyTextButton, DownloadTextButton } from "@/components/episodes/script-export-buttons";
import { ScriptEditor } from "@/components/episodes/script-editor";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { EpisodeScript } from "@/lib/ai/schemas/episode";
import { formatCredits } from "@/lib/config/credits";
import type { EpisodeVersionKind } from "@/lib/config/episodes";

/**
 * A completed version of the episode's script: the screenplay text (copy,
 * download, edit as a new free version) and the structured production
 * breakdown (download as JSON, regenerate a scene), plus a full rewrite.
 * Changing controls appear only on the current version.
 */

type EpisodeScriptViewProps = {
  storyId: string;
  storyTitle: string;
  episodeNumber: number;
  version: { id: string; versionNumber: number | null; kind: EpisodeVersionKind };
  /** The structured package, or null when it can't be read. */
  script: EpisodeScript | null;
  /** The screenplay text of this version. */
  scriptText: string;
  /** For an edited version: the generated version its breakdown comes from (null if unknown). */
  breakdownFromVersion: number | null;
  /** "viewing" = an earlier version, read-only. */
  mode: "current" | "viewing";
  /** e.g. "Version 3 · current · Oct 2, 2026" (rendered under the heading). */
  meta: React.ReactNode;
  /** Current balance, or null when it couldn't be read. */
  balance: number | null;
  /** Server-decided costs (display only — the server charges). */
  costs: { episode: number; scene: number };
  /** Why AI changes can't start now (no AI provider, a change running), or null. */
  blockedReason: string | null;
  /** Why the whole episode can't be rewritten (e.g. it's no longer in the outline), or null. */
  rewriteDisabledReason: string | null;
  /** A script change is running: edits wait for it. */
  changeRunning: boolean;
};

const TAB_TRIGGER_CLASS =
  "h-10 flex-1 px-3 data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm sm:flex-none lg:h-7 dark:data-[state=active]:border-input dark:data-[state=active]:bg-input/30";

export function EpisodeScriptView({
  storyId,
  storyTitle,
  episodeNumber,
  version,
  script,
  scriptText,
  breakdownFromVersion,
  mode,
  meta,
  balance,
  costs,
  blockedReason,
  rewriteDisabledReason,
  changeRunning,
}: EpisodeScriptViewProps) {
  const [editing, setEditing] = useState(false);
  const generationPending = useEpisodeGenerationPending();
  const editable = mode === "current";
  const isEdit = version.kind === "edit";
  const editDisabled = changeRunning || generationPending;

  const textEditsWarning = isEdit
    ? "The current version has text edits. The new version is built from the production breakdown, not your edited text, so it won't include those edits — earlier versions keep them."
    : null;

  const fileName = (extension: "txt" | "json") =>
    scriptFileName(storyTitle, episodeNumber, version.versionNumber, extension);
  const packageJson = script
    ? JSON.stringify({ episodeNumber, versionNumber: version.versionNumber, ...script }, null, 2)
    : null;

  return (
    <section aria-labelledby="episode-script-heading" className="space-y-4">
      <div className="flex flex-col gap-4 rounded-xl border border-brand/30 bg-brand/5 p-4 sm:flex-row sm:items-start sm:justify-between dark:bg-brand/10">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="episode-script-heading" className="text-lg font-semibold">
              {editing ? "Editing the script" : "Script"}
            </h2>
            {isEdit ? (
              <Badge variant="outline">
                <PenLine aria-hidden="true" />
                Edited by you
              </Badge>
            ) : (
              <Badge variant="outline" className="border-brand/40 text-brand">
                <Sparkles aria-hidden="true" />
                AI-generated
              </Badge>
            )}
          </div>
          <p className="text-sm text-muted-foreground">{meta}</p>
        </div>
        {editable && !editing ? (
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
            <Button
              variant="outline"
              className="h-11 px-4 lg:h-8 lg:px-2.5"
              onClick={() => setEditing(true)}
              disabled={editDisabled}
              aria-disabled={editDisabled}
            >
              <PenLine aria-hidden="true" />
              Edit script
            </Button>
            <GenerateEpisodeDialog
              operation="episode"
              cost={costs.episode}
              title={`Rewrite episode ${episodeNumber}?`}
              description="Writes a new script for this episode from the story and its current outline. The current version stays in the version history."
              includes={EPISODE_INCLUDES}
              warning={textEditsWarning}
              disabledReason={rewriteDisabledReason}
              triggerLabel="Rewrite episode"
              confirmLabel="Rewrite episode"
              directionPlaceholder="e.g. Open on the slap, and give the rival the last word"
            />
          </div>
        ) : null}
      </div>

      {editable && !editing ? (
        <CreditNotice balance={balance} costs={costs} blocked={blockedReason !== null} />
      ) : null}
      {editable && !editing && rewriteDisabledReason && !blockedReason ? (
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>{rewriteDisabledReason}</span>
        </p>
      ) : null}

      {editing ? (
        <Card className="shadow-xs">
          <CardContent>
            <ScriptEditor
              storyId={storyId}
              episodeNumber={episodeNumber}
              baseVersionId={version.id}
              initialText={scriptText}
              onClose={() => setEditing(false)}
            />
          </CardContent>
        </Card>
      ) : (
        <Tabs defaultValue="script" className="flex-col gap-4">
          <TabsList aria-label="Script views" className="h-auto w-full sm:w-fit">
            <TabsTrigger value="script" className={TAB_TRIGGER_CLASS}>
              <FileText aria-hidden="true" />
              Script
            </TabsTrigger>
            <TabsTrigger value="breakdown" className={TAB_TRIGGER_CLASS}>
              <ListOrdered aria-hidden="true" />
              <span className="sm:hidden">Breakdown</span>
              <span className="hidden sm:inline">Production breakdown</span>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="script" className="rounded-xl focus-visible:ring-3 focus-visible:ring-ring/50">
            <Card className="shadow-xs">
              <CardHeader className="border-b">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm text-muted-foreground">
                    Screenplay for short vertical drama.{" "}
                    {isEdit ? "Includes your edits." : "Edit it to make it yours — saving is free."}
                  </p>
                  <div className="flex flex-col gap-2 sm:flex-row sm:shrink-0">
                    <CopyTextButton text={scriptText} label="Copy script" />
                    <DownloadTextButton
                      text={scriptText}
                      fileName={fileName("txt")}
                      mimeType="text/plain"
                      label="Download .txt"
                    />
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <ScreenplayText text={scriptText} />
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="breakdown" className="rounded-xl focus-visible:ring-3 focus-visible:ring-ring/50">
            <Card className="shadow-xs">
              <CardHeader className="border-b">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm text-muted-foreground">
                    Scene by scene: location, time, characters, action, dialogue, and visual and audio direction —
                    structured for production.
                  </p>
                  {packageJson ? (
                    <DownloadTextButton
                      text={packageJson}
                      fileName={fileName("json")}
                      mimeType="application/json"
                      label="Download .json"
                      className="sm:shrink-0"
                    />
                  ) : null}
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {isEdit ? (
                  <Alert role="note">
                    <Info />
                    <AlertTitle>From the generated version this edit is based on</AlertTitle>
                    <AlertDescription>
                      {breakdownFromVersion
                        ? `This breakdown is version ${breakdownFromVersion}'s, as the AI wrote it. Your text edits aren't reflected here — the Script tab has them.`
                        : "This breakdown is the generated version's, as the AI wrote it. Your text edits aren't reflected here — the Script tab has them."}
                    </AlertDescription>
                  </Alert>
                ) : null}
                {script ? (
                  <ProductionBreakdown
                    script={script}
                    editable={editable}
                    sceneCost={costs.scene}
                    sceneWarning={textEditsWarning}
                  />
                ) : (
                  <Alert>
                    <CircleAlert />
                    <AlertTitle>The production breakdown can&apos;t be displayed</AlertTitle>
                    <AlertDescription>
                      It was saved in a format this version of the app can&apos;t read. The script text is unaffected.
                    </AlertDescription>
                  </Alert>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      )}
    </section>
  );
}

/** Says why paid changes are unavailable when the balance is too low (editing stays free). */
function CreditNotice({
  balance,
  costs,
  blocked,
}: {
  balance: number | null;
  costs: { episode: number; scene: number };
  blocked: boolean;
}) {
  if (blocked || balance === null || balance >= costs.episode) return null;
  const have = `${formatCredits(balance)} ${balance === 1 ? "credit" : "credits"}`;
  return (
    <p className="flex items-start gap-2 text-sm text-muted-foreground" role="note">
      <Coins className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>
        {balance < costs.scene
          ? `You have ${have}: rewriting the episode costs ${creditsLabel(costs.episode)} and regenerating a scene ${creditsLabel(costs.scene)}. Editing is free.`
          : `You have ${have}: enough to regenerate a scene (${creditsLabel(costs.scene)}), not to rewrite the episode (${creditsLabel(costs.episode)}).`}{" "}
        <Link
          href="/dashboard/billing"
          className="rounded-sm font-medium text-foreground underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          View plans
        </Link>
      </span>
    </p>
  );
}
