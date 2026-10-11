import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { FORBIDDEN_ANTHROPIC_ENV } from "@/lib/ops/config-status";

const root = join(__dirname, "..");
const example = readFileSync(join(root, ".env.example"), "utf8");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|mts)$/.test(name) ? [path] : [];
  });
}

/** Every environment variable name the app reads (process.env.X, env("X"), price env keys). */
function namesReadByTheApp(): Set<string> {
  const files = [
    ...["app", "lib", "components"].flatMap((dir) => sourceFiles(join(root, dir))),
    join(root, "proxy.ts"),
    join(root, "instrumentation.ts"),
    join(root, "next.config.ts"),
  ];
  const names = new Set<string>();
  const patterns = [
    /process\.env\.([A-Z][A-Z0-9_]*)/g,
    /process\.env\[["']([A-Z][A-Z0-9_]*)["']\]/g,
    /\benv\(["']([A-Z][A-Z0-9_]*)["']\)/g,
    /\bisSet\(["']([A-Z][A-Z0-9_]*)["']\)/g,
    /stripePriceEnvKey:\s*["']([A-Z][A-Z0-9_]*)["']/g,
  ];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const pattern of patterns) for (const match of source.matchAll(pattern)) names.add(match[1]);
  }
  return names;
}

/** Names assigned in the file (NAME=value lines). */
const assigned = new Map(
  example
    .split("\n")
    .map((line) => /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => [match[1], match[2]]),
);

describe(".env.example", () => {
  it("documents every environment variable the app reads", () => {
    const names = namesReadByTheApp();
    expect(names.size).toBeGreaterThan(15);
    const missing = [...names].filter((name) => !new RegExp(`\\b${name}\\b`).test(example));
    expect(missing).toEqual([]);
  });

  it("assigns every variable an operator sets, and none the platform sets", () => {
    for (const name of [
      "NEXT_PUBLIC_SUPABASE_URL",
      "NEXT_PUBLIC_SUPABASE_ANON_KEY",
      "NEXT_PUBLIC_APP_URL",
      "SUPABASE_SERVICE_ROLE_KEY",
      "STRIPE_SECRET_KEY",
      "STRIPE_WEBHOOK_SECRET",
      "STRIPE_CREATOR_PRICE_ID",
      "STRIPE_PRO_PRICE_ID",
      "STRIPE_STUDIO_PRICE_ID",
      "STRIPE_PORTAL_CONFIGURATION_ID",
      "STRIPE_EXPECTED_MODE",
      "ANTHROPIC_API_KEY",
      "AI_PROVIDER",
      "AI_MODEL",
      "CRON_SECRET",
      "RATE_LIMIT_SALT",
      "EXPECT_BILLING_LIVE",
      "REQUIRE_PUBLIC_APP_URL",
      "MEDIA_ENABLED",
      "MEDIA_SPEND_USER_DAILY_USD",
      "MEDIA_SPEND_USER_MONTHLY_USD",
      "MEDIA_SPEND_GLOBAL_DAILY_USD",
      "MEDIA_SPEND_GLOBAL_MONTHLY_USD",
      "GEMINI_API_KEY",
      "MEDIA_DEV_SIMULATED",
      "KLING_API_KEY",
      "KLING_WEBHOOK_SECRET",
      "KLING_RESULT_HOSTS",
      "KLING_CONCURRENCY",
      "KLING_COMMERCIAL_TERMS_CONFIRMED",
      "MEDIA_RETENTION_UNAPPROVED_DAYS",
      "MEDIA_RETENTION_APPROVED_DAYS",
    ]) {
      expect(assigned.has(name), name).toBe(true);
    }
    for (const name of ["NODE_ENV", "VERCEL_ENV", "NEXT_RUNTIME", ...FORBIDDEN_ANTHROPIC_ENV, "ALLOW_REMOTE_INTEGRATION"]) {
      expect(assigned.has(name), `${name} must not be assigned`).toBe(false);
      expect(example).toContain(name);
    }
  });

  it("contains no secret values", () => {
    for (const name of [
      "SUPABASE_SERVICE_ROLE_KEY",
      "STRIPE_SECRET_KEY",
      "STRIPE_WEBHOOK_SECRET",
      "ANTHROPIC_API_KEY",
      "CRON_SECRET",
      "RATE_LIMIT_SALT",
      "GEMINI_API_KEY",
      "KLING_API_KEY",
      "KLING_WEBHOOK_SECRET",
    ]) {
      expect(assigned.get(name), name).toBe("");
    }
    expect(example).not.toMatch(/(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{4,}|whsec_[A-Za-z0-9]{4,}|sk-ant-[A-Za-z0-9_-]{4,}|eyJ[A-Za-z0-9_-]{10,}/);
    // Google API keys (Gemini).
    expect(example).not.toMatch(/AIza[0-9A-Za-z_-]{10,}/);
  });

  it("defaults to safe local values", () => {
    expect(assigned.get("NEXT_PUBLIC_APP_URL")).toBe("http://localhost:3000");
    expect(assigned.get("STRIPE_EXPECTED_MODE")).toBe("test");
  });

  it("leaves the paid image provider and the local simulator off", () => {
    expect(assigned.get("GEMINI_API_KEY")).toBe("");
    // Development only; must stay unset in every deployment.
    expect(assigned.get("MEDIA_DEV_SIMULATED")).toBe("");
    const simulatorDocs = example.slice(example.indexOf("MEDIA_DEV_SIMULATED=") - 900, example.indexOf("MEDIA_DEV_SIMULATED="));
    for (const condition of ["NODE_ENV=development", "VERCEL_ENV", "NEXT_PUBLIC_SUPABASE_URL", "loopback", "UNSET"]) {
      expect(simulatorDocs, condition).toContain(condition);
    }
  });

  it("leaves Kling off: no key, no result hosts, no callback secret, terms not confirmed", () => {
    for (const name of ["KLING_API_KEY", "KLING_WEBHOOK_SECRET", "KLING_RESULT_HOSTS", "KLING_CONCURRENCY", "KLING_COMMERCIAL_TERMS_CONFIRMED"]) {
      expect(assigned.get(name), name).toBe("");
    }
    // The terms flag's strict value and what it gates are documented next to it.
    const termsDocs = example.slice(example.indexOf("KLING_COMMERCIAL_TERMS_CONFIRMED=") - 700, example.indexOf("KLING_COMMERCIAL_TERMS_CONFIRMED="));
    for (const words of ['Exactly "true"', "in writing", "video_tester"]) expect(termsDocs, words).toContain(words);
    const hostsDocs = example.slice(example.indexOf("KLING_RESULT_HOSTS=") - 600, example.indexOf("KLING_RESULT_HOSTS="));
    expect(hostsDocs).toContain("NOT wired in");
  });

  it("leaves media off and its spending caps unset (media fails closed without them)", () => {
    expect(assigned.get("MEDIA_ENABLED")).toBe("false");
    for (const name of [
      "MEDIA_SPEND_USER_DAILY_USD",
      "MEDIA_SPEND_USER_MONTHLY_USD",
      "MEDIA_SPEND_GLOBAL_DAILY_USD",
      "MEDIA_SPEND_GLOBAL_MONTHLY_USD",
    ]) {
      expect(assigned.get(name), name).toBe("");
    }
  });

  it("leaves media retention off: both rules empty, documented as the Product Owner's decision", () => {
    for (const name of ["MEDIA_RETENTION_UNAPPROVED_DAYS", "MEDIA_RETENTION_APPROVED_DAYS"]) expect(assigned.get(name), name).toBe("");
    const docs = example.slice(example.indexOf("MEDIA_RETENTION_UNAPPROVED_DAYS=") - 900, example.indexOf("MEDIA_RETENTION_UNAPPROVED_DAYS="));
    for (const words of ["Product Owner", "OFF by default", "7–3650", "can't be undone", "invalid_retention_days"]) {
      expect(docs, words).toContain(words);
    }
  });
});
