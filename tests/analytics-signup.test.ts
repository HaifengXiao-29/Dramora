import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * signup is recorded exactly once per account: when its credit initialization
 * is applied for the first time — by the signup action, or (if that failed)
 * by the dashboard's lazy initialization. Repeats return applied: false.
 */

const mocks = vi.hoisted(() => ({
  track: vi.fn(),
  signUp: vi.fn(),
  initializeCredits: vi.fn(),
  getAuthContext: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  }),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/analytics", () => ({ track: mocks.track }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { signUp: mocks.signUp } }) }));
vi.mock("@/lib/credits/service", () => ({ initializeCredits: mocks.initializeCredits }));
vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  isSupabaseConfigured: () => true,
  getAppUrl: () => "http://localhost:3000",
}));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: mocks.getAuthContext }));

import { signup, type AuthFormState } from "@/lib/auth/actions";
import { CreditError } from "@/lib/credits/errors";
import { getCreditSummary } from "@/lib/db/credits";

const USER = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const SIGNUP_EVENT = ["signup", { userId: USER, properties: { method: "email" } }];

const idle: AuthFormState = { status: "idle" };
function signupForm() {
  const data = new FormData();
  data.set("email", "new.writer@example.com");
  data.set("password", "correct horse battery");
  return data;
}

/** Supabase's answer for a new (or still unconfirmed) account awaiting email confirmation. */
function newAccount() {
  mocks.signUp.mockResolvedValue({ data: { user: { id: USER, identities: [{}] }, session: null }, error: null });
}

const initialized = (applied: boolean) => ({ transactionId: applied ? "t" : null, amount: 100, balance: 100, applied });

/** Fake RLS client returning the queued balance rows. */
function signedIn(rows: Array<{ balance: number; lifetime_credits: number } | null>) {
  const builder = {
    select: () => builder,
    eq: () => builder,
    abortSignal: () => builder,
    maybeSingle: async () => ({ data: rows.shift() ?? null, error: null }),
  };
  mocks.getAuthContext.mockResolvedValue({ supabase: { from: () => builder }, user: { id: USER, email: null } });
}

const signupCalls = () => mocks.track.mock.calls.filter(([event]) => event === "signup");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("signup analytics (signup action)", () => {
  it("records signup when the account's credits are initialized for the first time", async () => {
    newAccount();
    mocks.initializeCredits.mockResolvedValueOnce(initialized(true));
    await signup(idle, signupForm());
    expect(signupCalls()).toEqual([SIGNUP_EVENT]);
  });

  it("records nothing when an unconfirmed user submits the signup form again", async () => {
    newAccount();
    mocks.initializeCredits.mockResolvedValueOnce(initialized(true)).mockResolvedValue(initialized(false));

    await signup(idle, signupForm());
    await signup(idle, signupForm());
    await signup(idle, signupForm());

    expect(mocks.initializeCredits).toHaveBeenCalledTimes(3);
    expect(signupCalls()).toEqual([SIGNUP_EVENT]);
  });

  it("records nothing when initialization fails (the dashboard records it later)", async () => {
    newAccount();
    mocks.initializeCredits.mockRejectedValueOnce(new CreditError("CREDITS_UNAVAILABLE"));
    expect(await signup(idle, signupForm())).toMatchObject({ status: "success" });
    expect(mocks.track).not.toHaveBeenCalled();
  });
});

describe("signup analytics (dashboard's lazy credit initialization)", () => {
  it("records signup when the lazy initialization is the first application", async () => {
    signedIn([null, { balance: 100, lifetime_credits: 100 }]);
    mocks.initializeCredits.mockResolvedValueOnce(initialized(true));

    await expect(getCreditSummary()).resolves.toMatchObject({ status: "ready", balance: 100 });
    expect(signupCalls()).toEqual([SIGNUP_EVENT]);
  });

  it("records nothing when the credits were already initialized (applied: false) or exist", async () => {
    signedIn([null, { balance: 100, lifetime_credits: 100 }]);
    mocks.initializeCredits.mockResolvedValueOnce(initialized(false));
    await expect(getCreditSummary()).resolves.toMatchObject({ status: "ready" });

    signedIn([{ balance: 40, lifetime_credits: 100 }]);
    await expect(getCreditSummary()).resolves.toMatchObject({ status: "ready", balance: 40 });

    expect(mocks.initializeCredits).toHaveBeenCalledTimes(1);
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("records nothing when the lazy initialization fails", async () => {
    signedIn([null]);
    mocks.initializeCredits.mockRejectedValueOnce(new CreditError("CREDITS_UNAVAILABLE"));
    await expect(getCreditSummary()).resolves.toEqual({ status: "unavailable" });
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("counts an account once when signup's initialization failed and the dashboard's succeeded", async () => {
    newAccount();
    mocks.initializeCredits
      .mockRejectedValueOnce(new CreditError("CREDITS_UNAVAILABLE")) // signup
      .mockResolvedValueOnce(initialized(true)) // first dashboard visit
      .mockResolvedValue(initialized(false)); // any later attempt

    await signup(idle, signupForm());
    signedIn([null, { balance: 100, lifetime_credits: 100 }]);
    await getCreditSummary();
    // A second signup submission and a racing lazy initialization change nothing.
    await signup(idle, signupForm());
    signedIn([null, { balance: 100, lifetime_credits: 100 }]);
    await getCreditSummary();

    expect(signupCalls()).toEqual([SIGNUP_EVENT]);
  });
});
