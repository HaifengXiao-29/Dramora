import { createElement, Fragment, type FunctionComponent, type ReactElement, type ReactNode } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { ShellUser } from "@/components/dashboard/user-menu";
import type { Profile } from "@/lib/db/profiles";
import type { FormState } from "@/lib/forms";

import { GOLDEN_NOW, englishLeaks, golden, json, renderHtml, visibleText } from "./support/i18n-golden";

/*
 * Golden English renders of the app shell (review item R-14, phase 2): the
 * auth pages and their forms, the dashboard layout (sidebar, header,
 * breadcrumb, mobile drawer, user menu), the settings page, the app's 404
 * and the dashboard navigation config. Captured from the code BEFORE the
 * phase 2 migration (fingerprints "en-app/shell/…" in
 * tests/golden/fingerprints.json; scripts/golden-renders.sh regenerates the
 * renders for a diff)
 * and never regenerated during it (tests/support/i18n-golden.ts).
 *
 * Overlays (the user menu, the mobile drawer) render their contents inline
 * through the pass-through mocks below, and form states that only appear
 * after a submission come from a stubbed useActionState — keep these mocks
 * as they are: the migration's comparison runs with the same ones.
 */

const mocks = vi.hoisted(() => ({
  locale: "en" as "en" | "zh-CN",
  pathname: "/dashboard",
  supabaseConfigured: true,
  authUser: null as { id: string; email: string | null } | null,
  profile: null as Profile | null,
  recovery: true,
  /** The state every form's useActionState returns (null: the form's own initial state). */
  actionState: null as FormState | null,
  pending: false,
  /** useTransition answers "pending" (the sign-out buttons). */
  transitionPending: false,
  /** The last action handed to useActionState (the profile form's toast wrapper). */
  lastAction: null as null | ((state: FormState, formData: FormData) => Promise<FormState>),
  updateProfileAction: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useActionState: ((action: (state: FormState, formData: FormData) => Promise<FormState>, initial: FormState) => {
      mocks.lastAction = action;
      return [mocks.actionState ?? initial, () => undefined, mocks.pending];
    }) as unknown as typeof actual.useActionState,
    useTransition: (() =>
      mocks.transitionPending ? [true, () => undefined] : actual.useTransition()) as typeof actual.useTransition,
  };
});
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => mocks.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  redirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { url });
  },
}));
vi.mock("sonner", () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError } }));
vi.mock("@/lib/i18n/request", () => ({ getRequestLocale: async () => mocks.locale, getCookieLocale: async () => null }));
vi.mock("@/lib/i18n/actions", () => ({ setLocaleAction: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({
  getAuthContext: async () => (mocks.authUser ? { user: mocks.authUser, supabase: {} } : null),
  getCurrentUser: async () => mocks.authUser,
  requireUser: async () => {
    if (!mocks.authUser) throw new Error("requireUser: no signed-in user in this case");
    return { user: mocks.authUser, supabase: {} };
  },
}));
vi.mock("@/lib/db/profiles", () => ({ getCurrentProfile: async () => mocks.profile }));
vi.mock("@/lib/auth/actions", () => ({ login: vi.fn(), signup: vi.fn(), logout: vi.fn() }));
vi.mock("@/lib/auth/password-actions", () => ({
  requestPasswordReset: vi.fn(),
  resetPassword: vi.fn(),
  cancelPasswordReset: vi.fn(),
}));
vi.mock("@/lib/auth/recovery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/recovery")>()),
  hasRecovery: async () => mocks.recovery,
}));
vi.mock("@/lib/profile/actions", () => ({ updateProfileAction: mocks.updateProfileAction }));
vi.mock("@/lib/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env")>()),
  isSupabaseConfigured: () => mocks.supabaseConfigured,
}));
// The user menu's items, rendered inline: the real content only mounts when opened.
vi.mock("@/components/ui/dropdown-menu", () => {
  const passThrough = ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children);
  return {
    DropdownMenu: passThrough,
    DropdownMenuPortal: passThrough,
    DropdownMenuGroup: passThrough,
    DropdownMenuSub: passThrough,
    DropdownMenuTrigger: ({ children, "aria-label": label }: { children?: ReactNode; "aria-label"?: string }) =>
      createElement("button", { type: "button", "aria-label": label }, children),
    DropdownMenuContent: ({ children }: { children?: ReactNode }) => createElement("div", { role: "menu" }, children),
    DropdownMenuLabel: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
    DropdownMenuSeparator: () => createElement("hr"),
    DropdownMenuItem: ({ children, disabled }: { children?: ReactNode; disabled?: boolean }) =>
      createElement("div", { role: "menuitem", "aria-disabled": disabled ? "true" : undefined }, children),
  };
});
// The mobile drawer's contents, rendered inline: the real sheet only mounts them when open.
vi.mock("@/components/ui/sheet", () => {
  const passThrough = ({ children }: { children?: ReactNode }) => createElement(Fragment, null, children);
  return {
    Sheet: passThrough,
    SheetTrigger: passThrough,
    SheetClose: passThrough,
    SheetHeader: passThrough,
    SheetFooter: passThrough,
    SheetContent: ({ children }: { children?: ReactNode }) => createElement("div", { "data-slot": "sheet-content" }, children),
    SheetTitle: ({ children }: { children?: ReactNode }) => createElement("h2", null, children),
    SheetDescription: ({ children }: { children?: ReactNode }) => createElement("p", null, children),
  };
});

