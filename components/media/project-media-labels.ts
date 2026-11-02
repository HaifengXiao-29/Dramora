import { episodePath } from "@/components/episodes/labels";
import { cancelHint, jobStatusCopy, type JobStatusCopy } from "@/components/media/labels";
import { shotJobStatusCopy } from "@/components/media/shot-labels";
import type {
  CharacterMediaJob,
  ProjectMediaOverview,
  ProjectMediaShotGroup,
  ProjectMediaTotals,
  ShotJob,
  ShotJobKind,
} from "@/lib/db/media";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";
import type { MediaAvailability } from "@/lib/media/service";

/**
 * Display rules for the project page's Media tab (M11 P1.4; client-safe,
 * pure). The tab is a read-only overview: it says what the project's
 * character references and shots are doing and links to the story and
 * episode pages, where they're made and changed. Shown when media is
 * available to the user, or when the user already has media in the project
 * (owners keep sight of what they paid for after access is withdrawn or
 * media is turned off) — then it says it is read-only and offers Cancel only
 * for jobs that are queued and were never sent to the provider (the server
 * checks again: cancelMediaJobAction → NOT_CANCELLABLE). Statuses reuse the
 * story and episode pages' titles (P1.2 / P1.3) and never show a progress
 * figure: there is none to report. Copy comes from the `media` dictionary in
 * the language `i18n` names (English by default).
 */

/** Where the media of the overview can be worked on right now. */
export type ProjectMediaMode = {
  /** The story page shows character references (media is available): the overview only links there. */
  referencesLive: boolean;
  /** The episode page shows shots (media and clips are available): the overview only links there. */
  shotsLive: boolean;
};

export function projectMediaMode(availability: MediaAvailability): ProjectMediaMode {
  if (!availability.available) return { referencesLive: false, shotsLive: false };
  return { referencesLive: true, shotsLive: availability.video.available };
}

/**
 * The Media tab is shown when media is available to the user, or when the
 * user has media rows in the project (the overview found a story with
 * media); otherwise it is hidden entirely — no tab, no teaser.
 */
export function showProjectMediaTab(availability: MediaAvailability, overview: ProjectMediaOverview | null): boolean {
  return availability.available || (overview !== null && overview.stories.length > 0);
}

/** The read-only notice: media isn't available to the user (the tab only shows what they made). */
export function readOnlyCopy(i18n: AppI18n = EN_APP): { title: string; body: string } {
  return i18n.m.media.project.readOnly;
}

/** The shots' read-only notice: clips aren't available to the user. */
export function shotsReadOnlyCopy(i18n: AppI18n = EN_APP): { title: string; body: string } {
  return i18n.m.media.project.shotsReadOnly;
}

/** The hint under the tab's Cancel buttons (labels.ts cancelHint). */
export function cancelHintCopy(i18n: AppI18n = EN_APP): string {
  return cancelHint(i18n);
}

// The same in English (kept for older imports; the UI uses the functions above).
export const READ_ONLY_TITLE = readOnlyCopy().title;
export const READ_ONLY_COPY = readOnlyCopy().body;
export const SHOTS_READ_ONLY_TITLE = shotsReadOnlyCopy().title;
export const SHOTS_READ_ONLY_COPY = shotsReadOnlyCopy().body;
export const CANCEL_HINT_COPY = cancelHintCopy();

/**
 * A finished job's refund state, worded exactly as the story and episode
 * pages word it (describeMediaFailure's credits sentence): "refunded" only
 * when it is; a failed charge is never called refunded.
 */
export function refundNote(code: string | null, refunded: boolean, i18n: AppI18n = EN_APP): string {
  const m = i18n.m.media.project.refund;
  if (code === "CREDITS_FAILED") return refunded ? m.notCharged : m.chargeReturned;
  return refunded ? m.refunded : m.pending;
}

export type OverviewJobStatus = {
  tone: JobStatusCopy["tone"];
  /** The story or episode page's title for the state, e.g. "Queued", "Rendering at the provider (can take several minutes)". */
  title: string;
  /** One honest line under it. */
  detail: string;
  /** Cancel is offered here (read-only only; the server checks again): queued and never sent to the provider. */
  cancellable: boolean;
};

/** Queued and never sent to the provider (the page can't see an image job's attempts; the server refuses a resent one). */
const neverSent = (job: { status: string; submittedAt: string | null }) => job.status === "queued" && job.submittedAt === null;

