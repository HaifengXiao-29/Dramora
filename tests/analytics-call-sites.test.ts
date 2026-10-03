import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The analytics call sites that have no other unit tests: signup,
 * project_created, checkout_started and subscription_paid. (Analyzer, story,
 * episode, credit and webhook events are asserted in those modules' own tests.)
 */

const mocks = vi.hoisted(() => ({
  track: vi.fn(),
  signUp: vi.fn(),
  initializeCredits: vi.fn(),
  createProject: vi.fn(),
  getAuthContext: vi.fn(),
  revalidatePath: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  }),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/analytics", () => ({ track: mocks.track }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { signUp: mocks.signUp } }) }));
vi.mock("@/lib/credits/service", () => ({ initializeCredits: mocks.initializeCredits, grantCredits: vi.fn() }));
vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  isSupabaseConfigured: () => true,
  getAppUrl: () => "http://localhost:3000",
}));
vi.mock("@/lib/db/projects", () => ({
  createProject: mocks.createProject,
  deleteProject: vi.fn(),
  updateProject: vi.fn(),
}));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: mocks.getAuthContext }));

import { signup, type AuthFormState } from "@/lib/auth/actions";
import { createBillingService } from "@/lib/billing/service";
import type { BillingRepository } from "@/lib/billing/repository";
import { CreditError } from "@/lib/credits/errors";
import { AppError } from "@/lib/errors";
import { createProjectAction, type ProjectFormState } from "@/lib/projects/actions";
import { FakeStripe } from "@/tests/support/fake-stripe";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const PROJECT_ID = "5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d";