import ForgotPasswordPage, * as forgotPasswordModule from "@/app/(app)/(auth)/forgot-password/page";
import { ForgotPasswordForm } from "@/app/(app)/(auth)/forgot-password/forgot-password-form";
import AuthLayout, * as authLayoutModule from "@/app/(app)/(auth)/layout";
import LoginPage, * as loginModule from "@/app/(app)/(auth)/login/page";
import ResetPasswordPage, * as resetPasswordModule from "@/app/(app)/(auth)/reset-password/page";
import { ResetPasswordForm } from "@/app/(app)/(auth)/reset-password/reset-password-form";
import SignupPage, * as signupModule from "@/app/(app)/(auth)/signup/page";
import DashboardLayout, * as dashboardLayoutModule from "@/app/(app)/dashboard/layout";
import DashboardLoading from "@/app/(app)/dashboard/loading";
import SettingsLoading from "@/app/(app)/dashboard/settings/loading";
import SettingsPage, * as settingsModule from "@/app/(app)/dashboard/settings/page";
import NotFound, * as notFoundModule from "@/app/(app)/not-found";
import { AuthCard } from "@/components/auth/auth-card";
import { LoginFooter, LoginForm } from "@/components/auth/login-form";
import { LogoutButton } from "@/components/auth/logout-button";
import { NotConfiguredNotice, Notice } from "@/components/auth/notice";
import { SignupFooter, SignupForm } from "@/components/auth/signup-form";
import { AppHeader } from "@/components/dashboard/app-header";
import { AppSidebar, SidebarContent } from "@/components/dashboard/app-sidebar";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { MobileNav } from "@/components/dashboard/mobile-nav";
import { SidebarNav } from "@/components/dashboard/sidebar-nav";
import { UserAvatar, UserMenu } from "@/components/dashboard/user-menu";
import { ProfileForm } from "@/components/settings/profile-form";
import { AUTH_MESSAGES } from "@/lib/auth/errors";
import { PASSWORD_RESET_MESSAGES, resetEmailSentMessage } from "@/lib/auth/password-errors";
import { DASHBOARD_NAV, getBreadcrumbs, isNavItemActive, navItemLabel } from "@/lib/config/navigation";
import { ERROR_MESSAGES } from "@/lib/errors";
import { getAppI18n } from "@/lib/i18n/messages";
import { NOTICES } from "@/lib/notices";

const AREA = "shell";

const USER_ID = "3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b";
const PROJECT_ID = "5a6b7c8d-1e2f-4a3b-9c4d-5e6f7a8b9c0d";
const STORY_ID = "9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f";
const ANALYSIS_ID = "7e8f9a0b-1c2d-4e3f-8a4b-5c6d7e8f9a0b";
const SESSION_USER = { id: USER_ID, email: "a@example.com" };
const PROFILE: Profile = {
  id: USER_ID,
  email: "a@example.com",
  displayName: "Ada",
  avatarUrl: null,
  locale: null,
  createdAt: "2026-01-02T00:00:00Z",
};
const PARENT_IMAGES = [{ url: "https://example.com/opengraph-image.png" }];

const SHELL_USERS: readonly (readonly [string, ShellUser])[] = [
  ["name-and-email", { email: "a@example.com", displayName: "Ada Lovelace", avatarUrl: null }],
  ["email-only", { email: "ada.lovelace@example.com", displayName: null, avatarUrl: null }],
  ["name-only", { email: null, displayName: "Ada", avatarUrl: null }],
  ["no-name-no-email", { email: null, displayName: null, avatarUrl: null }],
  ["avatar", { email: "a@example.com", displayName: "Ada", avatarUrl: "https://example.com/avatar.png" }],
];
const USER = SHELL_USERS[0][1];

function resetMocks() {
  mocks.locale = "en";
  mocks.pathname = "/dashboard";
  mocks.supabaseConfigured = true;
  mocks.authUser = { ...SESSION_USER };
  mocks.profile = { ...PROFILE };
  mocks.recovery = true;
  mocks.actionState = null;
  mocks.pending = false;
  mocks.transitionPending = false;
  mocks.lastAction = null;
  mocks.updateProfileAction.mockReset();
  mocks.toastSuccess.mockReset();
  mocks.toastError.mockReset();
}

/** Applies a case's state (sign-in, profile, form state…) before it renders. */
function given(state: Partial<Omit<typeof mocks, "updateProfileAction" | "toastSuccess" | "toastError">>) {
  Object.assign(mocks, state);
}

/** Props for a page: route params and the query string. */
const pageProps = (searchParams: Record<string, string | string[]> = {}) =>
  ({ params: Promise.resolve({}), searchParams: Promise.resolve(searchParams) }) as never;

/** NotConfiguredNotice's setup hints show only in development. */
function inDevelopment() {
  vi.stubEnv("NODE_ENV", "development");
}

const pageContent = createElement("p", null, "Page content");

/** createElement with the children as arguments, for components whose props require them. */
function withChildren<P extends { children?: ReactNode }>(
  type: FunctionComponent<P>,
  props: Omit<P, "children">,
  ...children: ReactNode[]
): ReactElement {
  return createElement(type, props as unknown as P, ...children);
}

