"use client";

import { CircleAlert, Coins, FileText, Info, ListOrdered, PenLine, Sparkles } from "lucide-react";
import { useState } from "react";

import { CreditTopUpHint } from "@/components/credits/credit-top-up-hint";
import { GenerateEpisodeDialog, useEpisodeGenerationPending } from "@/components/episodes/generate-episode-dialog";
import { episodeDialogCopy, scriptFileName, textEditsWarning } from "@/components/episodes/labels";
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
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import type { EpisodeVersionKind } from "@/lib/config/episodes";
import { creditsLabel, type AppI18n } from "@/lib/i18n/app";
import { useAppI18n } from "@/lib/i18n/app-client";
import { t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";

/**
 * A completed version of the episode's script: the screenplay text (copy,
 * download, edit as a new free version) and the structured production
 * breakdown (download as JSON, regenerate a scene or its dialogue), plus a
 * full rewrite.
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
  /** e.g. "Version 3 · current · Oct 2, 2026" (rendered under the heading; in the page's language). */
  meta: React.ReactNode;
  /** Current balance, or null when it couldn't be read. */
  balance: number | null;
  /** How this user can get more credits (decided on the server). */
  creditPath: CreditTopUpPath;
  /** Server-decided costs (display only — the server charges). */
  costs: EpisodeCosts;
  /** Why AI changes can't start now (no AI provider, a change running), or null. */
  blockedReason: string | null;
  /** Why the whole episode can't be rewritten (e.g. it's no longer in the outline), or null. */
  rewriteDisabledReason: string | null;
  /** A script change is running: edits wait for it. */
  changeRunning: boolean;
};

type EpisodeCosts = { episode: number; scene: number; dialogue: number };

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
  creditPath,
  costs,
  blockedReason,
  rewriteDisabledReason,
  changeRunning,
}: EpisodeScriptViewProps) {
  const i18n = useAppI18n();
  const copy = i18n.m.episodes.scriptView;
  const [editing, setEditing] = useState(false);
  const generationPending = useEpisodeGenerationPending();
  const editable = mode === "current";
  const isEdit = version.kind === "edit";
  const editDisabled = changeRunning || generationPending;

  const editsWarning = isEdit ? textEditsWarning(i18n) : null;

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
              {editing ? copy.editingHeading : copy.heading}
            </h2>
            {isEdit ? (
              <Badge variant="outline">
                <PenLine aria-hidden="true" />
                {copy.editedByYou}
              </Badge>
            ) : (
              <Badge variant="outline" className="border-brand/40 text-brand">
                <Sparkles aria-hidden="true" />
                {copy.aiGenerated}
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
              {copy.edit}
            </Button>
            <GenerateEpisodeDialog
              operation="episode"
              cost={costs.episode}
              {...episodeDialogCopy(episodeNumber, true, i18n)}
              warning={editsWarning}
              disabledReason={rewriteDisabledReason}
              triggerLabel={copy.rewrite}
            />
          </div>
        ) : null}
      </div>

      {editable && !editing ? (
        <CreditNotice balance={balance} costs={costs} creditPath={creditPath} blocked={blockedReason !== null} i18n={i18n} />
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
          <TabsList aria-label={copy.tabsLabel} className="h-auto w-full sm:w-fit">
            <TabsTrigger value="script" className={TAB_TRIGGER_CLASS}>
              <FileText aria-hidden="true" />
              {copy.scriptTab}
            </TabsTrigger>
            <TabsTrigger value="breakdown" className={TAB_TRIGGER_CLASS}>
              <ListOrdered aria-hidden="true" />
              <span className="sm:hidden">{copy.breakdownTabShort}</span>
              <span className="hidden sm:inline">{copy.breakdownTab}</span>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="script" className="rounded-xl focus-visible:ring-3 focus-visible:ring-ring/50">
            <Card className="shadow-xs">
              <CardHeader className="border-b">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm text-muted-foreground">
                    {t(copy.screenplayIntro, { note: isEdit ? copy.includesEdits : copy.editHint })}
                  </p>
                  <div className="flex flex-col gap-2 sm:flex-row sm:shrink-0">
                    <CopyTextButton text={scriptText} label={copy.copy} />
                    <DownloadTextButton
                      text={scriptText}
                      fileName={fileName("txt")}
                      mimeType="text/plain"
                      label={copy.downloadText}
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
                  <p className="text-sm text-muted-foreground">{copy.breakdownIntro}</p>
                  {packageJson ? (
                    <DownloadTextButton
                      text={packageJson}
                      fileName={fileName("json")}
                      mimeType="application/json"
                      label={copy.downloadJson}
                      className="sm:shrink-0"
                    />
                  ) : null}
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {isEdit ? (
                  <Alert role="note">
                    <Info />
                    <AlertTitle>{copy.fromGenerated.title}</AlertTitle>
                    <AlertDescription>
                      {breakdownFromVersion
                        ? t(copy.fromGenerated.withVersion, { number: breakdownFromVersion })
                        : copy.fromGenerated.withoutVersion}
                    </AlertDescription>
                  </Alert>
                ) : null}
                {script ? (
                  <ProductionBreakdown
                    script={script}
                    editable={editable}
                    sceneCost={costs.scene}
                    dialogueCost={costs.dialogue}
                    sceneWarning={editsWarning}
                  />
                ) : (
                  <Alert>
                    <CircleAlert />
                    <AlertTitle>{copy.unreadable.title}</AlertTitle>
                    <AlertDescription>{copy.unreadable.description}</AlertDescription>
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

/**
 * Says why paid changes are unavailable when the balance is too low (editing
 * stays free). A scene and its dialogue cost the same (lib/config/episodes.ts).
 */
function CreditNotice({
  balance,
  costs,
  creditPath,
  blocked,
  i18n,
}: {
  balance: number | null;
  costs: EpisodeCosts;
  creditPath: CreditTopUpPath;
  blocked: boolean;
  i18n: AppI18n;
}) {
  if (blocked || balance === null || balance >= costs.episode) return null;
  const copy = i18n.m.episodes.scriptView;
  const sceneChange = Math.max(costs.scene, costs.dialogue);
  return (
    <p className="flex items-start gap-2 text-sm text-muted-foreground" role="note">
      <Coins className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>
        {rich(
          balance < sceneChange ? copy.lowBalance : copy.sceneOnly,
          { hint: () => <CreditTopUpHint path={creditPath} i18n={i18n} /> },
          {
            have: creditsLabel(balance, i18n),
            episode: creditsLabel(costs.episode, i18n),
            scene: creditsLabel(sceneChange, i18n),
          },
        )}
      </span>
    </p>
  );
}
