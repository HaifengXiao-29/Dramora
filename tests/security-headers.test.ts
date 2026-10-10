import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { parseRequirePublicAppUrl } from "@/lib/env";
import nextConfig from "@/next.config";

type Header = { key: string; value: string };

async function headersFor(env: Record<string, string>): Promise<Map<string, string>> {
  // Hermetic: the deployment variables the exception depends on are unset unless a test sets them.
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("REQUIRE_PUBLIC_APP_URL", "");
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const rules = await nextConfig.headers!();
  expect(rules).toHaveLength(1);
  expect(rules[0].source).toBe("/:path*");
  return new Map((rules[0].headers as Header[]).map(({ key, value }) => [key, value]));
}

/** CSP directives by name → their source lists. */
function directives(csp: string): Map<string, string[]> {
  return new Map(
    csp.split(";").map((part) => {
      const [name, ...values] = part.trim().split(/\s+/);
      return [name, values];
    }),
  );
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("security headers (next.config.ts)", () => {
  it("sends a strict CSP, HSTS and the baseline headers in production", async () => {
    const headers = await headersFor({ NODE_ENV: "production", NEXT_PUBLIC_APP_URL: "https://www.dramora-prod.com" });

    expect(headers.get("Strict-Transport-Security")).toBe("max-age=63072000; includeSubDomains");
    expect(headers.get("X-Frame-Options")).toBe("DENY");
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(headers.get("Permissions-Policy")).toBe("camera=(), microphone=(), geolocation=()");
    expect(nextConfig.poweredByHeader).toBe(false);

    const csp = directives(headers.get("Content-Security-Policy")!);
    expect(Object.fromEntries(csp)).toEqual({
      "default-src": ["'self'"],
      "script-src": ["'self'", "'unsafe-inline'"],
      "style-src": ["'self'", "'unsafe-inline'"],
      "img-src": ["'self'", "data:", "blob:"],
      "font-src": ["'self'", "data:"],
      "connect-src": ["'self'"],
      "object-src": ["'none'"],
      "base-uri": ["'self'"],
      "form-action": ["'self'", "https://checkout.stripe.com", "https://billing.stripe.com", "https://invoice.stripe.com"],
      "frame-ancestors": ["'none'"],
      "upgrade-insecure-requests": [],
    });
  });

  it("never preloads HSTS and never allows eval in production", async () => {
    const headers = await headersFor({ NODE_ENV: "production", NEXT_PUBLIC_APP_URL: "" });
    expect(headers.get("Strict-Transport-Security")).not.toContain("preload");
    expect(headers.get("Content-Security-Policy")).not.toContain("unsafe-eval");
    // An unset app URL is not a local build: production stays https-only.
    expect(headers.get("Content-Security-Policy")).toContain("upgrade-insecure-requests");
  });

  it("allows eval for React's dev tooling but sends no HSTS in development", async () => {
    const headers = await headersFor({ NODE_ENV: "development", NEXT_PUBLIC_APP_URL: "http://localhost:3000" });
    const csp = directives(headers.get("Content-Security-Policy")!);
    expect(csp.get("script-src")).toEqual(["'self'", "'unsafe-inline'", "'unsafe-eval'"]);
    expect(csp.has("upgrade-insecure-requests")).toBe(false);
    expect(headers.has("Strict-Transport-Security")).toBe(false);
    expect(csp.get("frame-ancestors")).toEqual(["'none'"]);
  });

  it("keeps a plain-http loopback production build (next start on localhost) usable", async () => {
    for (const appUrl of ["http://localhost:3000", "http://127.0.0.1:3000", "http://app.localhost:3000"]) {
      const headers = await headersFor({ NODE_ENV: "production", NEXT_PUBLIC_APP_URL: appUrl });
      expect(headers.has("Strict-Transport-Security")).toBe(false);
      expect(headers.get("Content-Security-Policy")).not.toContain("upgrade-insecure-requests");
      expect(headers.get("Content-Security-Policy")).not.toContain("unsafe-eval");
    }
    // Plain http on a real host is not exempt.
    const headers = await headersFor({ NODE_ENV: "production", NEXT_PUBLIC_APP_URL: "http://dramora-prod.com" });
    expect(headers.has("Strict-Transport-Security")).toBe(true);
  });

  it("keeps the loopback exception for local builds with Vercel's development env (vercel env pull)", async () => {
    const headers = await headersFor({
      NODE_ENV: "production",
      VERCEL_ENV: "development",
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
    });
    expect(headers.has("Strict-Transport-Security")).toBe(false);
  });

  it("never exempts a public deployment from HSTS, whatever its app URL says", async () => {
    const loopbackUrls = ["http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000", "http://app.localhost"];
    const publicDeployments: Record<string, string>[] = [
      { VERCEL_ENV: "production" },
      { VERCEL_ENV: "preview" },
      { REQUIRE_PUBLIC_APP_URL: "1" },
    ];
    for (const deployment of publicDeployments) {
      for (const appUrl of loopbackUrls) {
        const label = `${JSON.stringify(deployment)} ${appUrl}`;
        const headers = await headersFor({ NODE_ENV: "production", NEXT_PUBLIC_APP_URL: appUrl, ...deployment });
        expect(headers.get("Strict-Transport-Security"), label).toBe("max-age=63072000; includeSubDomains");
        expect(directives(headers.get("Content-Security-Policy")!).has("upgrade-insecure-requests"), label).toBe(true);
        vi.unstubAllEnvs();
      }
    }
  });

  it.each([
    ["1", true],
    ["true", true],
    [" TRUE ", true],
    // An unrecognised value turns the guard on (fails closed), as in lib/seo.ts and billing.
    ["yes", true],
    ["ture", true],
    ["0", false],
    ["false", false],
    [" False ", false],
    ["", false],
  ])("parses REQUIRE_PUBLIC_APP_URL=%j exactly like lib/env.ts (public deployment: %s)", async (value, on) => {
    expect(parseRequirePublicAppUrl(value)).toBe(on);
    const headers = await headersFor({
      NODE_ENV: "production",
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      REQUIRE_PUBLIC_APP_URL: value,
    });
    expect(headers.has("Strict-Transport-Security")).toBe(on);
    expect(directives(headers.get("Content-Security-Policy")!).has("upgrade-insecure-requests")).toBe(on);
  });
});

describe("what the CSP assumes about the code", () => {
  const root = join(__dirname, "..");
  function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return sourceFiles(path);
      return /\.(ts|tsx)$/.test(name) ? [path] : [];
    });
  }
  const files = ["app", "components", "lib"].flatMap((dir) => sourceFiles(join(root, dir)));

  it("has no browser Supabase client in use (connect-src allows only 'self')", () => {
    const users = files.filter((file) => /from\s+["']@\/lib\/supabase\/client["']/.test(readFileSync(file, "utf8")));
    expect(users.map((file) => relative(root, file))).toEqual([]);
  });

  it("loads no third-party scripts or frames (script-src/default-src allow only 'self')", () => {
    const offenders = files.filter((file) => {
      const source = readFileSync(file, "utf8");
      return /from\s+["']next\/script["']/.test(source) || /<iframe[\s>]/.test(source) || /<script[^>]*\ssrc=/.test(source);
    });
    expect(offenders.map((file) => relative(root, file))).toEqual([]);
  });
});