type Render = () => Promise<ReactElement> | ReactElement;
type Case = readonly [name: string, render: Render];

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(GOLDEN_NOW);
});
afterAll(() => {
  vi.useRealTimers();
});
beforeEach(() => {
  resetMocks();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.com");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

// ------------------------------------------------------------------- pages

const NEXT = "/dashboard/credits?x=1";

const PAGE_CASES: readonly Case[] = [
  // Sign in: every notice and next= variant (tests/auth-login-notice.test.ts).
  ["login-page.html", () => LoginPage(pageProps())],
  ["login-page-next.html", () => LoginPage(pageProps({ next: NEXT }))],
  ["login-page-next-unsafe.html", () => LoginPage(pageProps({ next: "https://evil.example/steal" }))],
  ["login-page-next-repeated.html", () => LoginPage(pageProps({ next: ["/dashboard/stories", "/dashboard/billing"] }))],
  ["login-page-email-confirmed.html", () => LoginPage(pageProps({ notice: "email-confirmed" }))],
  ["login-page-email-confirmed-next.html", () => LoginPage(pageProps({ next: NEXT, notice: "email-confirmed" }))],
  ["login-page-reset-cancelled.html", () => LoginPage(pageProps({ notice: "password-reset-cancelled" }))],
  ["login-page-unknown-notice-next.html", () => LoginPage(pageProps({ next: "/dashboard", notice: "project-deleted" }))],
  ["login-page-unknown-notice.html", () => LoginPage(pageProps({ notice: "<script>alert(1)</script>" }))],
  ["login-page-repeated-notice.html", () => LoginPage(pageProps({ notice: ["email-confirmed", "project-deleted"] }))],
  [
    "login-page-confirmation-failed.html",
    () => LoginPage(pageProps({ error: "confirmation_failed", notice: "email-confirmed", next: NEXT })),
  ],
  ["login-page-other-error.html", () => LoginPage(pageProps({ error: "something_else" }))],
  [
    "login-page-not-configured.html",
    () => {
      given({ supabaseConfigured: false });
      return LoginPage(pageProps({ next: NEXT }));
    },
  ],
  [
    "login-page-not-configured-dev.html",
    () => {
      given({ supabaseConfigured: false });
      inDevelopment();
      return LoginPage(pageProps());
    },
  ],

  // Sign up.
  ["signup-page.html", () => SignupPage()],
  [
    "signup-page-not-configured.html",
    () => {
      given({ supabaseConfigured: false });
      return SignupPage();
    },
  ],
  [
    "signup-page-not-configured-dev.html",
    () => {
      given({ supabaseConfigured: false });
      inDevelopment();
      return SignupPage();
    },
  ],

  // Forgot password: signed out or in (prefilled from the session), expired link.
  [
    "forgot-password-page.html",
    () => {
      given({ authUser: null });
      return ForgotPasswordPage(pageProps());
    },
  ],
  ["forgot-password-page-signed-in.html", () => ForgotPasswordPage(pageProps())],
  [
    "forgot-password-page-signed-in-no-email.html",
    () => {
      given({ authUser: { id: USER_ID, email: null } });
      return ForgotPasswordPage(pageProps());
    },
  ],
  [
    "forgot-password-page-link-expired.html",
    () => {
      given({ authUser: null });
      return ForgotPasswordPage(pageProps({ error: "link_expired" }));
    },
  ],
  ["forgot-password-page-link-expired-signed-in.html", () => ForgotPasswordPage(pageProps({ error: "link_expired" }))],
  [
    "forgot-password-page-other-error.html",
    () => {
      given({ authUser: null });
      return ForgotPasswordPage(pageProps({ error: ["something_else", "link_expired"] }));
    },
  ],
  [
    "forgot-password-page-not-configured.html",
    () => {
      given({ authUser: null, supabaseConfigured: false });
      return ForgotPasswordPage(pageProps());
    },
  ],
  [
    "forgot-password-page-not-configured-dev.html",
    () => {
      given({ authUser: null, supabaseConfigured: false });
      inDevelopment();
      return ForgotPasswordPage(pageProps({ error: "link_expired" }));
    },
  ],

  // Reset password: with a recovery session (redirects are in reset-password-redirects.json).
  ["reset-password-page.html", () => ResetPasswordPage()],
  [
    "reset-password-page-no-email.html",
    () => {
      given({ authUser: { id: USER_ID, email: null } });
      return ResetPasswordPage();
    },
  ],
  [
    "reset-password-page-not-configured.html",
    () => {
      given({ supabaseConfigured: false });
      return ResetPasswordPage();
    },
  ],
  [
    "reset-password-page-not-configured-dev.html",
    () => {
      given({ supabaseConfigured: false });
      inDevelopment();
      return ResetPasswordPage();
    },
  ],

  // The (auth) layout around its pages.
  ["auth-layout.html", () => AuthLayout({ children: pageContent })],
  ["auth-layout-login.html", async () => AuthLayout({ children: await LoginPage(pageProps()) })],
  [
    "auth-layout-signup.html",
    async () => AuthLayout({ children: await SignupPage() }),
  ],

  // Dashboard layout: the shell around a page, with the profile's name or the session's email.
  ["dashboard-layout.html", () => DashboardLayout({ children: pageContent, params: Promise.resolve({}) } as never)],
  [
    "dashboard-layout-no-display-name.html",
    () => {
      given({ profile: { ...PROFILE, displayName: null }, pathname: "/dashboard/projects" });
      return DashboardLayout({ children: pageContent, params: Promise.resolve({}) } as never);
    },
  ],
  [
    "dashboard-layout-no-profile.html",
    () => {
      given({ profile: null, authUser: { id: USER_ID, email: "session@example.com" }, pathname: "/dashboard/settings" });
      return DashboardLayout({ children: pageContent, params: Promise.resolve({}) } as never);
    },
  ],
  [
    "dashboard-layout-no-email.html",
    () => {
      given({ profile: null, authUser: { id: USER_ID, email: null }, pathname: `/dashboard/stories/${STORY_ID}/episodes/2` });
      return DashboardLayout({ children: pageContent, params: Promise.resolve({}) } as never);
    },
  ],
  [
    "dashboard-layout-settings.html",
    async () => {
      given({ pathname: "/dashboard/settings" });
      return DashboardLayout({ children: await SettingsPage(), params: Promise.resolve({}) } as never);
    },
  ],

  // Loading skeletons.
  ["dashboard-loading.html", () => DashboardLoading()],
  ["settings-loading.html", () => SettingsLoading()],

  // Settings: profile with and without a display name, no profile row, no email anywhere.
  ["settings-page.html", () => SettingsPage()],
  [
    "settings-page-no-display-name.html",
    () => {
      given({ profile: { ...PROFILE, displayName: null } });
      return SettingsPage();
    },
  ],
  [
    "settings-page-profile-without-email.html",
    () => {
      given({ profile: { ...PROFILE, email: null }, authUser: { id: USER_ID, email: "session@example.com" } });
      return SettingsPage();
    },
  ],
  [
    "settings-page-no-profile.html",
    () => {
      given({ profile: null, authUser: { id: USER_ID, email: "session@example.com" } });
      return SettingsPage();
    },
  ],
  [
    "settings-page-no-profile-no-email.html",
    () => {
      given({ profile: null, authUser: { id: USER_ID, email: null } });
      return SettingsPage();
    },
  ],
  [
    "settings-page-member-since-late-year.html",
    () => {
      given({ profile: { ...PROFILE, displayName: "Grace Hopper", createdAt: "2025-12-31T23:30:00Z" } });
      return SettingsPage();
    },
  ],

  // The app's 404.
  ["not-found.html", () => NotFound()],
];

// -------------------------------------------------------------- components

const sentState: FormState = {
  status: "success",
  message: resetEmailSentMessage("a@example.com"),
  values: { email: "a@example.com" },
};
const highlighted = "Please fix the highlighted fields.";

/** A component rendered with a given form state (the action's answer) or pending submission. */
const withForm = (state: FormState | null, render: Render, pending = false): Render => () => {
  given({ actionState: state, pending });
  return render();
};

const COMPONENT_CASES: readonly Case[] = [
  // Auth building blocks.
  [
    "auth-card.html",
    () =>
      withChildren(
        AuthCard,
        { title: "Card title", description: "Card description.", footer: createElement("p", null, "Card footer") },
        createElement("p", null, "Card body"),
      ),
  ],
  ["notice-info.html", () => withChildren(Notice, {}, ERROR_MESSAGES.UNAUTHORIZED)],
  ["notice-info-title.html", () => withChildren(Notice, { title: "Heads up" }, "Informational body.")],
  ["notice-warning.html", () => withChildren(Notice, { variant: "warning" }, "Warning body.")],
  ["notice-warning-title.html", () => withChildren(Notice, { variant: "warning", title: "Careful" }, "Warning body.")],
  ["not-configured-notice.html", () => createElement(NotConfiguredNotice)],
  [
    "not-configured-notice-dev.html",
    () => {
      inDevelopment();
      return createElement(NotConfiguredNotice);
    },
  ],

  // Sign-in form: idle, with next, each answer of the login action, pending.
  ["login-form.html", () => createElement(LoginForm)],
  ["login-form-next.html", () => createElement(LoginForm, { next: NEXT })],
  [
    "login-form-invalid-credentials.html",
    withForm({ status: "error", message: AUTH_MESSAGES.INVALID_CREDENTIALS, values: { email: "a@example.com" } }, () =>
      createElement(LoginForm, { next: NEXT }),
    ),
  ],
  [
    "login-form-email-not-confirmed.html",
    withForm({ status: "error", message: AUTH_MESSAGES.EMAIL_NOT_CONFIRMED, values: { email: "a@example.com" } }, () =>
      createElement(LoginForm),
    ),
  ],
  [
    "login-form-rate-limited.html",
    withForm({ status: "error", message: AUTH_MESSAGES.LOGIN_RATE_LIMITED, values: { email: "a@example.com" } }, () =>
      createElement(LoginForm),
    ),
  ],
  [
    "login-form-not-configured.html",
    withForm({ status: "error", message: ERROR_MESSAGES.NOT_CONFIGURED, values: { email: "a@example.com" } }, () =>
      createElement(LoginForm),
    ),
  ],
  [
    "login-form-unexpected-error.html",
    withForm({ status: "error", message: ERROR_MESSAGES.DATABASE, values: { email: "a@example.com" } }, () =>
      createElement(LoginForm),
    ),
  ],
  [
    "login-form-field-errors.html",
    withForm(
      {
        status: "error",
        message: highlighted,
        fieldErrors: { email: ["Enter a valid email address."], password: ["Enter your password."] },
        values: { email: "not-an-email" },
      },
      () => createElement(LoginForm),
    ),
  ],
  [
    "login-form-email-error.html",
    withForm(
      { status: "error", message: highlighted, fieldErrors: { email: ["Enter your email address."] }, values: { email: "" } },
      () => createElement(LoginForm),
    ),
  ],
  ["login-form-pending.html", withForm(null, () => createElement(LoginForm, { next: NEXT }), true)],
  ["login-footer.html", () => createElement(LoginFooter)],

  // Sign-up form: idle, each answer of the signup action, the confirmation, pending.
  ["signup-form.html", () => createElement(SignupForm)],
  [
    "signup-form-field-errors.html",
    withForm(
      {
        status: "error",
        message: highlighted,
        fieldErrors: { email: ["Enter a valid email address."], password: ["Password must be at least 8 characters."] },
        values: { email: "not-an-email" },
      },
      () => createElement(SignupForm),
    ),
  ],
  [
    "signup-form-password-error.html",
    withForm(
      { status: "error", message: highlighted, fieldErrors: { password: ["Password must be at most 72 characters."] }, values: { email: "a@example.com" } },
      () => createElement(SignupForm),
    ),
  ],
  [
    "signup-form-weak-password.html",
    withForm({ status: "error", message: AUTH_MESSAGES.WEAK_PASSWORD, values: { email: "a@example.com" } }, () =>
      createElement(SignupForm),
    ),
  ],
  [
    "signup-form-rate-limited.html",
    withForm({ status: "error", message: AUTH_MESSAGES.SIGNUP_RATE_LIMITED, values: { email: "a@example.com" } }, () =>
      createElement(SignupForm),
    ),
  ],
  [
    "signup-form-disabled.html",
    withForm({ status: "error", message: AUTH_MESSAGES.SIGNUP_DISABLED, values: { email: "a@example.com" } }, () =>
      createElement(SignupForm),
    ),
  ],
  [
    "signup-form-confirmation-sent.html",
    withForm(
      { status: "success", message: "Check a@example.com for a confirmation link to finish creating your account." },
      () => createElement(SignupForm),
    ),
  ],
  ["signup-form-pending.html", withForm(null, () => createElement(SignupForm), true)],
  ["signup-footer.html", () => createElement(SignupFooter)],

  // Sign-out button.
  ["logout-button.html", () => createElement(LogoutButton)],
  [
    "logout-button-pending.html",
    () => {
      given({ transitionPending: true });
      return createElement(LogoutButton);
    },
  ],

  // Forgot-password form: request, expired link, each answer, the account-neutral confirmation.
  ["forgot-password-form.html", () => createElement(ForgotPasswordForm)],
  ["forgot-password-form-default-email.html", () => createElement(ForgotPasswordForm, { defaultEmail: "session@example.com" })],
  ["forgot-password-form-link-expired.html", () => createElement(ForgotPasswordForm, { linkExpired: true })],
  [
    "forgot-password-form-field-error.html",
    withForm(
      { status: "error", message: highlighted, fieldErrors: { email: ["Enter a valid email address."] }, values: { email: "nope" } },
      () => createElement(ForgotPasswordForm, { linkExpired: true }),
    ),
  ],
  [
    "forgot-password-form-rate-limited.html",
    withForm({ status: "error", message: PASSWORD_RESET_MESSAGES.RATE_LIMITED, values: { email: "a@example.com" } }, () =>
      createElement(ForgotPasswordForm, { defaultEmail: "session@example.com" }),
    ),
  ],
  [
    "forgot-password-form-invalid-email.html",
    withForm({ status: "error", message: PASSWORD_RESET_MESSAGES.INVALID_EMAIL, values: { email: "a@example.com" } }, () =>
      createElement(ForgotPasswordForm),
    ),
  ],
  [
    "forgot-password-form-not-configured.html",
    withForm({ status: "error", message: ERROR_MESSAGES.NOT_CONFIGURED, values: { email: "a@example.com" } }, () =>
      createElement(ForgotPasswordForm),
    ),
  ],
  ["forgot-password-form-sent.html", withForm(sentState, () => createElement(ForgotPasswordForm, { linkExpired: true }))],
  ["forgot-password-form-pending.html", withForm(null, () => createElement(ForgotPasswordForm, { defaultEmail: "a@example.com" }), true)],

  // Reset-password form: with and without the account's address, each answer, pending.
  ["reset-password-form.html", () => createElement(ResetPasswordForm, { email: "a@example.com" })],
  ["reset-password-form-no-email.html", () => createElement(ResetPasswordForm, { email: null })],
  [
    "reset-password-form-field-errors.html",
    withForm(
      {
        status: "error",
        message: highlighted,
        fieldErrors: { password: ["Password must be at least 8 characters."], confirmPassword: ["Passwords don't match."] },
      },
      () => createElement(ResetPasswordForm, { email: "a@example.com" }),
    ),
  ],
  [
    "reset-password-form-confirm-error.html",
    withForm(
      { status: "error", message: highlighted, fieldErrors: { confirmPassword: ["Confirm your new password."] } },
      () => createElement(ResetPasswordForm, { email: "a@example.com" }),
    ),
  ],
  [
    "reset-password-form-link-expired.html",
    withForm({ status: "error", message: PASSWORD_RESET_MESSAGES.LINK_EXPIRED }, () =>
      createElement(ResetPasswordForm, { email: "a@example.com" }),
    ),
  ],
  [
    "reset-password-form-same-password.html",
    withForm({ status: "error", message: PASSWORD_RESET_MESSAGES.SAME_PASSWORD }, () =>
      createElement(ResetPasswordForm, { email: "a@example.com" }),
    ),
  ],
  [
    "reset-password-form-weak-password.html",
    withForm({ status: "error", message: PASSWORD_RESET_MESSAGES.WEAK_PASSWORD }, () =>
      createElement(ResetPasswordForm, { email: null }),
    ),
  ],
  [
    "reset-password-form-not-configured.html",
    withForm({ status: "error", message: ERROR_MESSAGES.NOT_CONFIGURED }, () => createElement(ResetPasswordForm, { email: null })),
  ],
  ["reset-password-form-pending.html", withForm(null, () => createElement(ResetPasswordForm, { email: "a@example.com" }), true)],

  // Profile form: name set or not, no email, inline errors (field and form), success, pending.
  ["profile-form.html", () => createElement(ProfileForm, { displayName: "Ada", email: "a@example.com" })],
  ["profile-form-no-display-name.html", () => createElement(ProfileForm, { displayName: null, email: "a@example.com" })],
  ["profile-form-no-email.html", () => createElement(ProfileForm, { displayName: "Ada", email: null })],
  [
    "profile-form-field-error.html",
    withForm(
      {
        status: "error",
        message: highlighted,
        fieldErrors: { displayName: ["Display name must be at most 100 characters."] },
        values: { displayName: "A very long name" },
      },
      () => createElement(ProfileForm, { displayName: "Ada", email: "a@example.com" }),
    ),
  ],
  [
    "profile-form-invalid-characters.html",
    withForm(
      {
        status: "error",
        message: highlighted,
        fieldErrors: { displayName: ["Display name contains invalid characters."] },
        values: { displayName: "Ada" },
      },
      () => createElement(ProfileForm, { displayName: null, email: "a@example.com" }),
    ),
  ],
  [
    "profile-form-error.html",
    withForm({ status: "error", message: ERROR_MESSAGES.DATABASE, values: { displayName: "Ada L." } }, () =>
      createElement(ProfileForm, { displayName: "Ada", email: "a@example.com" }),
    ),
  ],
  [
    "profile-form-success.html",
    withForm({ status: "success", message: "Profile updated.", values: { displayName: "Ada L." } }, () =>
      createElement(ProfileForm, { displayName: "Ada", email: "a@example.com" }),
    ),
  ],
  [
    "profile-form-cleared.html",
    withForm({ status: "success", message: "Profile updated.", values: { displayName: "" } }, () =>
      createElement(ProfileForm, { displayName: "Ada", email: "a@example.com" }),
    ),
  ],
  ["profile-form-pending.html", withForm(null, () => createElement(ProfileForm, { displayName: "Ada", email: "a@example.com" }), true)],

  // Dashboard shell.
  [
    "dashboard-shell.html",
    () => {
      given({ pathname: "/dashboard/projects" });
      return withChildren(DashboardShell, { user: USER }, pageContent);
    },
  ],
  [
    "dashboard-shell-no-name-no-email.html",
    () => {
      given({ pathname: "/dashboard" });
      return withChildren(DashboardShell, { user: SHELL_USERS[3][1] }, pageContent);
    },
  ],
  [
    "mobile-nav.html",
    () => {
      given({ pathname: "/dashboard/stories" });
      return createElement(MobileNav, { user: USER });
    },
  ],
  [
    "sidebar-content.html",
    () => {
      given({ pathname: "/dashboard/credits" });
      return createElement(SidebarContent, { user: USER, onNavigate: () => undefined });
    },
  ],
  ...SHELL_USERS.map(
    ([variant, user]): Case => [
      `app-sidebar-${variant}.html`,
      () => {
        given({ pathname: "/dashboard/analyzer" });
        return createElement(AppSidebar, { user });
      },
    ],
  ),
  ...SHELL_USERS.map(([variant, user]): Case => [`user-menu-${variant}.html`, () => createElement(UserMenu, { user })]),
  [
    "user-menu-signing-out.html",
    () => {
      given({ transitionPending: true });
      return createElement(UserMenu, { user: USER, onNavigate: () => undefined });
    },
  ],
  ...SHELL_USERS.map(
    ([variant, user]): Case => [`user-avatar-${variant}.html`, () => createElement(UserAvatar, { user, className: "size-8" })],
  ),
  [
    "user-avatar-symbols.html",
    () => createElement(UserAvatar, { user: { email: "--@example.com", displayName: "   ", avatarUrl: null } }),
  ],
];

/** The pathnames the header (breadcrumb) and sidebar (active item) are rendered for. */
const SHELL_PATHS: readonly (readonly [string, string])[] = [
  ["dashboard", "/dashboard"],
  ["projects", "/dashboard/projects"],
  ["projects-new", "/dashboard/projects/new"],
  ["project", `/dashboard/projects/${PROJECT_ID}`],
  ["analyzer", "/dashboard/analyzer"],
  ["analysis", `/dashboard/analyzer/${ANALYSIS_ID}`],
  ["stories", "/dashboard/stories"],
  ["stories-new", "/dashboard/stories/new"],
  ["story", `/dashboard/stories/${STORY_ID}`],
  ["episode", `/dashboard/stories/${STORY_ID}/episodes/3`],
  ["credits", "/dashboard/credits"],
  ["billing", "/dashboard/billing"],
  ["settings", "/dashboard/settings"],
  ["billing-success", "/billing/success"],
  ["billing-cancel", "/billing/cancel"],
  ["unknown", "/dashboard/unknown"],
];

const HEADER_CASES: readonly Case[] = [
  ...SHELL_PATHS.map(
    ([variant, pathname]): Case => [
      `app-header-${variant}.html`,
      () => {
        given({ pathname });
        return createElement(AppHeader, { user: USER });
      },
    ],
  ),
  ...SHELL_USERS.slice(1).map(
    ([variant, user]): Case => [
      `app-header-user-${variant}.html`,
      () => {
        given({ pathname: "/dashboard/settings" });
        return createElement(AppHeader, { user });
      },
    ],
  ),
  ...SHELL_PATHS.map(
    ([variant, pathname]): Case => [
      `sidebar-nav-${variant}.html`,
      () => {
        given({ pathname });
        return createElement(SidebarNav);
      },
    ],
  ),
];

/** SidebarNav's "Soon" badge: no section uses it today, so one is marked for this render only. */
function withComingSoon<T>(href: string, run: () => T): T {
  const index = DASHBOARD_NAV.findIndex((item) => item.href === href);
  const original = DASHBOARD_NAV[index];
  DASHBOARD_NAV[index] = { ...original, comingSoon: true };
  try {
    return run();
  } finally {
    DASHBOARD_NAV[index] = original;
  }
}

// --------------------------------------------------------------- functions

/** Every path shape the breadcrumb and the active-item check distinguish. */
const NAV_PATHS: readonly string[] = [
  "/dashboard",
  "/dashboard/",
  "/dashboard/projects",
  "/dashboard/projects/new",
  `/dashboard/projects/${PROJECT_ID}`,
  `/dashboard/projects/${PROJECT_ID}/edit`,
  "/dashboard/projectsx",
  "/dashboard/analyzer",
  `/dashboard/analyzer/${ANALYSIS_ID}`,
  "/dashboard/analyzer/new",
  "/dashboard/stories",
  "/dashboard/stories/new",
  `/dashboard/stories/${STORY_ID}`,
  `/dashboard/stories/${STORY_ID}/episodes`,
  `/dashboard/stories/${STORY_ID}/episodes/1`,
  `/dashboard/stories/${STORY_ID}/episodes/12`,
  `/dashboard/stories/${STORY_ID}/episodes/999`,
  `/dashboard/stories/${STORY_ID.toUpperCase()}/episodes/2`,
  `/dashboard/stories/${STORY_ID}/episodes/0`,
  `/dashboard/stories/${STORY_ID}/episodes/01`,
  `/dashboard/stories/${STORY_ID}/episodes/1000`,
  `/dashboard/stories/${STORY_ID}/episodes/abc`,
  `/dashboard/stories/${STORY_ID}/episodes/1/extra`,
  "/dashboard/stories/not-a-uuid/episodes/1",
  "/dashboard/credits",
  "/dashboard/credits/history",
  "/dashboard/billing",
  "/dashboard/billing/plans",
  "/dashboard/settings",
  "/dashboard/settings/profile",
  "/dashboard/unknown",
  "/dashboardx",
  "/billing/success",
  "/billing/success/extra",
  "/billing/cancel",
  "/billing/other",
  "/billing",
  "/login",
  "/",
];

function navigationGolden() {
  return {
    DASHBOARD_NAV: DASHBOARD_NAV.map(({ href, label, exact, comingSoon }) => ({
      href,
      label,
      exact: exact ?? false,
      comingSoon: comingSoon ?? false,
    })),
    getBreadcrumbs: Object.fromEntries(NAV_PATHS.map((path) => [path, getBreadcrumbs(path)])),
    isNavItemActive: Object.fromEntries(
      NAV_PATHS.map((path) => [path, DASHBOARD_NAV.filter((item) => isNavItemActive(path, item)).map((item) => item.href)]),
    ),
  };
}

type MetadataModule = {
  metadata?: unknown;
  generateMetadata?: (props: never, parent: never) => unknown;
};

/** A page's or layout's metadata, static or generated (the migration may turn one into the other). */
async function resolveMetadata(mod: MetadataModule, props: unknown = pageProps()): Promise<unknown> {
  const parent = Promise.resolve({ openGraph: { images: PARENT_IMAGES } });
  if (typeof mod.generateMetadata === "function") return await mod.generateMetadata(props as never, parent as never);
  return mod.metadata ?? null;
}

const METADATA_MODULES: readonly (readonly [string, MetadataModule])[] = [
  ["authLayout", authLayoutModule],
  ["login", loginModule],
  ["signup", signupModule],
  ["forgotPassword", forgotPasswordModule],
  ["resetPassword", resetPasswordModule],
  ["dashboardLayout", dashboardLayoutModule],
  ["settings", settingsModule],
  ["notFound", notFoundModule],
];

/** Where the reset page sends a browser without a recovery session (thrown redirect URL, or null). */
async function redirectOf(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    const url = (error as { url?: unknown }).url;
    if (typeof url !== "string") throw error;
    return url;
  }
}

/** What the profile form's submit wrapper toasts for each answer of updateProfileAction. */
const PROFILE_TOAST_CASES: readonly (readonly [string, FormState])[] = [
  ["success", { status: "success", message: "Profile updated.", values: { displayName: "Ada" } }],
  ["success-without-message", { status: "success" }],
  ["error", { status: "error", message: ERROR_MESSAGES.DATABASE, values: { displayName: "Ada" } }],
  ["error-without-message", { status: "error" }],
  ["field-error", { status: "error", message: highlighted, fieldErrors: { displayName: ["Display name contains invalid characters."] } }],
];

async function profileToasts(locale: "en" | "zh-CN" = "en") {
  const out: Record<string, { success: unknown[][]; error: unknown[][] }> = {};
  for (const [name, result] of PROFILE_TOAST_CASES) {
    mocks.toastSuccess.mockReset();
    mocks.toastError.mockReset();
    mocks.updateProfileAction.mockResolvedValueOnce(result);
    renderHtml(createElement(ProfileForm, { displayName: "Ada", email: "a@example.com" }), locale);
    const submit = mocks.lastAction;
    if (!submit) throw new Error("ProfileForm did not hand an action to useActionState");
    const formData = new FormData();
    formData.set("displayName", "Ada");
    await submit({ status: "idle" }, formData);
    out[name] = { success: mocks.toastSuccess.mock.calls, error: mocks.toastError.mock.calls };
  }
  return out;
}

// ------------------------------------------------------------------- tests

describe("English renders of the app shell are unchanged by the phase 2 migration", () => {
  it.each(PAGE_CASES)("page %s", async (name, render) => {
    golden(AREA, name, renderHtml(await render()));
  });

  it.each(COMPONENT_CASES)("component %s", async (name, render) => {
    golden(AREA, name, renderHtml(await render()));
  });

  it.each(HEADER_CASES)("header and sidebar %s", async (name, render) => {
    golden(AREA, name, renderHtml(await render()));
  });

  it("the sidebar's coming-soon badge", () => {
    given({ pathname: "/dashboard/stories" });
    const html = withComingSoon("/dashboard/stories", () => renderHtml(createElement(SidebarNav)));
    golden(AREA, "sidebar-nav-coming-soon.html", html);
  });

  it("the reset page's redirects", async () => {
    const signedOut = await redirectOf(async () => {
      given({ authUser: null });
      return ResetPasswordPage();
    });
    resetMocks();
    const noMarker = await redirectOf(async () => {
      given({ recovery: false });
      return ResetPasswordPage();
    });
    golden(AREA, "reset-password-redirects.json", json({ signedOut, noRecoveryMarker: noMarker }));
  });

  it("metadata", async () => {
    const entries: [string, unknown][] = [];
    for (const [key, mod] of METADATA_MODULES) entries.push([key, await resolveMetadata(mod)]);
    golden(AREA, "metadata.json", json(Object.fromEntries(entries)));
  });

  it("dashboard navigation: items, active matching and breadcrumbs", () => {
    golden(AREA, "navigation.json", json(navigationGolden()));
  });

  it("profile form toasts", async () => {
    golden(AREA, "profile-form-toasts.json", json(await profileToasts()));
  });
});

describe("the golden harness", () => {
  it("restores the navigation after the coming-soon render", () => {
    expect(DASHBOARD_NAV.some((item) => item.comingSoon)).toBe(false);
  });

  it("renders a real form, not an error page", () => {
    const html = renderHtml(createElement(LoginForm));
    expect(html).toContain("Forgot password?");
    expect(html).toContain("Sign in");
  });
});

// ------------------------------------------------------------------- zh-CN

/*
 * The same cases in Chinese (review item R-14, phase 2): no English app copy
 * (lib/i18n/messages/en/app) in what a reader sees, and every page's main
 * heading in Chinese. What the server sends back (form messages, field
 * errors, notices: phase 3) and the fixtures' own data (names, emails, the
 * stand-in page content) stay English on purpose.
 */

const ZH = getAppI18n("zh-CN");
const CJK = /[㐀-鿿]/;

/** Phase 3 copy and fixture data a Chinese render may still show in English. */
const ZH_ALLOWED: readonly string[] = [
  ...Object.values(ERROR_MESSAGES),
  ...Object.values(AUTH_MESSAGES),
  ...Object.values(PASSWORD_RESET_MESSAGES),
  ...Object.values(NOTICES),
  resetEmailSentMessage("a@example.com"),
  highlighted,
  "Enter a valid email address.",
  "Enter your password.",
  "Enter your email address.",
  "Password must be at least 8 characters.",
  "Password must be at most 72 characters.",
  "Passwords don't match.",
  "Confirm your new password.",
  "Display name must be at most 100 characters.",
  "Display name contains invalid characters.",
  "Check a@example.com for a confirmation link to finish creating your account.",
  "Profile updated.",
  // Fixtures.
  "Page content",
  "Card title",
  "Card description.",
  "Card footer",
  "Card body",
  "Heads up",
  "Informational body.",
  "Careful",
  "Warning body.",
  "Ada Lovelace",
  "Grace Hopper",
  "A very long name",
  "Ada L.",
];

/** Server components rendered on their own take the page's strings as a prop (their pages pass them). */
const ZH_COMPONENT_OVERRIDES: Readonly<Record<string, Render>> = {
  "not-configured-notice.html": () => createElement(NotConfiguredNotice, { i18n: ZH }),
  "not-configured-notice-dev.html": () => {
    inDevelopment();
    return createElement(NotConfiguredNotice, { i18n: ZH });
  },
  "dashboard-shell.html": () => {
    given({ pathname: "/dashboard/projects" });
    return withChildren(DashboardShell, { user: USER, i18n: ZH }, pageContent);
  },
  "dashboard-shell-no-name-no-email.html": () => {
    given({ pathname: "/dashboard" });
    return withChildren(DashboardShell, { user: SHELL_USERS[3][1], i18n: ZH }, pageContent);
  },
};

/** The first <h1>'s text, or null. */
function mainHeading(html: string): string | null {
  const match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(html);
  return match ? visibleText(match[1]) : null;
}

function expectChinese(html: string) {
  const text = visibleText(html);
  expect(englishLeaks(text, ZH_ALLOWED)).toEqual([]);
  expect(text).toMatch(CJK);
}

describe("zh-CN", () => {
  beforeAll(() => {
    mocks.locale = "zh-CN";
  });
  // The file's beforeEach resets the mocks to English before every case.
  beforeEach(() => {
    mocks.locale = "zh-CN";
  });
  afterAll(() => {
    mocks.locale = "en";
  });

  it.each(PAGE_CASES)("page %s", async (_name, render) => {
    const html = renderHtml(await render(), "zh-CN");
    expectChinese(html);
    // A page's main heading is Chinese (a layout around stand-in content, or a skeleton, has none).
    const heading = mainHeading(html);
    if (heading !== null) expect(heading).toMatch(CJK);
  });

  it("gives each page a Chinese main heading", async () => {
    const pages = PAGE_CASES.filter(([name]) => !/^(auth-layout\.html|dashboard-layout(?!-settings)|.*-loading\.html)/.test(name));
    expect(pages.length).toBeGreaterThan(30);
    for (const [name, render] of pages) {
      // A fresh state for each page, as the file's beforeEach/afterEach give every case.
      resetMocks();
      mocks.locale = "zh-CN";
      vi.unstubAllEnvs();
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.com");
      expect(mainHeading(renderHtml(await render(), "zh-CN")), name).toMatch(CJK);
    }
  });

  it.each(COMPONENT_CASES)("component %s", async (name, render) => {
    const html = renderHtml(await (ZH_COMPONENT_OVERRIDES[name] ?? render)(), "zh-CN");
    expect(englishLeaks(visibleText(html), ZH_ALLOWED)).toEqual([]);
  });

  it.each(HEADER_CASES)("header and sidebar %s", async (_name, render) => {
    expectChinese(renderHtml(await render(), "zh-CN"));
  });

  it("renders the shell's accessible names in Chinese", () => {
    given({ pathname: `/dashboard/stories/${STORY_ID}/episodes/3` });
    const header = renderHtml(createElement(AppHeader, { user: USER }), "zh-CN");
    expect(header).toContain('aria-label="页面路径"');
    expect(header).toContain('aria-label="打开导航"');
    expect(header).toContain("第 3 集");
    const menu = renderHtml(createElement(UserMenu, { user: USER }), "zh-CN");
    // The accessible name starts with the visible name (WCAG 2.5.3).
    expect(menu).toContain('aria-label="Ada Lovelace 的账号菜单"');
    expect(menu).toContain("退出登录");
    const nameless = renderHtml(createElement(UserMenu, { user: SHELL_USERS[3][1] }), "zh-CN");
    expect(nameless).toContain('aria-label="账号菜单"');
    const shell = renderHtml(withChildren(DashboardShell, { user: USER, i18n: ZH }, pageContent), "zh-CN");
    expect(shell).toContain(">跳到主要内容</a>");
    expect(renderHtml(createElement(SidebarNav), "zh-CN")).toContain('aria-label="主导航"');
  });

  it("the sidebar's coming-soon badge", () => {
    given({ pathname: "/dashboard/stories" });
    const html = withComingSoon("/dashboard/stories", () => renderHtml(createElement(SidebarNav), "zh-CN"));
    expect(html).toContain("即将推出");
    expect(html).toContain("（即将推出）");
    expectChinese(html);
  });

  it("the loading skeletons' status", () => {
    expect(renderHtml(createElement(DashboardLoading), "zh-CN")).toContain('<span class="sr-only">正在加载…</span>');
    expect(renderHtml(createElement(SettingsLoading), "zh-CN")).toContain('<span class="sr-only">正在加载设置…</span>');
  });

  it("the reset page's redirects are the same", async () => {
    const signedOut = await redirectOf(async () => {
      given({ authUser: null });
      return ResetPasswordPage();
    });
    expect(signedOut).toBe("/forgot-password?error=link_expired");
  });

  it("metadata", async () => {
    const entries: Record<string, unknown> = {};
    for (const [key, mod] of METADATA_MODULES) entries[key] = await resolveMetadata(mod);
    const titles = Object.entries(entries)
      .filter(([key]) => key !== "authLayout")
      .map(([key, value]) => {
        const title = (value as { title?: unknown }).title;
        return [key, typeof title === "string" ? title : (title as { default: string }).default] as const;
      });
    expect(titles.map(([key]) => key)).toEqual(METADATA_MODULES.map(([key]) => key).filter((key) => key !== "authLayout"));
    for (const [key, title] of titles) expect(title, key).toMatch(CJK);
    expect(entries.dashboardLayout).toEqual({
      title: { default: "工作台", template: "%s｜[品牌名]" },
      robots: { index: false, follow: false },
    });
    expect(englishLeaks(JSON.stringify(entries))).toEqual([]);
  });

  it("dashboard navigation: section names and breadcrumbs", () => {
    for (const item of DASHBOARD_NAV) expect(navItemLabel(item, ZH), item.href).toMatch(CJK);
    for (const path of NAV_PATHS) {
      const crumbs = getBreadcrumbs(path, ZH);
      // The same trail as in English, in Chinese words.
      expect(crumbs.map((crumb) => crumb.href), path).toEqual(getBreadcrumbs(path).map((crumb) => crumb.href));
      for (const crumb of crumbs) expect(crumb.label, path).toMatch(CJK);
    }
    expect(getBreadcrumbs(`/dashboard/stories/${STORY_ID}/episodes/12`, ZH).map((crumb) => crumb.label)).toEqual([
      "故事",
      "故事详情",
      "第 12 集",
    ]);
    expect(englishLeaks(JSON.stringify(NAV_PATHS.map((path) => getBreadcrumbs(path, ZH))))).toEqual([]);
  });

  it("profile form toasts", async () => {
    const toasts = await profileToasts("zh-CN");
    expect(toasts["success-without-message"]).toEqual({ success: [["个人资料已更新。"]], error: [] });
    expect(toasts["error-without-message"]).toEqual({ success: [], error: [["个人资料更新失败。"]] });
    // The server's own message is shown as it arrives (phase 3).
    expect(toasts.error).toEqual({ success: [], error: [[ERROR_MESSAGES.DATABASE]] });
  });
});
