import { cloneElement, createElement, Fragment, type ReactElement, type ReactNode } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { SubscriptionStatus, SubscriptionSummary } from "@/lib/billing/types";
import type { PaidPlanId } from "@/lib/config/plans";
import type { CreditTransactionPage } from "@/lib/credits/types";
import type { BillingState } from "@/lib/db/billing";
import type { CreditSummary } from "@/lib/db/credits";
import type { Profile } from "@/lib/db/profiles";
import { GOLDEN_NOW, englishLeaks, golden, json, renderHtml, visibleText } from "@/tests/support/i18n-golden";

/*
 * Golden English renders of the credits & billing area (review item R-14,
 * phase 2): the checkout return pages, the Billing and Credits pages, the
 * billing and credit components, and the copy their helpers return. Captured
 * from the code BEFORE the phase 2 migration (fingerprints "en-app/credits/…" in
 * tests/golden/fingerprints.json; scripts/golden-renders.sh regenerates the
 * renders for a diff)
 * and never regenerated during it: English must stay byte-identical.
 *
 * Every mock below is part of the comparison — keep them as they are:
 * - closed overlays (alert dialog, sheet, dropdown menu) render their content
 *   inline, so dialog titles, descriptions and buttons are captured;
 * - `mocks.pending` makes useActionState / useTransition report a pending
 *   action, so the pending labels ("Redirecting…", "Canceling…") are captured;
 * - `mocks.pollerExhausted` makes the success page's SyncPoller show its
 *   `exhausted` content (the real one switches after ten refreshes);
 * - Button records its onClick and useTransition records its callbacks, so a
 *   click can be replayed to capture the toasts a component writes itself.
 */

const mocks = vi.hoisted(() => ({
  locale: "en" as "en" | "zh-CN",
  pathname: "/dashboard/billing",
  pending: false,
  pollerExhausted: false,
  clicks: [] as Array<() => unknown>,
  transitions: [] as Array<() => unknown>,
  router: { push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), message: vi.fn() },
  getBillingState: vi.fn(),
  getCreditSummary: vi.fn(),
  listCreditTransactions: vi.fn(),
  getCurrentProfile: vi.fn(),
  isBillingConfigured: vi.fn(),
  purchasablePlanKeys: vi.fn(),
  syncCheckoutSession: vi.fn(),
  refreshBillingStatus: vi.fn(),
  loadMoreCreditTransactions: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/i18n/request", () => ({ getRequestLocale: async () => mocks.locale, getCookieLocale: async () => null }));

// Pending actions and replayable transitions (see the header comment).
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const useActionState = (...args: unknown[]) => {
    const [state, dispatch, pending] = (actual.useActionState as (...a: unknown[]) => [unknown, unknown, boolean])(...args);
    return [state, dispatch, pending || mocks.pending];
  };
  const useTransition = () => {
    const [pending] = actual.useTransition();
    return [pending || mocks.pending, (callback: () => unknown) => void mocks.transitions.push(callback)];
  };
  return { ...actual, useActionState, useTransition };
});

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => mocks.pathname,
  useRouter: () => mocks.router,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("sonner")>()),
  toast: mocks.toast,
}));

vi.mock("@/lib/auth/session", () => ({
  requireUser: vi.fn(async () => ({ user: { id: "user-1", email: "writer@example.com" } })),
}));
vi.mock("@/lib/auth/actions", () => ({ logout: vi.fn() }));
vi.mock("@/lib/i18n/actions", () => ({ setLocaleAction: vi.fn() }));
vi.mock("@/lib/db/profiles", () => ({ getCurrentProfile: mocks.getCurrentProfile }));
vi.mock("@/lib/db/billing", () => ({ getBillingState: mocks.getBillingState }));
vi.mock("@/lib/db/credits", () => ({
  getCreditSummary: mocks.getCreditSummary,
  listCreditTransactions: mocks.listCreditTransactions,
}));
vi.mock("@/lib/billing/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/billing/config")>()),
  isBillingConfigured: mocks.isBillingConfigured,
}));
vi.mock("@/lib/billing/plans", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/billing/plans")>()),
  purchasablePlanKeys: mocks.purchasablePlanKeys,
}));
vi.mock("@/lib/billing/service", () => ({
  getBillingService: () => ({ syncCheckoutSession: mocks.syncCheckoutSession }),
}));
vi.mock("@/lib/billing/actions", () => ({
  startCheckout: vi.fn(),
  openBillingPortal: vi.fn(),
  changePlan: vi.fn(),
  cancelScheduledChange: vi.fn(),
  refreshBillingStatus: mocks.refreshBillingStatus,
  cancelSubscription: vi.fn(),
  resumeSubscription: vi.fn(),
}));
vi.mock("@/lib/credits/actions", () => ({ loadMoreCreditTransactions: mocks.loadMoreCreditTransactions }));
vi.mock("@/lib/logger", () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

// Records onClick handlers; renders the real Button, so the markup is unchanged.
vi.mock("@/components/ui/button", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/button")>();
  const { createElement: h } = await import("react");
  function Button(props: Parameters<typeof actual.Button>[0]) {
    if (props.onClick) mocks.clicks.push(props.onClick as () => unknown);
    return h(actual.Button, props);
  }
  return { ...actual, Button };
});

// The success page's poller, switched to its `exhausted` content on demand.
vi.mock("@/components/billing/sync-poller", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/billing/sync-poller")>();
  const { createElement: h, Fragment: F } = await import("react");
  function SyncPoller(props: Parameters<typeof actual.SyncPoller>[0]) {
    return mocks.pollerExhausted ? h(F, null, props.exhausted) : h(actual.SyncPoller, props);
  }
  return { ...actual, SyncPoller };
});

// Overlays render their content inline (Radix mounts it only once opened).
type SlotProps = { children?: ReactNode; asChild?: boolean; disabled?: boolean };
function slot(name: string, tag = "div") {
  return function Slot({ children, asChild, disabled }: SlotProps) {
    return createElement(asChild ? "span" : tag, { "data-slot": name, disabled }, children);
  };
}
vi.mock("@/components/ui/alert-dialog", () => ({
  AlertDialog: slot("alert-dialog"),
  AlertDialogTrigger: slot("alert-dialog-trigger"),
  AlertDialogContent: slot("alert-dialog-content"),
  AlertDialogHeader: slot("alert-dialog-header"),
  AlertDialogFooter: slot("alert-dialog-footer"),
  AlertDialogTitle: slot("alert-dialog-title", "h2"),
  AlertDialogDescription: slot("alert-dialog-description", "p"),
  AlertDialogCancel: slot("alert-dialog-cancel", "button"),
  AlertDialogAction: slot("alert-dialog-action", "button"),
}));
vi.mock("@/components/ui/sheet", () => ({
  Sheet: slot("sheet"),
  SheetTrigger: slot("sheet-trigger"),
  SheetClose: slot("sheet-close"),
  SheetContent: slot("sheet-content"),
  SheetHeader: slot("sheet-header"),
  SheetFooter: slot("sheet-footer"),
  SheetTitle: slot("sheet-title", "h2"),
  SheetDescription: slot("sheet-description", "p"),
}));
vi.mock("@/components/ui/dropdown-menu", () => {
  const passThrough = ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children);
  const item = ({ children }: { children?: ReactNode }) => createElement("div", { role: "menuitem" }, children);
  return {
    DropdownMenu: passThrough,
    DropdownMenuTrigger: passThrough,
    DropdownMenuContent: passThrough,
    DropdownMenuGroup: passThrough,
    DropdownMenuLabel: passThrough,
    DropdownMenuSeparator: () => null,
    DropdownMenuItem: item,
  };
});

