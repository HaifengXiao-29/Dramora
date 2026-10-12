import "server-only";

/**
 * The provider-independent media interfaces (M11, decision D-1). Application
 * code depends only on these; each vendor's request format, auth, polling and
 * error mapping live in one adapter file under lib/media/providers/ (P1.2:
 * the Gemini image adapter, gemini.ts; P1.3: the Kling image-to-video
 * adapter, kling.ts). The local-development simulators (simulated-image.ts,
 * simulated-video.ts) implement the same interfaces, behind their own gate in
 * lib/media/config.ts. Tests use tests/support/fake-media.ts, and no
 * environment variable can select a fake in the app.
 *
 * Everything a provider returns is untrusted: files are validated
 * (lib/media/validate.ts) before they are stored, result URLs are fetched only
 * from the provider's allow-listed hosts, and callbacks only wake a job.
 */

/** How a provider call failed, normalized by the adapter. */
export type MediaProviderErrorCode =
  /** The provider refused the content (prompt or input image): never retried. */
  | "CONTENT_REJECTED"
  /** The provider refused the request itself (parameters, input format): never retried. */
  | "INVALID_REQUEST"
  | "RATE_LIMITED"
  /** Over the provider's concurrent-task limit (shared by every user). */
  | "CONCURRENCY_LIMITED"
  | "UNAVAILABLE"
  | "TIMEOUT"
  /**
   * The request was sent but its outcome is unknown (connection lost, timed
   * out after sending): a task may exist. Reconcile by job id, never resubmit blindly.
   */
  | "AMBIGUOUS"
  | "NOT_FOUND";

export const MEDIA_PROVIDER_ERROR_CODES = [
  "CONTENT_REJECTED",
  "INVALID_REQUEST",
  "RATE_LIMITED",
  "CONCURRENCY_LIMITED",
  "UNAVAILABLE",
  "TIMEOUT",
  "AMBIGUOUS",
  "NOT_FOUND",
] as const satisfies readonly MediaProviderErrorCode[];

/** Codes worth another attempt later (with backoff); the others are final. */
const RETRYABLE: ReadonlySet<MediaProviderErrorCode> = new Set([
  "RATE_LIMITED",
  "CONCURRENCY_LIMITED",
  "UNAVAILABLE",
  "TIMEOUT",
  "AMBIGUOUS",
]);

/** A provider's request id is kept only when it looks like an id (never free text from a response). */
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * A normalized provider failure. Its message is fixed (the code), never the
 * provider's response text, which can quote prompts or carry signed URLs.
 */
export class MediaProviderError extends Error {
  readonly code: MediaProviderErrorCode;
  readonly retryable: boolean;
  /** The provider's id for the failed request, to look it up with the provider. */
  readonly providerRequestId?: string;

