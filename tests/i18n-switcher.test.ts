import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Choosing the interface language (review item R-14): the switcher's action
 * sets the NEXT_LOCALE cookie and, for a signed-in user, the profile; the
 * request's language is the profile's, else the cookie's, else English; a
 * sign-in brings the device in line with the account.
 */

const mocks = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  set: vi.fn(),
  cookiesError: null as Error | null,
  getAuthContext: vi.fn(),
  updateLocale: vi.fn(),
  getCurrentProfile: vi.fn(),
  readLocaleAfterSignIn: vi.fn(),
  saveLocaleAfterSignIn: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => {
    if (mocks.cookiesError) throw mocks.cookiesError;
    return {
      get: (name: string) => (mocks.jar.has(name) ? { name, value: mocks.jar.get(name) } : undefined),
      set: mocks.set,
    };
  },
}));
vi.mock("@/lib/auth/session", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/db/profiles", () => ({
  updateLocale: mocks.updateLocale,
  getCurrentProfile: mocks.getCurrentProfile,
  readLocaleAfterSignIn: mocks.readLocaleAfterSignIn,
  saveLocaleAfterSignIn: mocks.saveLocaleAfterSignIn,
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: mocks.warn, error: vi.fn() } }));

import { setLocaleAction } from "@/lib/i18n/actions";
import { getCookieLocale, getRequestLocale } from "@/lib/i18n/request";
import { syncLocaleAfterSignIn } from "@/lib/i18n/sync";

const USER = "11111111-1111-4111-8111-111111111111";
const signedIn = () => mocks.getAuthContext.mockResolvedValue({ user: { id: USER }, supabase: {} });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.jar.clear();
  mocks.cookiesError = null;
  mocks.getAuthContext.mockResolvedValue(null);
  mocks.getCurrentProfile.mockResolvedValue(null);
  mocks.updateLocale.mockResolvedValue(undefined);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://dramora.example");
});
afterEach(() => vi.unstubAllEnvs());

const COOKIE_OPTIONS = { path: "/", maxAge: 31_536_000, sameSite: "lax", secure: true, httpOnly: false };

describe("setLocaleAction", () => {
  it("sets the cookie for the whole site for a year (readable by scripts, Secure on https)", async () => {
    expect(await setLocaleAction("zh-CN")).toEqual({ ok: true, saved: false });
    expect(mocks.set).toHaveBeenCalledWith("NEXT_LOCALE", "zh-CN", COOKIE_OPTIONS);
    expect(mocks.updateLocale).not.toHaveBeenCalled();
  });

  it("also saves a signed-in user's choice on their profile (the session's user, never an input)", async () => {
    signedIn();
    expect(await setLocaleAction("en")).toEqual({ ok: true, saved: true });
    expect(mocks.set).toHaveBeenCalledWith("NEXT_LOCALE", "en", COOKIE_OPTIONS);
    expect(mocks.updateLocale).toHaveBeenCalledWith("en");
  });

  it("refuses the switch, cookie untouched, when a signed-in user's profile can't be saved", async () => {
    // The profile's language wins on the next page: success here would reload into the old language.
    signedIn();
    mocks.updateLocale.mockRejectedValue(new Error("db down"));
    expect(await setLocaleAction("zh-CN")).toEqual({ ok: false });
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it.each([["fr"], ["zh"], ["ZH-CN"], [""], [null], [{ locale: "zh-CN" }], ["zh-CN; Path=/"], [["zh-CN"]]])(
    "refuses %j without touching the cookie or the profile",
    async (input) => {
      signedIn();
      expect(await setLocaleAction(input)).toEqual({ ok: false });
      expect(mocks.set).not.toHaveBeenCalled();
      expect(mocks.updateLocale).not.toHaveBeenCalled();
      expect(mocks.getAuthContext).not.toHaveBeenCalled();
    },
  );
});

describe("getRequestLocale", () => {
  it("uses the profile's choice, whatever this device's cookie says", async () => {
    mocks.getCurrentProfile.mockResolvedValue({ locale: "zh-CN" });
    mocks.jar.set("NEXT_LOCALE", "en");
    expect(await getRequestLocale()).toBe("zh-CN");
  });

  it("falls back to the cookie, then English", async () => {
    mocks.getCurrentProfile.mockResolvedValue({ locale: null });
    mocks.jar.set("NEXT_LOCALE", "zh-CN");
    expect(await getRequestLocale()).toBe("zh-CN");
    mocks.jar.set("NEXT_LOCALE", "fr");
    expect(await getRequestLocale()).toBe("en");
    mocks.jar.clear();
    expect(await getRequestLocale()).toBe("en");
    mocks.getCurrentProfile.mockResolvedValue(null); // signed out
    mocks.jar.set("NEXT_LOCALE", "zh-CN");
    expect(await getRequestLocale()).toBe("zh-CN");
  });

  it("is English outside a request", async () => {
    mocks.cookiesError = new Error("`cookies` was called outside a request scope.");
    expect(await getCookieLocale()).toBeNull();
    expect(await getRequestLocale()).toBe("en");
  });

  it("never swallows Next.js's own signal that a route is dynamic", async () => {
    mocks.cookiesError = Object.assign(new Error("Dynamic server usage"), { digest: "DYNAMIC_SERVER_USAGE" });
    await expect(getCookieLocale()).rejects.toBe(mocks.cookiesError);
  });
});

describe("syncLocaleAfterSignIn", () => {
  const client = {} as never;

  it("writes the account's language to this device", async () => {
    mocks.readLocaleAfterSignIn.mockResolvedValue("zh-CN");
    mocks.jar.set("NEXT_LOCALE", "en");
    await syncLocaleAfterSignIn(client, USER);
    expect(mocks.readLocaleAfterSignIn).toHaveBeenCalledWith(client, USER);
    expect(mocks.set).toHaveBeenCalledWith("NEXT_LOCALE", "zh-CN", COOKIE_OPTIONS);
    expect(mocks.saveLocaleAfterSignIn).not.toHaveBeenCalled();
  });

  it("saves this device's language as the account's first choice", async () => {
    mocks.readLocaleAfterSignIn.mockResolvedValue(null);
    mocks.jar.set("NEXT_LOCALE", "zh-CN");
    await syncLocaleAfterSignIn(client, USER);
    expect(mocks.saveLocaleAfterSignIn).toHaveBeenCalledWith(client, USER, "zh-CN");
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("does nothing when neither has a language", async () => {
    mocks.readLocaleAfterSignIn.mockResolvedValue(null);
    await syncLocaleAfterSignIn(client, USER);
    expect(mocks.saveLocaleAfterSignIn).not.toHaveBeenCalled();
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("never fails the sign-in", async () => {
    mocks.readLocaleAfterSignIn.mockRejectedValue(new Error("db down"));
    await expect(syncLocaleAfterSignIn(client, USER)).resolves.toBeUndefined();
    expect(mocks.warn).toHaveBeenCalledWith("i18n.sign_in_sync_failed", expect.objectContaining({ userId: USER }));

    mocks.readLocaleAfterSignIn.mockResolvedValue(null);
    mocks.jar.set("NEXT_LOCALE", "zh-CN");
    mocks.saveLocaleAfterSignIn.mockRejectedValue(new Error("db down"));
    await expect(syncLocaleAfterSignIn(client, USER)).resolves.toBeUndefined();
  });
});