import * as billingLayoutModule from "@/app/(app)/billing/layout";
import * as cancelPageModule from "@/app/(app)/billing/cancel/page";
import BillingReturnError from "@/app/(app)/billing/error";
import BillingReturnLoading from "@/app/(app)/billing/loading";
import * as successPageModule from "@/app/(app)/billing/success/page";
import BillingLoading from "@/app/(app)/dashboard/billing/loading";
import * as billingPageModule from "@/app/(app)/dashboard/billing/page";
import CreditsLoading from "@/app/(app)/dashboard/credits/loading";
import * as creditsPageModule from "@/app/(app)/dashboard/credits/page";
import { BillingActionButton } from "@/components/billing/billing-action-button";
import { ConfirmBillingAction } from "@/components/billing/confirm-billing-action";
import { PlanCard } from "@/components/billing/plan-card";
import { PlanChangeDialog } from "@/components/billing/plan-change-dialog";
import { RefreshBillingButton } from "@/components/billing/refresh-billing-button";
import { SubscriptionStatusBadge } from "@/components/billing/subscription-status-badge";
import { CreditAmount } from "@/components/credits/credit-amount";
import { CreditHistory } from "@/components/credits/credit-history";
import { CreditTopUpHint } from "@/components/credits/credit-top-up-hint";
import { creditEntryDetail } from "@/components/credits/entry-labels";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { BILLING_POLICY_COPY, describeSubscription, planAllowance, planPrice, planPricePerMonth } from "@/lib/billing/display";
import { BLOCKING_STATUSES, ENTITLED_STATUSES, SUBSCRIPTION_STATUSES, SUBSCRIPTION_STATUS_LABELS } from "@/lib/billing/types";
import { formatCreditDelta, formatPlanAllowance } from "@/lib/config/credits";
import { PAID_PLAN_IDS, PLANS, formatPlanPrice, getPlan } from "@/lib/config/plans";
import { CREDIT_ERROR_MESSAGES } from "@/lib/credits/errors";
import { toCreditTransaction } from "@/lib/credits/queries";
import { CREDIT_TRANSACTION_LABELS, CREDIT_TRANSACTION_TYPES } from "@/lib/credits/types";
import { getAppI18n } from "@/lib/i18n/messages";