function formData(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

async function settle<T>(promise: Promise<T>) {
  return promise.then(
    (value) => value,
    (error: unknown) => error,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.initializeCredits.mockResolvedValue({ applied: true });
});

describe("signup analytics", () => {
  const idle: AuthFormState = { status: "idle" };
  const signupForm = () => formData({ email: "New.Writer@Example.com", password: "correct horse battery" });

  it("records signup for a new account with the user id only", async () => {
    mocks.signUp.mockResolvedValue({ data: { user: { id: USER, identities: [{}] }, session: null }, error: null });
    await signup(idle, signupForm());

    expect(mocks.track).toHaveBeenCalledTimes(1);
    expect(mocks.track).toHaveBeenCalledWith("signup", { userId: USER, properties: { method: "email" } });
    expect(JSON.stringify(mocks.track.mock.calls).toLowerCase()).not.toContain("example.com");
  });

  it("records signup when the user is signed in immediately", async () => {
    mocks.signUp.mockResolvedValue({ data: { user: { id: USER, identities: [{}] }, session: {} }, error: null });
    expect(await settle(signup(idle, signupForm()))).toMatchObject({ message: "NEXT_REDIRECT" });
    expect(mocks.track).toHaveBeenCalledWith("signup", { userId: USER, properties: { method: "email" } });
  });

  it("records nothing for an already-registered email, a failed or an invalid signup", async () => {
    mocks.signUp.mockResolvedValue({ data: { user: { id: USER, identities: [] }, session: null }, error: null });
    await signup(idle, signupForm());
    mocks.signUp.mockResolvedValue({ data: { user: null, session: null }, error: { code: "weak_password", status: 422 } });
    await signup(idle, signupForm());
    await signup(idle, formData({ email: "nope", password: "x" }));
    expect(mocks.track).not.toHaveBeenCalled();
  });
});

describe("project_created analytics", () => {
  const idle: ProjectFormState = { status: "idle" };
  const projectForm = () => formData({ name: "The Lighthouse Ledger", description: "Secret plan", genre: "mystery" });

  it("records project_created for the session user without project content", async () => {
    mocks.createProject.mockResolvedValue({ id: PROJECT_ID });
    mocks.getAuthContext.mockResolvedValue({ user: { id: USER, email: "a@example.com" }, supabase: {} });

    expect(await settle(createProjectAction(idle, projectForm()))).toMatchObject({ message: "NEXT_REDIRECT" });
    expect(mocks.track.mock.calls).toEqual([["project_created", { userId: USER }]]);
  });

  it("records nothing when the project isn't created", async () => {
    mocks.createProject.mockRejectedValue(new AppError("UNAUTHORIZED"));
    await createProjectAction(idle, projectForm());
    await createProjectAction(idle, formData({ name: "" }));
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("still redirects if the session can't be read for analytics", async () => {
    mocks.createProject.mockResolvedValue({ id: PROJECT_ID });
    mocks.getAuthContext.mockRejectedValue(new Error("cookies unavailable"));
    expect(await settle(createProjectAction(idle, projectForm()))).toMatchObject({ message: "NEXT_REDIRECT" });
    expect(mocks.track).not.toHaveBeenCalled();
  });
});

describe("checkout_started analytics", () => {
  const PRICE = "price_1AnalyticsPro";

  afterEach(() => vi.unstubAllEnvs());

  function makeService(blocking: boolean) {
    vi.stubEnv("STRIPE_PRO_PRICE_ID", PRICE);
    const stripe = new FakeStripe();
    stripe.addPrice(PRICE, 4900);
    const repo = {
      findBlockingSubscription: vi.fn(async () => (blocking ? { id: "sub_row" } : null)),
      beginOperation: vi.fn(async () => true),
      endOperation: vi.fn(async () => undefined),
      findCustomerIdForUser: vi.fn(async () => "cus_existing"),
      findUserIdForCustomer: vi.fn(async () => USER),
    } as unknown as BillingRepository;
    return createBillingService({
      gateway: stripe,
      repo,
      grantCredits: vi.fn(),
      settings: () => ({ secretKey: "sk_test_simulated", mode: "test", portalConfigurationId: "bpc_simulated" }),
      appUrl: () => "http://localhost:3000",
      now: () => new Date(),
    });
  }

  it("records the plan when a Checkout session is created", async () => {
    const url = await makeService(false).createCheckoutSession({ id: USER, email: "a@example.com" }, "pro");
    expect(url).toBeTruthy();
    expect(mocks.track.mock.calls).toEqual([["checkout_started", { userId: USER, properties: { plan: "pro" } }]]);
  });

  it("records nothing when no session is created", async () => {
    const service = makeService(true);
    await expect(service.createCheckoutSession({ id: USER, email: null }, "pro")).rejects.toMatchObject({
      code: "ALREADY_SUBSCRIBED",
    });
    await expect(service.createCheckoutSession({ id: USER, email: null }, "price_123")).rejects.toMatchObject({
      code: "INVALID_PLAN",
    });
    expect(mocks.track).not.toHaveBeenCalled();
  });
});

describe("subscription_paid analytics", () => {
  const PRICE = "price_1AnalyticsPaidPro";
  const CUSTOMER = "cus_paid";

  afterEach(() => vi.unstubAllEnvs());

  /** A real billing service over FakeStripe, with an idempotent in-memory credit ledger. */
  function setup() {
    vi.stubEnv("STRIPE_PRO_PRICE_ID", PRICE);
    const stripe = new FakeStripe();
    stripe.addPrice(PRICE, 4900);
    const references = new Set<string>();
    const grantCredits = vi.fn(async ({ referenceId, amount }: { referenceId: string; amount: number }) => {
      const applied = !references.has(referenceId);
      references.add(referenceId);
      return { transactionId: `tx:${referenceId}`, amount, balance: amount, applied };
    });
    const repo = {
      findUserIdForCustomer: vi.fn(async () => USER),
      upsertSubscription: vi.fn(async () => ({ written: true, status: "active", planKey: "pro" })),
    } as unknown as BillingRepository;
    const service = createBillingService({
      gateway: stripe,
      repo,
      grantCredits: grantCredits as never,
      settings: () => ({ secretKey: "sk_test_simulated", mode: "test", portalConfigurationId: "bpc_simulated" }),
      appUrl: () => "http://localhost:3000",
      now: () => new Date(),
    });
    return { stripe, service, grantCredits };
  }

  async function subscribe(stripe: FakeStripe) {
    const session = await stripe.createCheckoutSession({
      customerId: CUSTOMER,
      priceId: PRICE,
      userId: USER,
      planKey: "pro",
      successUrl: "http://localhost:3000/billing/success",
      cancelUrl: "http://localhost:3000/billing/cancel",
    });
    return stripe.completeCheckout(session.id);
  }

  const paidCalls = () => mocks.track.mock.calls.filter(([event]) => event === "subscription_paid");

  it("records the plan once, when the first invoice is paid and its credits are granted", async () => {
    const { stripe, service } = setup();
    const { invoiceId } = await subscribe(stripe);

    expect(await service.handleInvoicePaid(invoiceId)).toMatch(/^monthly credits granted/);
    expect(paidCalls()).toEqual([["subscription_paid", { userId: USER, properties: { plan: "pro" } }]]);
  });

  it("never counts a retried invoice.paid or a refresh again", async () => {
    const { stripe, service, grantCredits } = setup();
    const { invoiceId } = await subscribe(stripe);

    await service.handleInvoicePaid(invoiceId);
    expect(await service.handleInvoicePaid(invoiceId)).toMatch(/already granted/);
    await service.handleInvoicePaid(invoiceId);
    expect(grantCredits).toHaveBeenCalledTimes(3);
    expect(paidCalls()).toHaveLength(1);
  });

  it("doesn't count renewals or a first invoice whose credits were already granted", async () => {
    const { stripe, service, grantCredits } = setup();
    const { subscriptionId, invoiceId } = await subscribe(stripe);
    await service.handleInvoicePaid(invoiceId);
    mocks.track.mockClear();

    expect(await service.handleInvoicePaid(stripe.renew(subscriptionId))).toMatch(/^monthly credits granted/);
    expect(paidCalls()).toEqual([]);

    // Same reference already granted with a different amount: the invoice was counted before.
    const second = await subscribe(stripe);
    grantCredits.mockRejectedValueOnce(new CreditError("CREDIT_TRANSACTION_ALREADY_EXISTS"));
    expect(await service.handleInvoicePaid(second.invoiceId)).toMatch(/already granted \(different amount\)/);
    expect(paidCalls()).toEqual([]);
  });

  it("doesn't count an invoice that grants nothing", async () => {
    const { stripe, service } = setup();
    const { invoiceId } = await subscribe(stripe);
    stripe.invoices.get(invoiceId)!.status = "open";

    expect(await service.handleInvoicePaid(invoiceId)).toMatch(/^no credits/);
    expect(paidCalls()).toEqual([]);
  });
});