  constructor(
    code: MediaProviderErrorCode,
    options: { retryable?: boolean; providerRequestId?: string; cause?: unknown } = {},
  ) {
    super(`Media provider error: ${code}`, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "MediaProviderError";
    this.code = code;
    this.retryable = options.retryable ?? RETRYABLE.has(code);
    if (options.providerRequestId !== undefined && SAFE_ID.test(options.providerRequestId)) {
      this.providerRequestId = options.providerRequestId;
    }
  }
}

export function isMediaProviderError(error: unknown): error is MediaProviderError {
  return error instanceof MediaProviderError;
}

/** What a call cost the provider account, when the provider reports it (recorded as actual spend). */
export type MediaUsage = { units?: number; costUsdMicros?: number };

/** The image provider's two 9:16 output sizes (lib/config/media.ts IMAGE_SIZES_9X16). */
export type ImageSize = "1K" | "2K";

export type ImageGenerationRequest = {
  prompt: string;
  /** Approved character references to keep consistent (validated files from our storage). */
  referenceImages: { bytes: Uint8Array; mime: string }[];
  size: ImageSize;
};

export type ImageGenerationResult = { bytes: Uint8Array; mime: string; usage: MediaUsage };

/** Synchronous image generation: one call returns the file (aborted at MEDIA_TIMINGS.imageCallTimeoutMs). */
export interface ImageProvider {
  readonly name: string;
  readonly model: string;
  /** Version of the price table estimateUsdMicros uses (stored with every job). */
  readonly priceVersion: string;
  /** Estimated provider cost of one call, in micro-dollars, reserved against the spending caps before the charge. */
  estimateUsdMicros(request: { size: ImageSize; referenceImageCount: number }): number;
  generate(request: ImageGenerationRequest, signal: AbortSignal): Promise<ImageGenerationResult>;
}

export type VideoAudio = "native" | "off";

export type VideoSubmitRequest = {
  /** Our job id, sent as the provider's external task id: the key for reconciliation. */
  jobId: string;
  prompt: string;
  /** A short-lived signed URL of the shot's approved keyframe (image-to-video: the clip's first frame). */
  firstFrameUrl: string;
  durationSeconds: number;
  audio: VideoAudio;
};

/** A provider task's state, as the provider reports it. */
export type VideoTaskStatus =
  | { state: "queued" | "processing" }
  | { state: "completed"; resultUrl: string; usage: MediaUsage }
  | { state: "failed"; code: MediaProviderErrorCode; contentRejected: boolean; usage?: MediaUsage };

/**
 * The result URL scheme of the local video simulator (simulated-video.ts):
 * the worker hands such a URL to the provider's downloadResult instead of
 * fetching it — and only when that provider defines it.
 */
export const SIMULATED_RESULT_SCHEME = "simulated:";

/** Asynchronous image-to-video: submit a task, then poll (or wake on a verified callback). */
export interface VideoProvider {
  readonly name: string;
  readonly model: string;
  /** Clip durations (seconds) the model accepts. */
  readonly durations: readonly number[];
  /** Version of the price table estimateUsdMicros uses (stored with every job). */
  readonly priceVersion: string;
  /**
   * Whether a submit whose outcome was unknown may be sent again with the
   * SAME job id once two lookups (reconcileLookupGapMs apart) found no task.
   * That is safe only when the provider is known to refuse a duplicate
   * external id and to show a created task to lookups at once. False (Kling:
   * both are undocumented, decision record §4 item 9): the worker never
   * resubmits — after the two misses the job fails EXPIRED and is refunded;
   * a late result is still delivered free on a verified callback.
   */
  readonly supportsSameIdResubmit: boolean;
  /** Estimated provider cost of one clip, in micro-dollars, reserved against the spending caps before the charge. */
  estimateUsdMicros(request: { durationSeconds: number; audio: VideoAudio }): number;
  /** Creates the task. AMBIGUOUS / TIMEOUT errors mean a task may exist: reconcile with findByJobId. */
  submit(request: VideoSubmitRequest, signal: AbortSignal): Promise<{ taskId: string }>;
  status(taskId: string, signal: AbortSignal): Promise<VideoTaskStatus>;
  /**
   * The task created for our job id (the provider's external task id), or
   * null when there is none. Null must mean "no such task" (it feeds the
   * two-miss rule), never "couldn't tell": a failed or unclear lookup throws.
   */
  findByJobId(jobId: string, signal: AbortSignal): Promise<{ taskId: string; status: VideoTaskStatus } | null>;
  /** Only where the provider supports it (Kling doesn't). */
  cancel?(taskId: string, signal: AbortSignal): Promise<"cancelled" | "not_cancellable">;
  /**
   * The local video simulator's result bytes (simulated-video.ts): the worker
   * calls it ONLY for a result URL with the "simulated:" scheme, and only
   * when the provider defines it. Every https result — every real provider's
   * — is fetched by the worker itself, from the provider's allow-listed hosts
   * (MediaProviders.resultHosts); real adapters never define this.
   */
  downloadResult?(resultUrl: string, signal: AbortSignal): Promise<Uint8Array>;
}

/**
 * The providers the media service runs with, injected into it (deps).
 * getMediaProviders() (lib/media/config.ts) wires them: behind the
 * development-only gate the local simulators (image and video); otherwise the
 * Gemini image adapter when GEMINI_API_KEY is set and the Kling video adapter
 * when KLING_API_KEY and KLING_RESULT_HOSTS are set — else none.
 */
export type MediaProviders = {
  image: ImageProvider | null;
  video: VideoProvider | null;
  /** Callback signing secret per provider name (Standard Webhooks "whsec_…"); absent = callbacks refused (503). */
  callbackSecrets: Record<string, string>;
  /** Hosts each provider's result URLs may be fetched from (https only, exact host match). */
  resultHosts: Record<string, readonly string[]>;
};