const AREA = "credits";

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(GOLDEN_NOW);
});
afterAll(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const ALL_PAID: PaidPlanId[] = [...PAID_PLAN_IDS];
const PERIOD_START = "2026-10-01T00:00:00Z";
const PERIOD_END = "2026-10-31T12:00:00Z";
const CANCEL_AT = "2026-10-20T00:00:00Z";
const SCHEDULED_AT = PERIOD_END;
const ENDED_AT = "2026-09-30T08:00:00Z";
const CANCELED_AT = "2026-09-15T08:00:00Z";

function subscription(overrides: Partial<SubscriptionSummary> = {}): SubscriptionSummary {
  return {
    id: "sub-row-1",
    planKey: "pro",
    status: "active",
    currentPeriodStart: PERIOD_START,
    currentPeriodEnd: PERIOD_END,
    cancelAtPeriodEnd: false,
    cancelAt: null,
    canceledAt: null,
    endedAt: null,
    scheduledPlanKey: null,
    scheduledChangeAt: null,
    ...overrides,
  };
}

/** What lib/db/billing.ts getBillingState returns for this subscription row. */
function billingState(sub: SubscriptionSummary | null, available = true): BillingState {
  if (!available) return { subscription: null, effectivePlanId: "free", subscribedPlanId: null, unknownPlan: false, available: false };
  if (!sub) return { subscription: null, effectivePlanId: "free", subscribedPlanId: null, unknownPlan: false, available: true };
  const entitled = ENTITLED_STATUSES.includes(sub.status) && sub.planKey !== null;
  const running = BLOCKING_STATUSES.includes(sub.status);
  return {
    subscription: sub,
    effectivePlanId: entitled && sub.planKey ? sub.planKey : "free",
    subscribedPlanId: running ? sub.planKey : null,
    unknownPlan: running && sub.planKey === null,
    available: true,
  };
}

const READY_CREDITS: CreditSummary = { status: "ready", balance: 1_240, lifetimeCredits: 6_815 };
const LOW_CREDITS: CreditSummary = { status: "ready", balance: 4, lifetimeCredits: 100 };
const NO_CREDITS: CreditSummary = { status: "ready", balance: 0, lifetimeCredits: 100 };
const UNAVAILABLE_CREDITS: CreditSummary = { status: "unavailable" };

type TransactionRow = Parameters<typeof toCreditTransaction>[0];

/** Every ledger entry the app writes (descriptions as the services store them), oldest first. */
const LEDGER: { type: string; amount: number; description: string | null }[] = [
  { type: "initial_grant", amount: 100, description: "Welcome credits" },
  { type: "generation", amount: -10, description: "Drama analysis" },
  { type: "refund", amount: 10, description: "Refund: drama analysis did not complete" },
  { type: "subscription_grant", amount: 1_000, description: "Creator plan — monthly credits" },
  { type: "generation", amount: -15, description: "Story generation" },
  { type: "refund", amount: 15, description: "Refund: story generation did not complete" },
  { type: "generation", amount: -20, description: "Episode outline" },
  { type: "generation", amount: -5, description: "Character regeneration" },
  { type: "generation", amount: -5, description: "Outline entry regeneration" },
  { type: "generation", amount: -10, description: "Episode script" },
  { type: "refund", amount: 10, description: "Refund: episode script did not complete" },
  { type: "generation", amount: -3, description: "Scene regeneration" },
  { type: "generation", amount: -3, description: "Dialogue regeneration" },
  { type: "subscription_grant", amount: 2_000, description: "Upgrade to Pro — extra credits for this period" },
  { type: "generation", amount: -10, description: "Character reference image" },
  { type: "generation", amount: -10, description: "Shot keyframe image" },
  { type: "generation", amount: -100, description: "Video clip" },
  { type: "refund", amount: 100, description: "Refund: media generation failed" },
  { type: "purchase", amount: 500, description: null },
  { type: "admin_grant", amount: 50, description: "Goodwill credit from support" },
  { type: "adjustment", amount: -1, description: "Correction" },
  { type: "adjustment", amount: 25, description: null },
  { type: "promo_bonus", amount: 5, description: "Promotional credits" },
  { type: "subscription_grant", amount: 3_000, description: "Pro plan — monthly credits" },
];

/** Ledger rows as the database returns them, newest first, with running balances. */
const LEDGER_ROWS: TransactionRow[] = (() => {
  let balance = 0;
  const rows = LEDGER.map((entry, index) => {
    balance += entry.amount;
    const day = String(1 + Math.floor(index / 2)).padStart(2, "0");
    const hour = index % 2 === 0 ? "09:05" : "17:40";
    return {
      id: `tx-${String(index + 1).padStart(2, "0")}`,
      seq: index + 1,
      amount: entry.amount,
      balance_after: balance,
      type: entry.type,
      description: entry.description,
      created_at: `2026-09-${day}T${hour}:00Z`,
    };
  });
  return rows.reverse();
})();

const HISTORY_MORE: CreditTransactionPage = { transactions: LEDGER_ROWS.map(toCreditTransaction), nextCursor: "1" };
const HISTORY_END: CreditTransactionPage = { transactions: LEDGER_ROWS.map(toCreditTransaction), nextCursor: null };
const HISTORY_EMPTY: CreditTransactionPage = { transactions: [], nextCursor: null };
const HISTORY_WELCOME: CreditTransactionPage = {
  transactions: [LEDGER_ROWS[LEDGER_ROWS.length - 1]].map(toCreditTransaction),
  nextCursor: null,
};

const PROFILE: Profile = {
  id: "user-1",
  email: "writer@example.com",
  displayName: "Mara Quinn",
  avatarUrl: null,
  locale: null,
  createdAt: "2026-01-02T00:00:00Z",
};

type Scenario = {
  subscription?: SubscriptionSummary | null;
  available?: boolean;
  credits?: CreditSummary;
  configured?: boolean;
  purchasable?: PaidPlanId[];
  history?: CreditTransactionPage | Error;
  profile?: Profile | null;
  sync?: string | null | Error;
  pathname?: string;
};

function setup(scenario: Scenario = {}) {
  const state = billingState(scenario.subscription ?? null, scenario.available ?? true);
  mocks.getBillingState.mockResolvedValue(state);
  mocks.getCreditSummary.mockResolvedValue(scenario.credits ?? READY_CREDITS);
  const history = scenario.history ?? HISTORY_MORE;
  if (history instanceof Error) mocks.listCreditTransactions.mockRejectedValue(history);
  else mocks.listCreditTransactions.mockResolvedValue(history);
  mocks.isBillingConfigured.mockReturnValue(scenario.configured ?? true);
  mocks.purchasablePlanKeys.mockReturnValue(scenario.purchasable ?? ALL_PAID);
  mocks.getCurrentProfile.mockResolvedValue(scenario.profile === undefined ? PROFILE : scenario.profile);
  const sync = scenario.sync === undefined ? "complete" : scenario.sync;
  if (sync instanceof Error) mocks.syncCheckoutSession.mockRejectedValue(sync);
  else mocks.syncCheckoutSession.mockResolvedValue(sync);
  if (scenario.pathname) mocks.pathname = scenario.pathname;
}

beforeEach(() => {
  mocks.locale = "en";
  mocks.pathname = "/dashboard/billing";
  mocks.pending = false;
  mocks.pollerExhausted = false;
  mocks.clicks.length = 0;
  mocks.transitions.length = 0;
  for (const fn of Object.values(mocks.toast)) fn.mockClear();
  setup();
});

/**
 * A server component's element: called directly and awaited when async (the
 * migration may make sync ones async to load the locale).
 */
async function serverElement<P>(component: (props: P) => ReactNode | Promise<ReactNode>, props: P): Promise<ReactElement> {
  return (await component(props)) as ReactElement;
}

const noProps = {} as never;
const successProps = (sessionId?: string | string[]) =>
  ({
    params: Promise.resolve({}),
    searchParams: Promise.resolve(sessionId === undefined ? {} : { session_id: sessionId }),
  }) as never;

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

const billingPage = (scenario: Scenario) => async () => {
  setup(scenario);
  return serverElement(billingPageModule.default, noProps);
};

const creditsPage = (scenario: Scenario) => async () => {
  setup({ pathname: "/dashboard/credits", ...scenario });
  return serverElement(creditsPageModule.default, noProps);
};

const successPage = (scenario: Scenario, sessionId?: string | string[], exhausted = false) => async () => {
  setup({ pathname: "/billing/success", ...scenario });
  mocks.pollerExhausted = exhausted;
  return serverElement(successPageModule.default, successProps(sessionId));
};

const PAGE_CASES: [string, () => Promise<ReactElement>][] = [
  // Billing page: no subscription.
  ["billing-page-free.html", billingPage({})],
  ["billing-page-free-low-balance.html", billingPage({ credits: LOW_CREDITS })],
  ["billing-page-free-zero-balance.html", billingPage({ credits: NO_CREDITS })],
  ["billing-page-free-some-prices.html", billingPage({ purchasable: ["creator"] })],
  ["billing-page-free-no-prices.html", billingPage({ purchasable: [] })],
  ["billing-page-not-configured.html", billingPage({ configured: false, purchasable: [] })],
  ["billing-page-unavailable.html", billingPage({ available: false })],
  ["billing-page-unavailable-not-configured.html", billingPage({ available: false, configured: false })],
  ["billing-page-credits-unavailable.html", billingPage({ credits: UNAVAILABLE_CREDITS })],
  // Billing page: each paid plan as the current one.
  ["billing-page-active-creator.html", billingPage({ subscription: subscription({ planKey: "creator" }) })],
  ["billing-page-active-pro.html", billingPage({ subscription: subscription({ planKey: "pro" }) })],
  ["billing-page-active-studio.html", billingPage({ subscription: subscription({ planKey: "studio" }) })],
  ["billing-page-active-no-period-end.html", billingPage({ subscription: subscription({ currentPeriodEnd: null }) })],
  ["billing-page-active-studio-unpurchasable.html", billingPage({ subscription: subscription({ planKey: "pro" }), purchasable: ["creator", "pro"] })],
  ["billing-page-active-not-configured.html", billingPage({ subscription: subscription({ planKey: "creator" }), configured: false })],
  ["billing-page-active-credits-unavailable.html", billingPage({ subscription: subscription(), credits: UNAVAILABLE_CREDITS })],
  ["billing-page-trialing.html", billingPage({ subscription: subscription({ status: "trialing", planKey: "creator" }) })],
  // Payment problems and paused.
  ["billing-page-past-due.html", billingPage({ subscription: subscription({ status: "past_due" }) })],
  ["billing-page-past-due-not-configured.html", billingPage({ subscription: subscription({ status: "past_due" }), configured: false })],
  ["billing-page-unpaid.html", billingPage({ subscription: subscription({ status: "unpaid", planKey: "studio" }) })],
  ["billing-page-incomplete.html", billingPage({ subscription: subscription({ status: "incomplete", planKey: "creator" }) })],
  ["billing-page-paused.html", billingPage({ subscription: subscription({ status: "paused" }) })],
  // Canceling at period end / on a date.
  ["billing-page-canceling-period-end.html", billingPage({ subscription: subscription({ cancelAtPeriodEnd: true }) })],
  ["billing-page-canceling-cancel-at.html", billingPage({ subscription: subscription({ planKey: "creator", cancelAt: CANCEL_AT }) })],
  ["billing-page-canceling-trialing.html", billingPage({ subscription: subscription({ status: "trialing", cancelAtPeriodEnd: true }) })],
  [
    "billing-page-canceling-with-scheduled-change.html",
    billingPage({ subscription: subscription({ planKey: "studio", cancelAtPeriodEnd: true, scheduledPlanKey: "pro", scheduledChangeAt: SCHEDULED_AT }) }),
  ],
  // Scheduled downgrades.
  [
    "billing-page-scheduled-downgrade.html",
    billingPage({ subscription: subscription({ planKey: "pro", scheduledPlanKey: "creator", scheduledChangeAt: SCHEDULED_AT }) }),
  ],
  [
    "billing-page-scheduled-downgrade-from-studio.html",
    billingPage({ subscription: subscription({ planKey: "studio", scheduledPlanKey: "pro", scheduledChangeAt: SCHEDULED_AT }) }),
  ],
  [
    "billing-page-scheduled-downgrade-no-dates.html",
    billingPage({ subscription: subscription({ planKey: "studio", currentPeriodEnd: null, scheduledPlanKey: "creator", scheduledChangeAt: null }) }),
  ],
  [
    "billing-page-scheduled-downgrade-past-due.html",
    billingPage({ subscription: subscription({ status: "past_due", planKey: "pro", scheduledPlanKey: "creator", scheduledChangeAt: SCHEDULED_AT }) }),
  ],
  // Unknown plan.
  ["billing-page-unknown-plan.html", billingPage({ subscription: subscription({ planKey: null }) })],
  ["billing-page-unknown-plan-past-due.html", billingPage({ subscription: subscription({ planKey: null, status: "past_due" }) })],
  ["billing-page-unknown-plan-canceling.html", billingPage({ subscription: subscription({ planKey: null, cancelAtPeriodEnd: true }) })],
  // Subscriptions that ended.
  ["billing-page-canceled.html", billingPage({ subscription: subscription({ status: "canceled", canceledAt: CANCELED_AT, endedAt: ENDED_AT }) })],
  ["billing-page-canceled-canceled-at-only.html", billingPage({ subscription: subscription({ status: "canceled", canceledAt: CANCELED_AT }) })],
  ["billing-page-canceled-no-dates.html", billingPage({ subscription: subscription({ status: "canceled", planKey: "studio" }) })],
  ["billing-page-canceled-unknown-plan.html", billingPage({ subscription: subscription({ status: "canceled", planKey: null, endedAt: ENDED_AT }) })],
  ["billing-page-incomplete-expired.html", billingPage({ subscription: subscription({ status: "incomplete_expired", planKey: "creator", endedAt: ENDED_AT }) })],

  // Checkout success: synchronized plan.
  ["success-page-ready-creator.html", successPage({ subscription: subscription({ planKey: "creator" }) }, "cs_test_golden")],
  ["success-page-ready-pro.html", successPage({ subscription: subscription({ planKey: "pro" }) }, "cs_test_golden")],
  ["success-page-ready-studio.html", successPage({ subscription: subscription({ planKey: "studio" }) }, "cs_test_golden")],
  ["success-page-ready-trialing.html", successPage({ subscription: subscription({ status: "trialing", planKey: "creator" }) }, "cs_test_golden")],
  ["success-page-ready-past-due.html", successPage({ subscription: subscription({ status: "past_due" }) }, "cs_test_golden")],
  ["success-page-ready-without-session.html", successPage({ subscription: subscription() })],
  // Checkout success: the checkout session isn't paid.
  ["success-page-open.html", successPage({ sync: "open" }, "cs_test_golden")],
  ["success-page-expired.html", successPage({ sync: "expired" }, "cs_test_golden")],
  // Checkout success: waiting for the webhook.
  ["success-page-pending.html", successPage({ sync: "complete" }, "cs_test_golden")],
  ["success-page-exhausted.html", successPage({ sync: "complete" }, "cs_test_golden", true)],
  ["success-page-no-session.html", successPage({})],
  ["success-page-no-session-exhausted.html", successPage({}, undefined, true)],
  ["success-page-session-list.html", successPage({}, ["cs_test_a", "cs_test_b"])],
  ["success-page-sync-unknown.html", successPage({ sync: null }, "cs_test_golden")],
  ["success-page-sync-failed.html", successPage({ sync: new Error("stripe down") }, "cs_test_golden")],
  ["success-page-not-entitled.html", successPage({ subscription: subscription({ status: "unpaid" }) }, "cs_test_golden")],
  ["success-page-incomplete.html", successPage({ subscription: subscription({ status: "incomplete" }), sync: "complete" }, "cs_test_golden")],
  ["success-page-unknown-plan.html", successPage({ subscription: subscription({ planKey: null }) }, "cs_test_golden")],
  ["success-page-unknown-plan-exhausted.html", successPage({ subscription: subscription({ planKey: null }) }, "cs_test_golden", true)],

  // Checkout canceled.
  [
    "cancel-page.html",
    async () => {
      setup({ pathname: "/billing/cancel" });
      return serverElement(cancelPageModule.default, noProps);
    },
  ],

  // Checkout return layout (app shell).
  [
    "billing-layout-success.html",
    async () => {
      setup({ pathname: "/billing/success" });
      return serverElement(billingLayoutModule.default, { children: createElement("div", { id: "page" }, "[page]"), params: Promise.resolve({}) } as never);
    },
  ],
  [
    "billing-layout-cancel.html",
    async () => {
      setup({ pathname: "/billing/cancel" });
      return serverElement(billingLayoutModule.default, { children: createElement("div", { id: "page" }, "[page]"), params: Promise.resolve({}) } as never);
    },
  ],
  [
    "billing-layout-no-profile.html",
    async () => {
      setup({ pathname: "/billing/success", profile: null });
      return serverElement(billingLayoutModule.default, { children: createElement("div", { id: "page" }, "[page]"), params: Promise.resolve({}) } as never);
    },
  ],

  // Loading states.
  ["billing-return-loading.html", async () => serverElement(BillingReturnLoading, noProps)],
  ["dashboard-billing-loading.html", async () => serverElement(BillingLoading, noProps)],
  ["dashboard-credits-loading.html", async () => serverElement(CreditsLoading, noProps)],

  // Checkout return error boundary (a client component).
  [
    "billing-error.html",
    async () => createElement(BillingReturnError, { error: Object.assign(new Error("boom"), { digest: "digest-credits-1" }), retry: () => undefined }),
  ],
  ["billing-error-no-digest.html", async () => createElement(BillingReturnError, { error: new Error("boom"), retry: () => undefined })],

  // Credits page.
  ["credits-page-history-more.html", creditsPage({})],
  ["credits-page-history-end.html", creditsPage({ history: HISTORY_END, subscription: subscription({ planKey: "creator" }) })],
  ["credits-page-welcome-only.html", creditsPage({ history: HISTORY_WELCOME, credits: { status: "ready", balance: 100, lifetimeCredits: 100 } })],
  ["credits-page-empty.html", creditsPage({ history: HISTORY_EMPTY, credits: NO_CREDITS })],
  ["credits-page-low-balance.html", creditsPage({ history: HISTORY_END, credits: LOW_CREDITS })],
  ["credits-page-history-failed.html", creditsPage({ history: new Error("db down") })],
  ["credits-page-summary-unavailable.html", creditsPage({ credits: UNAVAILABLE_CREDITS, history: HISTORY_END })],
  ["credits-page-summary-and-history-unavailable.html", creditsPage({ credits: UNAVAILABLE_CREDITS, history: new Error("db down") })],
  ["credits-page-billing-unavailable.html", creditsPage({ available: false, history: HISTORY_EMPTY })],
  ["credits-page-unknown-plan.html", creditsPage({ subscription: subscription({ planKey: null }), history: HISTORY_EMPTY })],
  ["credits-page-plan-pro.html", creditsPage({ subscription: subscription({ planKey: "pro" }), history: HISTORY_EMPTY })],
  ["credits-page-plan-studio.html", creditsPage({ subscription: subscription({ planKey: "studio" }), history: HISTORY_EMPTY })],
  ["credits-page-plan-on-hold.html", creditsPage({ subscription: subscription({ status: "unpaid", planKey: "studio" }), history: HISTORY_EMPTY })],
];

// ---------------------------------------------------------------------------
// Components
// ---------------------------------------------------------------------------

const noAction = vi.fn(async () => ({ status: "idle" as const }));
type ActionButtonProps = Parameters<typeof BillingActionButton>[0];
const actionButton = (props: Omit<ActionButtonProps, "children">, label: string) =>
  createElement(BillingActionButton, props as ActionButtonProps, label);
const footer = createElement("button", { type: "button" }, "[footer]");
const pending = (build: () => ReactElement) => () => {
  mocks.pending = true;
  return build();
};

const changeDialog = (overrides: Partial<Parameters<typeof PlanChangeDialog>[0]> = {}) =>
  createElement(PlanChangeDialog, {
    planId: "studio",
    planName: "Studio",
    priceLabel: "$99/month",
    creditsLabel: "7,500 credits each month",
    currentPlanName: "Pro",
    periodEnd: "Oct 31, 2026",
    direction: "upgrade",
    replacesScheduledPlanName: null,
    ...overrides,
  });

const confirmAction = (overrides: Partial<Parameters<typeof ConfirmBillingAction>[0]> = {}) =>
  createElement(ConfirmBillingAction, {
    action: noAction,
    triggerLabel: "Cancel subscription",
    title: "Cancel your subscription?",
    description: "You keep Pro and all your credits until Oct 31, 2026, then move to the Free plan.",
    confirmLabel: "Cancel subscription",
    pendingLabel: "Canceling…",
    ...overrides,
  });

const TOP_UP_PATHS: [string, CreditTopUpPath][] = [
  ["upgrade", { kind: "upgrade" }],
  ["manage", { kind: "manage" }],
  ...ALL_PAID.flatMap((planId): [string, CreditTopUpPath][] => [
    [`renewal-${planId}`, { kind: "renewal", planId, on: "2026-11-01T12:00:00Z" }],
    [`renewal-${planId}-no-date`, { kind: "renewal", planId, on: null }],
  ]),
  ["unavailable", { kind: "unavailable" }],
];

const CREDIT_AMOUNTS = [0, 1, -1, 3, -3, 100, -100, 1_000, -1_000, 7_500, 1_234_567, -1_234_567];

const { SyncPoller: RealSyncPoller } = await vi.importActual<typeof import("@/components/billing/sync-poller")>(
  "@/components/billing/sync-poller",
);

const COMPONENT_CASES: [string, () => ReactElement][] = [
  // BillingActionButton.
  ["billing-action-button.html", () => actionButton({ action: noAction, fields: {} }, "Manage billing")],
  [
    "billing-action-button-fields.html",
    () => actionButton({ action: noAction, fields: { plan: "pro" }, variant: "outline", className: "mt-3 w-fit" }, "Upgrade to Pro"),
  ],
  ["billing-action-button-pending.html", pending(() => actionButton({ action: noAction, fields: { plan: "pro" } }, "Upgrade to Pro"))],
  [
    "billing-action-button-pending-label.html",
    pending(() => actionButton({ action: noAction, fields: {}, pendingLabel: "Saving…", variant: "outline" }, "Keep subscription")),
  ],
  // ConfirmBillingAction.
  ["confirm-billing-action.html", () => confirmAction()],
  [
    "confirm-billing-action-destructive.html",
    () => confirmAction({ fields: { plan: "creator" }, triggerVariant: "ghost", dismissLabel: "Go back", destructive: true }),
  ],
  ["confirm-billing-action-pending.html", pending(() => confirmAction({ dismissLabel: "Go back", destructive: true }))],
  // PlanCard: every plan, bare and with badge + footer.
  ...PLANS.flatMap((plan): [string, () => ReactElement][] => [
    [`plan-card-${plan.id}.html`, () => createElement(PlanCard, { plan })],
    [`plan-card-${plan.id}-current.html`, () => createElement(PlanCard, { plan, badge: "Current plan", footer })],
  ]),
  // PlanChangeDialog.
  ["plan-change-dialog-upgrade.html", () => changeDialog()],
  ["plan-change-dialog-upgrade-replaces.html", () => changeDialog({ periodEnd: null, replacesScheduledPlanName: "Creator" })],
  [
    "plan-change-dialog-downgrade.html",
    () => changeDialog({ planId: "creator", planName: "Creator", priceLabel: "$19/month", creditsLabel: "1,000 credits each month", direction: "downgrade" }),
  ],
  [
    "plan-change-dialog-downgrade-no-period-end.html",
    () =>
      changeDialog({
        planId: "creator",
        planName: "Creator",
        priceLabel: "$19/month",
        creditsLabel: "1,000 credits each month",
        currentPlanName: "Studio",
        direction: "downgrade",
        periodEnd: null,
        replacesScheduledPlanName: "Pro",
      }),
  ],
  ["plan-change-dialog-upgrade-pending.html", pending(() => changeDialog())],
  ["plan-change-dialog-downgrade-pending.html", pending(() => changeDialog({ planId: "creator", planName: "Creator", direction: "downgrade" }))],
  // RefreshBillingButton.
  ["refresh-billing-button.html", () => createElement(RefreshBillingButton)],
  ["refresh-billing-button-pending.html", pending(() => createElement(RefreshBillingButton))],
  // SyncPoller (the real one shows `pending` until it gives up).
  [
    "sync-poller.html",
    () => createElement(RealSyncPoller, { pending: createElement("p", null, "[pending]"), exhausted: createElement("p", null, "[exhausted]") }),
  ],
  // CreditHistory.
  ["credit-history-empty.html", () => createElement(CreditHistory, { initialPage: HISTORY_EMPTY })],
  ["credit-history-more.html", () => createElement(CreditHistory, { initialPage: HISTORY_MORE })],
  ["credit-history-end.html", () => createElement(CreditHistory, { initialPage: HISTORY_END })],
  ["credit-history-welcome.html", () => createElement(CreditHistory, { initialPage: HISTORY_WELCOME })],
  ["credit-history-pending.html", pending(() => createElement(CreditHistory, { initialPage: HISTORY_MORE }))],
];

// Components with many small variants: one JSON golden of { variant: html }.
const COMPONENT_SET_CASES: [string, () => Record<string, ReactElement>][] = [
  [
    "subscription-status-badges.json",
    () => Object.fromEntries(SUBSCRIPTION_STATUSES.map((status) => [status, createElement(SubscriptionStatusBadge, { status })])),
  ],
  ["credit-amounts.json", () => Object.fromEntries(CREDIT_AMOUNTS.map((amount) => [String(amount), createElement(CreditAmount, { amount })]))],
  [
    "credit-amounts-styled.json",
    () => ({ "-20": createElement(CreditAmount, { amount: -20, className: "text-xs" }), "20": createElement(CreditAmount, { amount: 20, className: "text-xs" }) }),
  ],
  ["credit-top-up-hints.json", () => Object.fromEntries(TOP_UP_PATHS.map(([name, path]) => [name, createElement(CreditTopUpHint, { path })]))],
];

// ---------------------------------------------------------------------------
// Copy returned by functions and exported constants
// ---------------------------------------------------------------------------

const DESCRIBE_CASES: [string, SubscriptionSummary][] = [
  ["active", subscription()],
  ["active-no-period-end", subscription({ currentPeriodEnd: null })],
  ["trialing", subscription({ status: "trialing" })],
  ["trialing-no-period-end", subscription({ status: "trialing", currentPeriodEnd: null })],
  ["cancel-at-period-end", subscription({ cancelAtPeriodEnd: true })],
  ["cancel-at-period-end-no-period-end", subscription({ cancelAtPeriodEnd: true, currentPeriodEnd: null })],
  ["cancel-at", subscription({ cancelAt: CANCEL_AT })],
  ["cancel-at-and-period-end", subscription({ cancelAt: CANCEL_AT, cancelAtPeriodEnd: true })],
  ["trialing-cancel-at-period-end", subscription({ status: "trialing", cancelAtPeriodEnd: true })],
  ...ALL_PAID.map((planKey): [string, SubscriptionSummary] => [
    `scheduled-${planKey}`,
    subscription({ planKey: "studio", scheduledPlanKey: planKey, scheduledChangeAt: SCHEDULED_AT }),
  ]),
  ["scheduled-without-date", subscription({ scheduledPlanKey: "creator", scheduledChangeAt: null })],
  ["scheduled-without-date-or-period-end", subscription({ scheduledPlanKey: "creator", scheduledChangeAt: null, currentPeriodEnd: null })],
  ["scheduled-while-canceling", subscription({ cancelAtPeriodEnd: true, scheduledPlanKey: "creator", scheduledChangeAt: SCHEDULED_AT })],
  ["past-due", subscription({ status: "past_due" })],
  ["unpaid", subscription({ status: "unpaid" })],
  ["incomplete", subscription({ status: "incomplete" })],
  ["paused", subscription({ status: "paused" })],
  ["paused-canceling", subscription({ status: "paused", cancelAtPeriodEnd: true })],
  ["canceled-ended", subscription({ status: "canceled", canceledAt: CANCELED_AT, endedAt: ENDED_AT })],
  ["canceled-canceled-at-only", subscription({ status: "canceled", canceledAt: CANCELED_AT })],
  ["canceled-no-dates", subscription({ status: "canceled" })],
  ["incomplete-expired-ended", subscription({ status: "incomplete_expired", endedAt: ENDED_AT })],
  ["incomplete-expired-no-dates", subscription({ status: "incomplete_expired" })],
  ["unknown-plan", subscription({ planKey: null })],
];

/** Toasts a component writes itself, captured by replaying a click (see the header comment). */
async function replayClick(element: ReactElement, respond: () => void) {
  mocks.clicks.length = 0;
  mocks.transitions.length = 0;
  for (const fn of Object.values(mocks.toast)) fn.mockClear();
  respond();
  renderHtml(element);
  const click = mocks.clicks.at(-1);
  if (!click) throw new Error("No clickable button rendered");
  click();
  for (const transition of mocks.transitions.splice(0)) await transition();
  return Object.fromEntries(
    Object.entries(mocks.toast)
      .filter(([, fn]) => fn.mock.calls.length > 0)
      .map(([kind, fn]) => [kind, fn.mock.calls.map((call) => call[0])]),
  );
}

type MetadataModule = { metadata?: unknown; generateMetadata?: (props: never, parent: never) => unknown };
const PARENT = Promise.resolve({ title: null, openGraph: { images: [] } }) as never;

/** Static metadata, or what generateMetadata resolves to (the migration turns one into the other). */
async function resolveMetadata(mod: MetadataModule, props: unknown = {}): Promise<unknown> {
  if (mod.generateMetadata) return await mod.generateMetadata(props as never, PARENT);
  return mod.metadata ?? null;
}

const JSON_CASES: [string, () => unknown][] = [
  [
    "metadata.json",
    async () => ({
      "billing/layout": await resolveMetadata(billingLayoutModule, { params: Promise.resolve({}) }),
      "billing/cancel": await resolveMetadata(cancelPageModule, { params: Promise.resolve({}), searchParams: Promise.resolve({}) }),
      "billing/success": await resolveMetadata(successPageModule, successProps("cs_test_golden")),
      "dashboard/billing": await resolveMetadata(billingPageModule, { params: Promise.resolve({}), searchParams: Promise.resolve({}) }),
      "dashboard/credits": await resolveMetadata(creditsPageModule, { params: Promise.resolve({}), searchParams: Promise.resolve({}) }),
    }),
  ],
  [
    "display.json",
    () => ({
      BILLING_POLICY_COPY,
      describeSubscription: Object.fromEntries(DESCRIBE_CASES.map(([name, sub]) => [name, describeSubscription(sub)])),
      describeSubscriptionByStatus: Object.fromEntries(
        SUBSCRIPTION_STATUSES.map((status: SubscriptionStatus) => [status, describeSubscription(subscription({ status }))]),
      ),
    }),
  ],
  [
    "transactions.json",
    () => ({
      byType: Object.fromEntries(
        [...CREDIT_TRANSACTION_TYPES, "unknown_type", ""].map((type) => [
          type,
          toCreditTransaction({ id: `tx-${type}`, seq: 1, amount: 10, balance_after: 110, type, description: null, created_at: "2026-10-02T21:30:00Z" }),
        ]),
      ),
      ledger: LEDGER_ROWS.map(toCreditTransaction),
    }),
  ],
  [
    "labels.json",
    () => ({
      CREDIT_TRANSACTION_LABELS,
      SUBSCRIPTION_STATUS_LABELS,
      plans: PLANS.map((plan) => ({
        id: plan.id,
        name: plan.name,
        description: plan.description,
        features: plan.features,
        price: formatPlanPrice(plan),
        allowance: formatPlanAllowance(plan.id),
      })),
      planNames: Object.fromEntries(PLANS.map((plan) => [plan.id, getPlan(plan.id).name])),
      creditDeltas: Object.fromEntries(CREDIT_AMOUNTS.map((amount) => [String(amount), formatCreditDelta(amount)])),
    }),
  ],
  [
    "interactions.json",
    async () => ({
      refreshBilling: {
        successWithoutMessage: await replayClick(createElement(RefreshBillingButton), () =>
          mocks.refreshBillingStatus.mockResolvedValue({ status: "success" }),
        ),
        successWithMessage: await replayClick(createElement(RefreshBillingButton), () =>
          mocks.refreshBillingStatus.mockResolvedValue({ status: "success", message: "[server success message]" }),
        ),
        error: await replayClick(createElement(RefreshBillingButton), () =>
          mocks.refreshBillingStatus.mockResolvedValue({ status: "error", message: "[server error message]" }),
        ),
        thrown: await replayClick(createElement(RefreshBillingButton), () => mocks.refreshBillingStatus.mockRejectedValue(new Error("network"))),
      },
      creditHistoryLoadMore: {
        error: await replayClick(createElement(CreditHistory, { initialPage: HISTORY_MORE }), () =>
          mocks.loadMoreCreditTransactions.mockResolvedValue({ status: "error", message: "[server error message]" }),
        ),
        thrown: await replayClick(createElement(CreditHistory, { initialPage: HISTORY_MORE }), () =>
          mocks.loadMoreCreditTransactions.mockRejectedValue(new Error("network")),
        ),
      },
    }),
  ],
];

// ---------------------------------------------------------------------------
// The comparison
// ---------------------------------------------------------------------------

describe("credits & billing English renders are unchanged by the phase 2 migration", () => {
  it.each(PAGE_CASES)("page %s", async (name, build) => {
    golden(AREA, name, renderHtml(await build()));
  });

  it.each(COMPONENT_CASES)("component %s", (name, build) => {
    golden(AREA, name, renderHtml(build()));
  });

  it.each(COMPONENT_SET_CASES)("component set %s", (name, build) => {
    const rendered = Object.fromEntries(Object.entries(build()).map(([variant, element]) => [variant, renderHtml(element)]));
    golden(AREA, name, json(rendered));
  });

  it.each(JSON_CASES)("copy %s", async (name, build) => {
    golden(AREA, name, json(await build()));
  });
});

// ---------------------------------------------------------------------------
// Chinese (zh-CN): the same cases, with no English app copy left
// ---------------------------------------------------------------------------

const CJK = /[㐀-鿿]/;
const ZH = getAppI18n("zh-CN");

/**
 * What stays English in a Chinese render: fixture data (names, operator
 * notes, placeholders) and the server's messages (lib/credits/errors.ts —
 * translated in phase 3).
 */
const PAGE_DATA: string[] = [
  PROFILE.displayName ?? "",
  PROFILE.email ?? "",
  "[page]",
  "Goodwill credit from support",
  "Correction",
  "Promotional credits",
  CREDIT_ERROR_MESSAGES.CREDITS_UNAVAILABLE,
];

/** Each component case's own English props (labels a page would pass in its language). */
function componentData(name: string): string[] {
  if (name.startsWith("billing-action-button")) return ["Manage billing", "Upgrade to Pro", "Saving…", "Keep subscription"];
  if (name.startsWith("confirm-billing-action")) {
    return [
      "You keep Pro and all your credits until Oct 31, 2026, then move to the Free plan.",
      "Cancel your subscription?",
      "Cancel subscription",
      "Canceling…",
      "Go back",
    ];
  }
  if (name.startsWith("plan-card")) return ["Current plan", "[footer]"];
  if (name.startsWith("plan-change-dialog")) {
    return ["7,500 credits each month", "1,000 credits each month", "$99/month", "$19/month", "Oct 31, 2026", "Studio", "Creator", "Pro"];
  }
  if (name === "sync-poller.html") return ["[pending]", "[exhausted]"];
  if (name.startsWith("credit-history")) return PAGE_DATA;
  return [];
}

/** The first <h1>'s text, if the render has one. */
function mainHeading(html: string): string | null {
  const match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(html);
  return match ? visibleText(match[1]) : null;
}

/** The toasts a component writes itself, replayed in Chinese (replayClick, in the page's language). */
async function replayClickZh(element: ReactElement, respond: () => void) {
  mocks.clicks.length = 0;
  mocks.transitions.length = 0;
  for (const fn of Object.values(mocks.toast)) fn.mockClear();
  respond();
  renderHtml(element, "zh-CN");
  const click = mocks.clicks.at(-1);
  if (!click) throw new Error("No clickable button rendered");
  click();
  for (const transition of mocks.transitions.splice(0)) await transition();
  return Object.values(mocks.toast).flatMap((fn) => fn.mock.calls.map((call) => String(call[0])));
}

describe("zh-CN", () => {
  beforeAll(() => {
    mocks.locale = "zh-CN";
  });
  // The file's beforeEach resets the request language to English before every test.
  beforeEach(() => {
    mocks.locale = "zh-CN";
  });
  afterAll(() => {
    mocks.locale = "en";
  });

  // The checkout return error boundary is phase 3 (with the server's error messages).
  const zhPageCases = PAGE_CASES.filter(([name]) => !name.startsWith("billing-error"));

  it.each(zhPageCases)("page %s has no English copy", async (name, build) => {
    const html = renderHtml(await build(), "zh-CN");
    expect(englishLeaks(visibleText(html), PAGE_DATA), name).toEqual([]);
    const heading = mainHeading(html);
    if (name.startsWith("billing-page") || name.startsWith("credits-page") || name.startsWith("success-page") || name === "cancel-page.html") {
      expect(heading, `${name} main heading`).toMatch(CJK);
    }
  });

  // Server components take the page's strings as a prop; client ones read them from the provider (and ignore it).
  it.each(COMPONENT_CASES)("component %s has no English copy", (name, build) => {
    const html = renderHtml(cloneElement(build(), { i18n: ZH } as never), "zh-CN");
    expect(englishLeaks(visibleText(html), componentData(name)), name).toEqual([]);
  });

  it("subscription status badges are Chinese", () => {
    for (const status of SUBSCRIPTION_STATUSES) {
      const text = visibleText(renderHtml(createElement(SubscriptionStatusBadge, { status, i18n: ZH }), "zh-CN"));
      expect(text, status).toMatch(CJK);
      expect(englishLeaks(text), status).toEqual([]);
    }
  });

  it("credit amounts are spoken in Chinese", () => {
    for (const amount of CREDIT_AMOUNTS) {
      const html = renderHtml(createElement(CreditAmount, { amount, i18n: ZH }), "zh-CN");
      expect(englishLeaks(visibleText(html)), String(amount)).toEqual([]);
      expect(html).toMatch(amount > 0 ? /增加 [\d,]+ 积分/ : /使用 [\d,]+ 积分/);
    }
  });

  it("top-up hints are Chinese and keep their links", () => {
    for (const [name, path] of TOP_UP_PATHS) {
      const html = renderHtml(createElement(CreditTopUpHint, { path, i18n: ZH }), "zh-CN");
      const text = visibleText(html);
      expect(text, name).toMatch(CJK);
      expect(englishLeaks(text), name).toEqual([]);
      expect(html.includes('href="/dashboard/billing"'), name).toBe(path.kind === "upgrade" || path.kind === "manage");
    }
    expect(visibleText(renderHtml(createElement(CreditTopUpHint, { path: TOP_UP_PATHS[2][1], i18n: ZH }), "zh-CN"))).toBe(
      "你已是最高套餐（创作者版），下一笔 1,000 积分将于 2026年11月1日 到账。",
    );
  });

  it("describes every subscription state in Chinese", () => {
    for (const [name, sub] of DESCRIBE_CASES) {
      const text = describeSubscription(sub, ZH);
      expect(text, name).toMatch(CJK);
      expect(englishLeaks(text), name).toEqual([]);
    }
  });

  it("formats plan prices and allowances in Chinese (US dollars)", () => {
    expect(PLANS.map((plan) => planPrice(plan, ZH))).toEqual(["US$0", "US$19", "US$49", "US$99"]);
    expect(planPricePerMonth(getPlan("pro"), ZH)).toBe("US$49 / 月");
    expect(PLANS.map((plan) => planAllowance(plan.id, ZH))).toEqual(["注册即得 100 积分", "每月 1,000 积分", "每月 3,000 积分", "每月 7,500 积分"]);
    // English equals the configuration's formatters.
    expect(PLANS.map((plan) => planPrice(plan))).toEqual(PLANS.map(formatPlanPrice));
    expect(PLANS.map((plan) => planAllowance(plan.id))).toEqual(PLANS.map((plan) => formatPlanAllowance(plan.id)));
  });

  it("labels the ledger entries the app writes in Chinese and shows anything else as stored", () => {
    const notes = new Set(["Goodwill credit from support", "Correction", "Promotional credits"]);
    for (const row of LEDGER_ROWS) {
      const transaction = toCreditTransaction(row);
      // English: the stored description, exactly.
      expect(creditEntryDetail(transaction)).toBe(row.description);
      const zh = creditEntryDetail(transaction, ZH);
      if (row.description === null) expect(zh).toBeNull();
      else if (notes.has(row.description)) expect(zh).toBe(row.description);
      else {
        expect(zh, row.description).toMatch(CJK);
        expect(englishLeaks(zh ?? ""), row.description).toEqual([]);
      }
    }
    // A description written with another type keeps its stored text.
    expect(creditEntryDetail({ type: "admin_grant", description: "Drama analysis" }, ZH)).toBe("Drama analysis");
    expect(creditEntryDetail({ type: "subscription_grant", description: "Creator plan — monthly credits" }, ZH)).toBe("创作者版套餐每月积分");
    expect(creditEntryDetail({ type: "subscription_grant", description: "Gold plan — monthly credits" }, ZH)).toBe("Gold plan — monthly credits");
  });

  it("gives every page a Chinese title", async () => {
    const titles = [
      await resolveMetadata(cancelPageModule, { params: Promise.resolve({}), searchParams: Promise.resolve({}) }),
      await resolveMetadata(successPageModule, successProps("cs_test_golden")),
      await resolveMetadata(billingPageModule, { params: Promise.resolve({}), searchParams: Promise.resolve({}) }),
      await resolveMetadata(creditsPageModule, { params: Promise.resolve({}), searchParams: Promise.resolve({}) }),
    ].map((metadata) => (metadata as { title?: string }).title ?? "");
    for (const title of titles) expect(title).toMatch(CJK);
  });

  it("writes its own toasts in Chinese", async () => {
    const toasts = [
      ...(await replayClickZh(createElement(RefreshBillingButton), () => mocks.refreshBillingStatus.mockResolvedValue({ status: "success" }))),
      ...(await replayClickZh(createElement(RefreshBillingButton), () => mocks.refreshBillingStatus.mockRejectedValue(new Error("network")))),
      ...(await replayClickZh(createElement(CreditHistory, { initialPage: HISTORY_MORE }), () =>
        mocks.loadMoreCreditTransactions.mockRejectedValue(new Error("network")),
      )),
    ];
    expect(toasts).toHaveLength(3);
    for (const text of toasts) {
      expect(text).toMatch(CJK);
      expect(englishLeaks(text)).toEqual([]);
    }
  });
});
