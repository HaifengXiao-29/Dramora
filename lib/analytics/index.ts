import "server-only";

import { after } from "next/server";
import { z } from "zod";

import {
  ANALYTICS_EVENTS,
  isUserEventName,
  parseEventProperties,
  type AnalyticsProperties,
  type UserEventName,
} from "@/lib/analytics/events";
import { countedPagePath } from "@/lib/analytics/pages";
import { logger } from "@/lib/logger";
import { consumeRateLimit, userSubject } from "@/lib/rate-limit";
import { createAdminClient, isAdminClientConfigured } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";

/**
 * First-party product analytics (server-only, provider-neutral).
 *
 *   track(event, { userId, properties })
 *     → validate against the catalog (lib/analytics/events.ts)
 *     → every sink: a structured log line + a row in analytics_events
 *       (up to a per-user daily limit: RATE_LIMITS.analyticsEvents)
 *   trackPageView(path)
 *     → public pages that exist only (lib/analytics/pages.ts: the home page,
 *       the tools index and each published tool page — never a made-up path)
 *     → every sink: a log line + the anonymous daily count for that path
 *
 * Analytics must never break or slow down the user's request: inside a
 * request the work runs after the response (next/server `after`); outside one
 * (tests, scripts) it is awaited. Either way nothing here throws — failures
 * are logged and dropped.
 *
 * A product-analytics provider can be added later as one more sink.
 */

export type AnalyticsEventRecord = {
  event: UserEventName;
  userId: string;
  properties: Record<string, unknown>;
  /** When track() was called (the database write may happen after the response). */
  occurredAt: string;
};

export type PageViewRecord = { path: string };

export type AnalyticsSink = {
  name: string;
  event?(record: AnalyticsEventRecord): Promise<void> | void;
  pageView?(record: PageViewRecord): Promise<void> | void;
};

/** Structured log line — always on, so events are visible even without a database. */
const logSink: AnalyticsSink = {
  name: "log",
  event: ({ event, userId, properties }) => logger.info(`analytics.${event}`, { userId, properties }),
  pageView: ({ path }) => logger.info("analytics.page_viewed", { path }),
};

/**
 * Funnel events that can't be looped, so the per-user backstop never drops
 * (or counts) them: signup is recorded once per account, and the Stripe
 * events once per verified webhook event (replays aren't recorded).
 */
const UNCAPPED_EVENTS: ReadonlySet<UserEventName> = new Set(["signup", "checkout_completed", "subscription_paid"]);

/**
 * analytics_events / analytics_daily_counts through the service-role client.
 * A user's events are stored up to RATE_LIMITS.analyticsEvents per day, so no
 * loop (e.g. creating and deleting projects) can grow the table without bound;
 * past it they're only logged (plus the limiter's rate_limit.exceeded line).
 * The limiter fails open: while it's down, events are stored. Anonymous page
 * views are bounded in SQL instead (increment_analytics_count).
 */
const databaseSink: AnalyticsSink = {
  name: "database",
  async event({ event, userId, properties, occurredAt }) {
    if (!isAdminClientConfigured()) return;
    const admin = createAdminClient();
    if (!UNCAPPED_EVENTS.has(event) && !(await consumeRateLimit("analyticsEvents", userSubject(userId)))) return;
    const { error } = await admin.from("analytics_events").insert({
      event,
      user_id: userId,
      properties: properties as { [key: string]: Json },
      occurred_at: occurredAt,
    });
    if (error) throw error;
  },
  async pageView({ path }) {
    if (!isAdminClientConfigured()) return;
    const { error } = await createAdminClient().rpc("increment_analytics_count", {
      p_event: "page_viewed",
      p_path: path,
    });
    if (error) throw error;
  },
};

const SINKS: readonly AnalyticsSink[] = [logSink, databaseSink];

/** Runs `task` after the response when inside a request, else now. Never rejects. */
function schedule(label: string, task: () => Promise<void>): Promise<void> {
  const safe = () =>
    task().catch((error: unknown) => {
      logger.error("analytics.failed", { event: label, error });
    });
  try {
    after(safe);
    return Promise.resolve();
  } catch {
    // Outside a request scope (tests, scripts, build): record it now.
    return safe();
  }
}

async function deliver<R>(label: string, record: R, pick: (sink: AnalyticsSink) => ((record: R) => Promise<void> | void) | undefined) {
  await Promise.all(
    SINKS.map(async (sink) => {
      const handler = pick(sink);
      if (!handler) return;
      try {
        await handler.call(sink, record);
      } catch (error) {
        logger.error("analytics.sink_failed", { event: label, sink: sink.name, error });
      }
    }),
  );
}

const userIdSchema = z.guid();

/** `properties` may be omitted only for events whose properties are all optional. */
type PropertiesOption<E extends UserEventName> =
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- "{} extends P": P has no required keys
  {} extends AnalyticsProperties<E> ? { properties?: AnalyticsProperties<E> } : { properties: AnalyticsProperties<E> };

export type TrackOptions<E extends UserEventName> = {
  /** The internal user id — from the verified session or a verified webhook, never from client input. */
  userId: string;
} & PropertiesOption<E>;

/**
 * Records a product event for a user. Invalid events (unknown name, bad user
 * id, properties that don't match the catalog) are logged and dropped.
 * Never throws; inside a request it returns immediately.
 */
export function track<E extends UserEventName>(event: E, options: TrackOptions<E>): Promise<void> {
  try {
    if (!isUserEventName(event)) {
      logger.warn("analytics.invalid_event", { event: String(event).slice(0, 64), problem: "unknown_event" });
      return Promise.resolve();
    }
    if (!userIdSchema.safeParse(options?.userId).success) {
      logger.warn("analytics.invalid_event", { event, problem: "invalid_user_id" });
      return Promise.resolve();
    }
    const parsed = parseEventProperties(event, options.properties);
    if (!parsed.success) {
      // Field names only — never the submitted values.
      logger.warn("analytics.invalid_event", { event, problem: "invalid_properties", fields: parsed.fields });
      return Promise.resolve();
    }

    const record: AnalyticsEventRecord = {
      event,
      userId: options.userId,
      properties: parsed.data,
      occurredAt: new Date().toISOString(),
    };
    return schedule(event, () => deliver(event, record, (sink) => sink.event));
  } catch (error) {
    logger.error("analytics.failed", { event: String(event).slice(0, 64), error });
    return Promise.resolve();
  }
}

/**
 * Counts one anonymous visit to a public page that exists (aggregate daily
 * count per path; no identifiers). Every other path — including slug-shaped
 * ones that aren't published pages — is ignored silently and never reaches
 * the database. Never throws; inside a request it returns immediately.
 */
export function trackPageView(path: unknown): Promise<void> {
  try {
    const normalized = countedPagePath(path);
    if (!normalized) return Promise.resolve();
    const record: PageViewRecord = { path: normalized };
    return schedule("page_viewed", () => deliver("page_viewed", record, (sink) => sink.pageView));
  } catch (error) {
    logger.error("analytics.failed", { event: "page_viewed", error });
    return Promise.resolve();
  }
}

/** Exposed for tests and documentation. */
export const ANALYTICS_SINKS = SINKS.map((sink) => sink.name);
export { ANALYTICS_EVENTS };
