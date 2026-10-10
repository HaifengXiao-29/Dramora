import "server-only";

import { track } from "@/lib/analytics";
import type { StripeMode } from "@/lib/billing/config";
import type { BillingEvent, BillingGateway } from "@/lib/billing/gateway";
import { parsePaidPlanKey } from "@/lib/billing/plans";
import type { BillingRepository } from "@/lib/billing/repository";
import type { BillingService, SyncResult } from "@/lib/billing/service";
import { isSubscriptionStatus } from "@/lib/billing/types";
import { logger, redactText } from "@/lib/logger";

/**
 * Stripe webhook processing.
 *
 *   verify signature (raw body)
 *     → check the event's mode (livemode) against the configured key's mode
 *     → claim the event in the database (unique event id + lease)
 *     → run business effects (each idempotent: subscription upsert by id,
 *       credit grants by deterministic reference)
 *     → mark processed — only after every effect succeeded
 *
 * Responses: 200 processed / duplicate / ignored; 400 bad signature; 409 the
 * same event is being processed by another delivery (Stripe retries later);
 * 500 processing failed (recorded as failed; Stripe retries); 503 not configured.
 *
 * An event of the other Stripe mode (a test event reaching a live deployment
 * or the reverse — only possible with a mismatched STRIPE_WEBHOOK_SECRET) is
 * never processed: no sync, no credits. It is logged and acknowledged (200),
 * without being recorded, so Stripe stops retrying it.
 */

export const HANDLED_EVENT_TYPES = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
  // A scheduled downgrade lives on a subscription schedule; changing the
  // schedule doesn't touch the subscription, so these keep the local
  // "Changes to … on …" state in sync.
  "subscription_schedule.created",
  "subscription_schedule.updated",
  "subscription_schedule.released",
  "subscription_schedule.canceled",
  "subscription_schedule.completed",
  "subscription_schedule.aborted",
] as const;

export type WebhookResult = {
  httpStatus: 200 | 400 | 409 | 500 | 503;
  body: { received: boolean; result?: string };
};

export type WebhookDeps = {
  gateway: BillingGateway;
  repo: BillingRepository;
  service: BillingService;
  /** Mode of the configured Stripe key (lib/billing/config.ts getStripeKey), or null when unusable. */
  mode: () => StripeMode | null;
};

const MAX_DESCRIPTION_LENGTH = 500;

function isHttpStatus(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599;
}

/**
 * True for a Stripe API error carrying Stripe's HTTP response — the same
 * test as the logger's (lib/logger.ts): by shape (statusCode, raw, rawType,
 * which the SDK always assigns; class names don't survive minification),
 * with the SDK base class name as a fallback.
 */
function isStripeResponseError(error: Error): boolean {
  const source = error as unknown as Record<string, unknown>;
  if (!isHttpStatus(source.statusCode)) return false;
  if ("raw" in source && "rawType" in source) return true;
  for (let proto = Object.getPrototypeOf(error); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    if ((proto as { constructor?: { name?: unknown } }).constructor?.name === "StripeError") return true;
  }
  return false;
}

/**
 * A short, safe description for logs and the event record
 * (stripe_webhook_events.error_message): never a payload. Keeps Stripe's
 * error type, code, HTTP status and request id so a failure can be found in
 * Stripe → Developers → Logs, but not the message of a Stripe API error: it
 * quotes Stripe's response, which can repeat submitted parameters (emails,
 * names) — the logger drops it for the same reason. Emails and key-like
 * secrets are redacted from what remains, which is stored.
 */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    const withType = error as Error & { type?: string; code?: string; statusCode?: unknown; requestId?: unknown };
    const prefix = [error.name, withType.type, withType.code].filter(Boolean).join("/");
    const details = [
      isHttpStatus(withType.statusCode) ? `status ${withType.statusCode}` : null,
      typeof withType.requestId === "string" ? `request ${withType.requestId}` : null,
    ].filter(Boolean);
    const suffix = details.length > 0 ? ` (${details.join(", ")})` : "";
    const message = isStripeResponseError(error) ? "" : `: ${error.message}`;
    return redactText(`${prefix}${message}${suffix}`, MAX_DESCRIPTION_LENGTH);
  }
  return redactText(String(error), MAX_DESCRIPTION_LENGTH);
}

/**
 * Processed outcomes that need a look: a paid invoice that granted nothing,
 * an event for a customer this app doesn't know, or an event type the
 * endpoint shouldn't be subscribed to. Stripe won't retry them.
 */
function needsAttention(note: string): boolean {
  return note.startsWith("ignored:") || note.startsWith("no credits:");
}

function syncNote(result: SyncResult): string {
  return result.outcome === "synced"
    ? `synced: ${result.status}${result.planKey ? ` (${result.planKey})` : ""}`
    : `ignored: ${result.reason}`;
}

/** Analytics for a completed subscription checkout (plan and status only). */
function trackCheckoutCompleted(result: SyncResult): () => Promise<void> {
  return async () => {
    if (result.outcome !== "synced") return;
    await track("checkout_completed", {
      userId: result.userId,
      properties: {
        plan: parsePaidPlanKey(result.planKey) ?? undefined,
        status: isSubscriptionStatus(result.status) ? result.status : undefined,
      },
    });
  };
}

