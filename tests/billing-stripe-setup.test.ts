import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import {
  defaultPortalProblems,
  envDestination,
  stripeKeyMode,
  type PortalConfigurationLike,
} from "@/scripts/stripe-setup-checks.mts";

describe("stripe:setup key mode", () => {
  it.each([
    ["sk_test_abc123", "test"],
    ["rk_test_abc123", "test"],
    ["sk_live_abc123", "live"],
    // A restricted live key is live too: it must need --live and print LIVE.
    ["rk_live_abc123", "live"],
  ])("detects %s as %s", (key, mode) => {
    expect(stripeKeyMode(key)).toBe(mode);
  });

  it.each(["", "sk_abc123", "pk_live_abc123", "pk_test_abc123", "whsec_abc123", "sk_live_", "sk_prod_abc123", "rk_live_abc 123"])(
    "rejects %j",
    (key) => {
      expect(stripeKeyMode(key)).toBeNull();
    },
  );
});

describe("stripe:setup default portal check", () => {
  const safe: PortalConfigurationLike = {
    id: "bpc_default",
    features: {
      subscription_update: { enabled: false },
      subscription_cancel: { enabled: true, mode: "at_period_end" },
    },
    login_page: { enabled: false },
  };

  it("accepts a default portal without plan switching, cancelling at period end, with no login link", () => {
    expect(defaultPortalProblems(safe)).toEqual([]);
    expect(
      defaultPortalProblems({
        ...safe,
        features: { ...safe.features, subscription_cancel: { enabled: false, mode: "immediately" } },
      }),
    ).toEqual([]);
  });

  it("flags plan switching, immediate cancellation and an active login link", () => {
    expect(
      defaultPortalProblems({
        id: "bpc_default",
        features: {
          subscription_update: { enabled: true },
          subscription_cancel: { enabled: true, mode: "immediately" },
        },
        login_page: { enabled: true },
      }),
    ).toEqual([
      "customers can switch plans (turn plan switching off)",
      "cancellation mode is immediately (use at end of billing period)",
      "the portal login link is active (deactivate it)",
    ]);
  });
});

describe("stripe:setup output", () => {
  it("sends live values to Vercel Production only, never .env.local", () => {
    const live = envDestination("live").join("\n");
    expect(live).toMatch(/Vercel Production environment ONLY/);
    expect(live).toMatch(/Do not put them in \.env\.local/);
    expect(live).not.toMatch(/Add these to \.env\.local/);
  });

  it("sends test values to .env.local and Preview/Development", () => {
    expect(envDestination("test")).toEqual(["Add these to .env.local (and your Vercel Preview/Development environment):"]);
  });
});

/**
 * Runs the real script in a child process: from an empty directory (so no
 * .env.local is loaded) with only the given environment, with the `stripe`
 * package replaced by a stub that exits with code 97 as soon as a client is
 * constructed, and with outgoing connections disabled as a second guard.
 * Nothing can reach Stripe; exit 97 means the script got past its refusal
 * checks.
 */
describe("stripe:setup refuses before creating a Stripe client", () => {
  const SCRIPT = path.resolve(__dirname, "../scripts/stripe-setup.mts");
  const CLIENT_CREATED = 97;
  const stub = `data:text/javascript,${encodeURIComponent(
    `export default class Stripe { constructor() { console.error("stub: Stripe client created"); process.exit(${CLIENT_CREATED}); } }`,
  )}`;
  const hooks = `data:text/javascript,${encodeURIComponent(
    `import { registerHooks } from "node:module";
     import net from "node:net";
     net.Socket.prototype.connect = function () { throw new Error("network disabled in this test"); };
     registerHooks({
       resolve(specifier, context, next) {
         return specifier === "stripe" ? { url: ${JSON.stringify(stub)}, shortCircuit: true } : next(specifier, context);
       },
     });`,
  )}`;
  const cwd = mkdtempSync(path.join(tmpdir(), "stripe-setup-test-"));
  afterAll(() => rmSync(cwd, { recursive: true, force: true }));

  function run(key: string | null, args: string[] = []) {
    const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: process.env.PATH, NODE_NO_WARNINGS: "1" };
    if (key !== null) env.STRIPE_SECRET_KEY = key;
    const result = spawnSync(process.execPath, ["--import", hooks, SCRIPT, ...args], {
      cwd,
      env,
      encoding: "utf8",
      timeout: 20_000,
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  it("without a key", () => {
    const result = run(null);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/STRIPE_SECRET_KEY is not set/);
  });

  it.each(["pk_live_abc123", "sk_prod_abc123", "whsec_abc123", "sk_live_"])("with a key that isn't a secret key: %s", (key) => {
    const result = run(key);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/is not a Stripe secret or restricted key/);
  });

  it.each(["sk_live_abc123", "rk_live_abc123"])("with a live key (%s) unless --live is passed", (key) => {
    // `npm run stripe:setup --live` (without `--`) also lands here: npm swallows the flag.
    const result = run(key, ["--liv", "live"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Refusing to run with a live key/);
    expect(result.stderr).not.toMatch(/Stripe client created/);
    expect(result.stdout).not.toMatch(/LIVE/);
  });

  it("but goes on with a test key, or a live key and --live (the stub stops it there)", () => {
    for (const [key, args] of [["sk_test_abc123", []], ["rk_live_abc123", ["--live"]]] as const) {
      const result = run(key, [...args]);
      expect(result.stderr).toMatch(/stub: Stripe client created/);
      expect(result.status).toBe(CLIENT_CREATED);
    }
  });
});
