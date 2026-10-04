import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * App-level throttles in front of Supabase Auth (lib/auth/throttle.ts): which
 * limits are counted, for which (hashed) subject, and in which order. The
 * limiter itself (lib/rate-limit) is covered by tests/rate-limit.test.ts and
 * scripts/db/rate-limits-test.sql.
 */

const mocks = vi.hoisted(() => ({
  headers: new Headers() as Headers,
  headersThrow: false,
  consume: vi.fn<(name: string, subject: string, cost?: number) => Promise<boolean>>(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => {
    if (mocks.headersThrow) throw new Error("headers() outside a request");
    return mocks.headers;
  },
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  consumeRateLimit: mocks.consume,
}));

import { allowLoginAttempt, allowSignupAttempt, checkResetRequest, clientRateLimitKey } from "@/lib/auth/throttle";
import { hashSubject } from "@/lib/rate-limit";

const CLIENT = "203.0.113.7";
const EMAIL = "victim@example.com";

const fromClient = (address: string | null) => {
  mocks.headers = new Headers(address ? { "x-forwarded-for": `${address}, 10.0.0.1` } : {});
};
const exhausted = (...names: string[]) =>
  mocks.consume.mockImplementation(async (name: string) => !names.includes(name));
const consumed = () => mocks.consume.mock.calls.map(([name, subject]) => [name, subject]);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.headersThrow = false;
  fromClient(CLIENT);
  exhausted();
});

describe("clientRateLimitKey", () => {
  it.each([
    ["203.0.113.7", "203.0.113.7"],
    ["  203.0.113.7 ", "203.0.113.7"],
    ["203.0.113.7:51234", "203.0.113.7"],
    ["::ffff:203.0.113.7", "203.0.113.7"],
    ["[::ffff:cb00:7107]:443", "203.0.113.7"],
    // IPv6 counts per /64: one subscriber can't dodge it by rotating the interface id.
    ["2001:db8:1:2::1", "2001:db8:1:2::/64"],
    ["2001:DB8:1:2:ffff:ffff:ffff:9", "2001:db8:1:2::/64"],
    ["[2001:db8:1:2:3:4:5:6]:443", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["fe80::1%eth0", "fe80:0:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["2001:db8:1:2::203.0.113.7", "2001:db8:1:2::/64"],
  ])("%s → %s", (address, key) => {
    expect(clientRateLimitKey(address)).toBe(key);
  });

  it("has no key without an address", () => {
    expect(clientRateLimitKey("")).toBeNull();
    expect(clientRateLimitKey("  ")).toBeNull();
    expect(clientRateLimitKey("unknown")).toBeNull();
  });

  it("keeps anything else verbatim, bounded", () => {
    expect(clientRateLimitKey("Some-Proxy")).toBe("some-proxy");
    expect(clientRateLimitKey("x".repeat(500))).toHaveLength(128);
  });
});

describe("sign in", () => {
  const clientSubject = hashSubject("client", CLIENT);
  const pairSubject = `${clientSubject}:${hashSubject("email", EMAIL)}`;

  it("counts per client, then per client and email", async () => {
    expect(await allowLoginAttempt(EMAIL)).toBe(true);
    expect(consumed()).toEqual([
      ["loginPerClient", clientSubject],
      ["loginPerEmail", pairSubject],
    ]);
  });

  it("refuses when the client has used up its attempts, without counting the email", async () => {
    exhausted("loginPerClient");
    expect(await allowLoginAttempt(EMAIL)).toBe(false);
    expect(consumed()).toEqual([["loginPerClient", clientSubject]]);
  });

  it("refuses when this client has used up its attempts for this email", async () => {
    exhausted("loginPerEmail");
    expect(await allowLoginAttempt(EMAIL)).toBe(false);
  });

  it("counts an address per client, so another client can't lock it out", async () => {
    await allowLoginAttempt(EMAIL);
    fromClient("198.51.100.9");
    await allowLoginAttempt(EMAIL);
    const [first, second] = mocks.consume.mock.calls.filter(([name]) => name === "loginPerEmail").map(([, subject]) => subject);
    expect(first).not.toBe(second);
  });

  it("normalizes the email and never stores the raw address or IP", async () => {
    await allowLoginAttempt("  Victim@Example.COM ");
    expect(consumed()).toEqual([
      ["loginPerClient", clientSubject],
      ["loginPerEmail", pairSubject],
    ]);
    for (const [, subject] of consumed()) {
      expect(subject).not.toMatch(/victim|example|203\.0/i);
      expect(subject.length).toBeLessThanOrEqual(128);
    }
  });

  it("uses only the first x-forwarded-for entry (the client), or x-real-ip", async () => {
    mocks.headers = new Headers({ "x-real-ip": CLIENT });
    await allowLoginAttempt(EMAIL);
    expect(consumed()[0]).toEqual(["loginPerClient", clientSubject]);
  });

  it("without a client address, skips the per-client limit but still counts the email", async () => {
    fromClient(null);
    expect(await allowLoginAttempt(EMAIL)).toBe(true);
    expect(consumed()).toEqual([["loginPerEmail", `${hashSubject("client", "unknown")}:${hashSubject("email", EMAIL)}`]]);

    vi.clearAllMocks();
    mocks.headersThrow = true;
    expect(await allowLoginAttempt(EMAIL)).toBe(true);
    expect(consumed().map(([name]) => name)).toEqual(["loginPerEmail"]);
  });
});

describe("sign up", () => {
  it("counts per client", async () => {
    expect(await allowSignupAttempt()).toBe(true);
    expect(consumed()).toEqual([["signupPerClient", hashSubject("client", CLIENT)]]);
    exhausted("signupPerClient");
    expect(await allowSignupAttempt()).toBe(false);
  });

  it("isn't shared by everyone when the client is unknown", async () => {
    fromClient(null);
    expect(await allowSignupAttempt()).toBe(true);
    expect(mocks.consume).not.toHaveBeenCalled();
  });
});

describe("password reset requests", () => {
  it("counts per client, then per email (independent of the client)", async () => {
    expect(await checkResetRequest(EMAIL)).toBe("allowed");
    expect(consumed()).toEqual([
      ["resetPerClient", hashSubject("client", CLIENT)],
      ["resetPerEmail", hashSubject("email", EMAIL)],
    ]);
  });

  it("reports the per-client limit first, without counting the email", async () => {
    exhausted("resetPerClient", "resetPerEmail");
    expect(await checkResetRequest(EMAIL)).toBe("client_limited");
    expect(consumed().map(([name]) => name)).toEqual(["resetPerClient"]);
  });

  it("reports the per-email limit", async () => {
    exhausted("resetPerEmail");
    expect(await checkResetRequest(EMAIL)).toBe("email_limited");
  });

  it("still limits the email without a client address", async () => {
    fromClient(null);
    exhausted("resetPerEmail");
    expect(await checkResetRequest(EMAIL)).toBe("email_limited");
    expect(consumed().map(([name]) => name)).toEqual(["resetPerEmail"]);
  });
});