function overviewStatus(
  copy: JobStatusCopy | null,
  job: { status: string; submittedAt: string | null; errorCode: string | null; creditsRefunded: boolean },
  live: boolean,
  cancellable: boolean,
  i18n: AppI18n,
): OverviewJobStatus | null {
  if (!copy) return null;
  const finished = copy.tone !== "progress";
  const code = job.status === "cancelled" ? "CANCELLED" : job.errorCode;
  return {
    tone: copy.tone,
    title: copy.title,
    // Live: the full story / episode page wording (retryable or not — that page can try again). Read-only: only the refund state.
    detail: !finished ? i18n.m.media.status.refundedIfFails : live ? copy.description : refundNote(code, job.creditsRefunded, i18n),
    cancellable: !live && cancellable && neverSent(job),
  };
}

/** A character's (or a location's) newest reference job, or null when there's nothing to say (none, or it completed). */
export function characterJobOverview(
  job: Pick<CharacterMediaJob, "status" | "submittedAt" | "errorCode" | "creditsRefunded"> | null,
  live: boolean,
  i18n: AppI18n = EN_APP,
): OverviewJobStatus | null {
  if (!job) return null;
  return overviewStatus(jobStatusCopy(job, i18n), job, live, job.status === "queued", i18n);
}

/** A shot's newest keyframe or clip job, or null when there's nothing to say (none, or it completed). */
export function shotJobOverview(job: ShotJob | null, kind: ShotJobKind, live: boolean, i18n: AppI18n = EN_APP): OverviewJobStatus | null {
  if (!job) return null;
  // The titles don't depend on the provider; only the no-cancel line does, which the overview doesn't show.
  const copy = shotJobStatusCopy(job, kind, "kling", i18n);
  return overviewStatus(copy, job, live, copy?.cancellable ?? false, i18n);
}

/** The story page, where its character references are made and approved. */
export function storyMediaHref(storyId: string): string {
  return `/dashboard/stories/${storyId}`;
}

/** The episode page showing the version the shots are pinned to (an earlier one through ?version=). */
export function shotGroupHref(storyId: string, group: Pick<ProjectMediaShotGroup, "episodeNumber" | "episodeVersionId" | "current">): string {
  return episodePath(storyId, group.episodeNumber, group.current ? null : group.episodeVersionId);
}

/** "Episode 3 · version 2 (current)". */
export function shotGroupLabel(group: Pick<ProjectMediaShotGroup, "episodeNumber" | "versionNumber" | "current">, i18n: AppI18n = EN_APP): string {
  const m = i18n.m.media.project.group;
  const params = { episode: group.episodeNumber, version: group.versionNumber ?? "" };
  if (group.versionNumber === null) return t(group.current ? m.current : m.plain, params);
  return t(group.current ? m.currentVersion : m.version, params);
}

/** "Scene 2, shot 1" for each shot of a version, numbered within its scene as the episode page numbers them. */
export function shotTitles(shots: readonly { shot: { sceneNumber: number } }[], i18n: AppI18n = EN_APP): string[] {
  const perScene = new Map<number, number>();
  return shots.map(({ shot }) => {
    const index = (perScene.get(shot.sceneNumber) ?? 0) + 1;
    perScene.set(shot.sceneNumber, index);
    return t(i18n.m.media.project.shotTitle, { scene: shot.sceneNumber, shot: index });
  });
}

/** "1 take" / "3 takes" from English words (kept for older imports; the UI uses the dictionary's plurals). */
export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The totals row, in order. */
export function totalsList(totals: ProjectMediaTotals, i18n: AppI18n = EN_APP): { label: string; value: string }[] {
  const m = i18n.m.media.project.totals;
  return [
    // Characters and locations (R-15 phase 3) together.
    { label: m.referencesApproved, value: t(m.referencesValue, { approved: totals.referencesApproved, total: totals.characters + totals.locations }) },
    { label: m.shots, value: String(totals.shots) },
    { label: m.clipsReady, value: String(totals.clipsReady) },
    { label: m.jobsRunning, value: String(totals.jobsRunning) },
    { label: m.jobsFailed, value: String(totals.jobsFailed) },
    { label: m.jobsRefunded, value: String(totals.jobsRefunded) },
  ];
}

/** What the bounded reads left out, as the tab says it ("showing the first N"), plus how the totals then count. */
export function limitNotes({ limited, bounds }: Pick<ProjectMediaOverview, "limited" | "bounds">, i18n: AppI18n = EN_APP): string[] {
  const m = i18n.m.media.project.limits;
  const notes: string[] = [];
  if (limited.stories) notes.push(t(m.stories, { stories: bounds.stories, scan: bounds.storyScan }));
  if (limited.characters) notes.push(t(m.characters, { count: bounds.characters }));
  if (limited.locations) notes.push(t(m.locations, { count: bounds.locations }));
  if (limited.shots) notes.push(t(m.shots, { count: bounds.shots }));
  if (limited.details) notes.push(m.details);
  if (notes.length > 0) notes.push(m.totals);
  return notes;
}
