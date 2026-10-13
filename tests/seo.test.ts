import { afterEach, describe, expect, it, vi } from "vitest";

import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import type { PublicPricing } from "@/lib/billing/public-pricing";
import { PLANS } from "@/lib/config/plans";
import { PRIVATE_PATH_PREFIXES, buildHomeJsonLd, getSiteUrl, serializeJsonLd } from "@/lib/seo";

afterEach(() => vi.unstubAllEnvs());

const pricing = (purchasable: string[]): PublicPricing => ({
  billingLive: purchasable.length > 0,
  plans: PLANS.map((plan) => ({
    id: plan.id,
    name: plan.name,
    description: plan.description,
    priceLabel: "",
    allowanceLabel: "",
    purchasable: purchasable.includes(plan.id),
  })),
});

describe("robots and sitemap", () => {
  it("keeps the app, auth, billing returns and API out of crawlers", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.com");
    const rules = robots().rules;
    const disallowed = (Array.isArray(rules) ? rules[0] : rules).disallow;
    for (const prefix of ["/dashboard", "/billing/", "/api/", "/auth/"]) expect(disallowed).toContain(prefix);
    expect(robots().sitemap).toBe("https://example.com/sitemap.xml");
  });

  it("lists only public pages", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.com");
    const urls = sitemap().map((entry) => entry.url);
    expect(urls).toEqual([
      "https://example.com",
      "https://example.com/tools",
      "https://example.com/tools/drama-analyzer",
      "https://example.com/tools/story-generator",
      "https://example.com/tools/episode-generator",
      // The same pages in Chinese (R-14).
      "https://example.com/zh",
      "https://example.com/zh/tools",
      "https://example.com/zh/tools/drama-analyzer",
      "https://example.com/zh/tools/story-generator",
      "https://example.com/zh/tools/episode-generator",
    ]);
    for (const url of urls) {
      for (const prefix of [...PRIVATE_PATH_PREFIXES, "/login", "/signup"]) expect(url).not.toContain(prefix);
    }
  });
});

describe("home JSON-LD", () => {
  it("offers only the Free plan while paid plans can't be bought", () => {
    const data = buildHomeJsonLd(pricing([]), "https://example.com");
    const app = data["@graph"].find((node) => node["@type"] === "SoftwareApplication") as { offers: { name: string }[] };
    expect(app.offers.map((offer) => offer.name)).toEqual(["Free"]);
  });

  it("adds purchasable paid plans with monthly price specifications", () => {
    const data = buildHomeJsonLd(pricing(["creator", "pro"]), "https://example.com");
    const app = data["@graph"].find((node) => node["@type"] === "SoftwareApplication") as {
      offers: { name: string; price: string; priceSpecification?: { billingDuration: string } }[];
    };
    expect(app.offers.map((offer) => offer.name)).toEqual(["Free", "Creator", "Pro"]);
    const creator = app.offers.find((offer) => offer.name === "Creator")!;
    expect(creator.price).toBe(String(PLANS.find((plan) => plan.id === "creator")!.monthlyPriceUsd));
    expect(creator.priceSpecification?.billingDuration).toBe("P1M");
  });

  it("never claims ratings, reviews or feature lists", () => {
    const json = JSON.stringify(buildHomeJsonLd(pricing(["creator", "pro", "studio"]), "https://example.com"));
    for (const key of ["aggregateRating", "review", "featureList"]) expect(json).not.toContain(key);
  });

  it("escapes < so a value can't close the script tag", () => {
    expect(serializeJsonLd({ name: "</script><script>alert(1)</script>" })).not.toContain("<");
  });
});

describe("getSiteUrl", () => {
  it("uses the configured public URL", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.com/");
    expect(getSiteUrl()).toBe("https://example.com");
  });

  it("refuses a localhost URL in production", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    vi.stubEnv("VERCEL_ENV", "production");
    expect(() => getSiteUrl()).toThrow(/NEXT_PUBLIC_APP_URL/);
  });

  it.each(["http://[::1]:3000", "http://app.localhost", "http://shortdrama.example.com", "https://10.0.0.1"])(
    "refuses a non-public or non-https URL (%s) in production",
    (url) => {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", url);
      vi.stubEnv("VERCEL_ENV", "production");
      expect(() => getSiteUrl()).toThrow(/NEXT_PUBLIC_APP_URL/);
    },
  );

  it("accepts a public https URL in production", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://shortdrama.ai");
    vi.stubEnv("VERCEL_ENV", "production");
    expect(getSiteUrl()).toBe("https://shortdrama.ai");
  });

  it.each(["https://shortdrama.ai?", "https://shortdrama.ai#", "https://localhost.", "https://shortdrama.ai."])(
    "refuses a non-canonical URL (%s) in production",
    (url) => {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", url);
      vi.stubEnv("VERCEL_ENV", "production");
      expect(() => getSiteUrl()).toThrow(/NEXT_PUBLIC_APP_URL/);
    },
  );

  it.each(["1", "true", " TRUE ", "yes", "ture"])(
    "enforces a public URL outside Vercel production with REQUIRE_PUBLIC_APP_URL=%j (typos fail closed)",
    (value) => {
      vi.stubEnv("VERCEL_ENV", "");
      vi.stubEnv("REQUIRE_PUBLIC_APP_URL", value);
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      expect(() => getSiteUrl()).toThrow(/NEXT_PUBLIC_APP_URL/);
    },
  );

  it.each(["0", "false", "FALSE", ""])("allows the localhost fallback with REQUIRE_PUBLIC_APP_URL=%j", (value) => {
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("REQUIRE_PUBLIC_APP_URL", value);
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    expect(getSiteUrl()).toBe("http://localhost:3000");
  });
});