/** `onProcessed` collects effects to run once the event is recorded as processed. */
async function dispatch(
  event: BillingEvent,
  service: BillingService,
  onProcessed: (() => Promise<void>)[],
): Promise<string> {
  switch (event.type) {
    case "checkout.session.completed": {
      const checkout = event.checkout;
      if (!checkout || checkout.mode !== "subscription") return "ignored: not a subscription checkout";
      if (!checkout.subscriptionId) return "ignored: checkout without subscription";
      // Establishes the subscription locally; credits come from invoice.paid.
      const result = await service.syncSubscription(checkout.subscriptionId);
      onProcessed.push(trackCheckoutCompleted(result));
      return syncNote(result);
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      if (!event.objectId) throw new Error(`${event.type} without object id`);
      return syncNote(await service.syncSubscription(event.objectId));
    }
    case "invoice.paid": {
      if (!event.objectId) throw new Error("invoice.paid without object id");
      return service.handleInvoicePaid(event.objectId);
    }
    case "invoice.payment_failed": {
      if (!event.objectId) throw new Error("invoice.payment_failed without object id");
      return service.handleInvoicePaymentFailed(event.objectId);
    }
    case "subscription_schedule.created":
    case "subscription_schedule.updated":
    case "subscription_schedule.released":
    case "subscription_schedule.canceled":
    case "subscription_schedule.completed":
    case "subscription_schedule.aborted": {
      if (!event.scheduleSubscriptionId) return "ignored: schedule without subscription";
      return syncNote(await service.syncSubscription(event.scheduleSubscriptionId));
    }
    default:
      return `ignored: unhandled event type ${event.type}`;
  }
}

/** Processes one verified event exactly once (effects are idempotent on retry). */
export async function processStripeEvent(
  event: BillingEvent,
  deps: Pick<WebhookDeps, "repo" | "service" | "mode">,
): Promise<WebhookResult> {
  const mode = deps.mode();
  if (!mode) {
    logger.error("billing.webhook_not_configured", { missing: "STRIPE_SECRET_KEY", eventId: event.id });
    return { httpStatus: 503, body: { received: false } };
  }
  if (event.livemode !== (mode === "live")) {
    // Never processed, so it can never sync state or grant credits.
    logger.error("billing.webhook_mode_mismatch", {
      eventId: event.id,
      type: event.type,
      eventMode: event.livemode ? "live" : "test",
      keyMode: mode,
    });
    return { httpStatus: 200, body: { received: true, result: "ignored" } };
  }

  let claim;
  try {
    claim = await deps.repo.claimEvent(event.id, event.type);
  } catch (error) {
    logger.error("billing.webhook_claim_failed", { eventId: event.id, type: event.type, error });
    return { httpStatus: 500, body: { received: false } };
  }

  if (claim === "already_processed") {
    logger.info("billing.webhook_duplicate", { eventId: event.id, type: event.type });
    return { httpStatus: 200, body: { received: true, result: "duplicate" } };
  }
  if (claim === "in_progress") {
    logger.info("billing.webhook_in_progress", { eventId: event.id, type: event.type });
    return { httpStatus: 409, body: { received: false, result: "in_progress" } };
  }

  const startedAt = performance.now();
  const onProcessed: (() => Promise<void>)[] = [];
  try {
    const note = await dispatch(event, deps.service, onProcessed);
    await deps.repo.completeEvent(event.id, note);
    logger.info("billing.webhook_processed", {
      eventId: event.id,
      type: event.type,
      note,
      latencyMs: Math.round(performance.now() - startedAt),
    });
    if (needsAttention(note)) logger.warn("billing.webhook_ignored", { eventId: event.id, type: event.type, note });
    // Only now: a failed attempt is retried, a processed event never runs again.
    for (const effect of onProcessed) await effect();
    return { httpStatus: 200, body: { received: true, result: "processed" } };
  } catch (error) {
    const message = describeError(error);
    await deps.repo.failEvent(event.id, message).catch((failError: unknown) => {
      logger.error("billing.webhook_fail_record_failed", { eventId: event.id, error: failError });
    });
    logger.error("billing.webhook_failed", { eventId: event.id, type: event.type, error: message });
    return { httpStatus: 500, body: { received: false } };
  }
}

/** Verifies the signature over the raw body, then processes the event. */
export async function handleStripeWebhook(
  rawBody: string,
  signature: string | null,
  deps: WebhookDeps,
): Promise<WebhookResult> {
  if (!signature) {
    // A misrouted request or a proxy stripping the header: visible in the logs.
    logger.warn("billing.webhook_missing_signature", {});
    return { httpStatus: 400, body: { received: false } };
  }

  let event: BillingEvent;
  try {
    event = deps.gateway.constructEvent(rawBody, signature);
  } catch (error) {
    if (error instanceof Error && error.name === "StripeNotConfiguredError") {
      logger.error("billing.webhook_not_configured", { error: error.message });
      return { httpStatus: 503, body: { received: false } };
    }
    // Never log the payload or the secret — only that verification failed.
    logger.warn("billing.webhook_invalid_signature", { error: describeError(error) });
    return { httpStatus: 400, body: { received: false } };
  }

  return processStripeEvent(event, deps);
}
