import { episodePath } from "@/components/episodes/labels";
import { CANCEL_HINT, jobStatusCopy, type JobStatusCopy } from "@/components/media/labels";
import { shotJobStatusCopy } from "@/components/media/shot-labels";
import type {
  CharacterMediaJob,
  ProjectMediaOverview,
  ProjectMediaShotGroup,
  ProjectMediaTotals,
  ShotJob,
  ShotJobKind,
} from "@/lib/db/media";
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
 * figure: there is none to report.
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

export const READ_ONLY_TITLE = "Media is read-only here for now";
export const READ_ONLY_COPY =
  "Media generation isn't available to your account right now, so nothing new can be started. What you've made stays listed here, and generations already started may wait until it's available again. You can cancel a generation that hasn't been sent to the provider yet — cancelled generations are refunded.";
export const SHOTS_READ_ONLY_TITLE = "Shots are read-only here for now";
export const SHOTS_READ_ONLY_COPY =
  "Video clips aren't available to your account right now, so episode pages don't show these shots. They stay listed here, and you can cancel a keyframe or clip that hasn't been sent to the provider yet — cancelled generations are refunded.";
export const CANCEL_HINT_COPY = CANCEL_HINT;

const REFUNDED_IF_FAILS = "If it fails, your credits are refunded automatically.";

/**
 * A finished job's refund state, worded exactly as the story and episode
 * pages word it (describeMediaFailure's credits sentence): "refunded" only
 * when it is; a failed charge is never called refunded.
 */
export function refundNote(code: string | null, refunded: boolean): string {
  if (code === "CREDITS_FAILED") return refunded ? "You haven't been charged." : "If a charge went through, your credits will be returned.";
  return refunded ? "Your credits were refunded." : "Your refund is pending.";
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
): OverviewJobStatus | null {
  if (!copy) return null;
  const finished = copy.tone !== "progress";
  const code = job.status === "cancelled" ? "CANCELLED" : job.errorCode;
  return {
    tone: copy.tone,
    title: copy.title,
    // Live: the full story / episode page wording (retryable or not — that page can try again). Read-only: only the refund state.
    detail: !finished ? REFUNDED_IF_FAILS : live ? copy.description : refundNote(code, job.creditsRefunded),
    cancellable: !live && cancellable && neverSent(job),
  };
}

/** A character's newest reference job, or null when there's nothing to say (none, or it completed). */
export function characterJobOverview(job: CharacterMediaJob | null, live: boolean): OverviewJobStatus | null {
  if (!job) return null;
  return overviewStatus(jobStatusCopy(job), job, live, job.status === "queued");
}

/** A shot's newest keyframe or clip job, or null when there's nothing to say (none, or it completed). */
export function shotJobOverview(job: ShotJob | null, kind: ShotJobKind, live: boolean): OverviewJobStatus | null {
  if (!job) return null;
  // The titles don't depend on the provider; only the no-cancel line does, which the overview doesn't show.
  const copy = shotJobStatusCopy(job, kind, "kling");
  return overviewStatus(copy, job, live, copy?.cancellable ?? false);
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
export function shotGroupLabel(group: Pick<ProjectMediaShotGroup, "episodeNumber" | "versionNumber" | "current">): string {
  const version = group.versionNumber === null ? "" : ` · version ${group.versionNumber}`;
  return `Episode ${group.episodeNumber}${version}${group.current ? " (current)" : ""}`;
}

/** "Scene 2, shot 1" for each shot of a version, numbered within its scene as the episode page numbers them. */
export function shotTitles(shots: readonly { shot: { sceneNumber: number } }[]): string[] {
  const perScene = new Map<number, number>();
  return shots.map(({ shot }) => {
    const index = (perScene.get(shot.sceneNumber) ?? 0) + 1;
    perScene.set(shot.sceneNumber, index);
    return `Scene ${shot.sceneNumber}, shot ${index}`;
  });
}

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The totals row, in order. */
export function totalsList(totals: ProjectMediaTotals): { label: string; value: string }[] {
  return [
    { label: "References approved", value: `${totals.referencesApproved} of ${totals.characters}` },
    { label: "Shots", value: String(totals.shots) },
    { label: "Clips ready", value: String(totals.clipsReady) },
    { label: "Generations running", value: String(totals.jobsRunning) },
    { label: "Generations failed", value: String(totals.jobsFailed) },
    { label: "Generations refunded", value: String(totals.jobsRefunded) },
  ];
}

/** What the bounded reads left out, as the tab says it ("showing the first N"), plus how the totals then count. */
export function limitNotes({ limited, bounds }: Pick<ProjectMediaOverview, "limited" | "bounds">): string[] {
  const notes: string[] = [];
  if (limited.stories) {
    notes.push(`Showing the first ${bounds.stories} stories with media, newest first (from this project's ${bounds.storyScan} newest stories).`);
  }
  if (limited.characters) notes.push(`Showing the ${bounds.characters} newest characters.`);
  if (limited.shots) notes.push(`Showing the ${bounds.shots} newest shots.`);
  if (limited.details) notes.push("Some older statuses or files of very busy characters or shots aren't included.");
  if (notes.length > 0) notes.push("The totals count only what's shown here.");
  return notes;
}
