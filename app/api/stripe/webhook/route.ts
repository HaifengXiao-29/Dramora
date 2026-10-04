import { getStripeKey } from "@/lib/billing/config";
import { createBillingRepository } from "@/lib/billing/repository";
import { getBillingService } from "@/lib/billing/service";
import { createStripeGateway } from "@/lib/billing/stripe";
import { handleStripeWebhook, type WebhookDeps } from "@/lib/billing/webhooks";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Stripe webhook endpoint. The raw body (request.text()) is required for
 * signature verification — never parse it before verifying.
 */
export async function POST(request: Request): Promise<Response> {
  let deps: WebhookDeps;
  try {
    deps = {
      gateway: createStripeGateway(),
      repo: createBillingRepository(createAdminClient()),
      service: getBillingService(),
      // Read per event: null (→ 503) without a usable key, e.g. one whose mode
      // differs from STRIPE_EXPECTED_MODE.
      mode: () => getStripeKey()?.mode ?? null,
    };
  } catch (error) {
    logger.error("billing.webhook_unavailable", { error });
    return Response.json({ received: false }, { status: 503 });
  }

  const rawBody = await request.text();
  const result = await handleStripeWebhook(rawBody, request.headers.get("stripe-signature"), deps);
  return Response.json(result.body, { status: result.httpStatus });
}
