import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import HomePage from "@/app/(site)/(shell)/page";
import ToolPage from "@/app/(site)/(shell)/tools/[slug]/page";
import ToolsPage from "@/app/(site)/(shell)/tools/page";
import NotFound, { metadata as notFoundMetadata } from "@/app/(site)/not-found";
import { getPublicPricing } from "@/lib/billing/public-pricing";
import { PUBLISHED_TOOLS, TOOLS_INDEX_PATH, toolPath, type ToolContent } from "@/lib/content/tools";
import { buildPlanOffers, buildToolJsonLd, buildToolsIndexJsonLd } from "@/lib/seo";

/*
 * The public pages' markup (server-rendered without the site shell): one h1,
 * no skipped heading levels, valid JSON-LD that matches what the page shows,
 * and links between the tool pages.
 */

const SITE = "https://example.com";

beforeEach(() => vi.stubEnv("NEXT_PUBLIC_APP_URL", SITE));
afterEach(() => vi.unstubAllEnvs());

async function renderToolPage(slug: string): Promise<string> {
  const element = await ToolPage({ params: Promise.resolve({ slug }), searchParams: Promise.resolve({}) } as never);
  return renderToStaticMarkup(element as ReactElement);
}

const renderToolsPage = () => renderToStaticMarkup(createElement(ToolsPage));
const renderHomePage = () => renderToStaticMarkup(createElement(HomePage));

type JsonLdNode = Record<string, unknown> & { "@type": string; "@id"?: string };
type JsonLdDocument = { "@context": string; "@graph": JsonLdNode[] };

function jsonLdOf(html: string): JsonLdDocument[] {
  return [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(
    (match) => JSON.parse(match[1]) as JsonLdDocument,
  );
}

/** Decodes the entities React escapes in text, so visible copy can be compared with JSON-LD values. */
function text(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ");
}

function expectHeadingOutline(html: string) {
  const levels = [...html.matchAll(/<h([1-6])[\s>]/g)].map((match) => Number(match[1]));
  expect(levels[0]).toBe(1);
  expect(levels.filter((level) => level === 1)).toHaveLength(1);
  levels.forEach((level, index) => {
    if (index > 0) expect(level, `h${levels[index - 1]} → h${level}`).toBeLessThanOrEqual(levels[index - 1] + 1);
  });
}

function expectValidGraph(doc: JsonLdDocument) {
  expect(doc["@context"]).toBe("https://schema.org");
  expect(Array.isArray(doc["@graph"])).toBe(true);
  const ids = doc["@graph"].map((node) => node["@id"]).filter(Boolean);
  expect(new Set(ids).size).toBe(ids.length);
  for (const node of doc["@graph"]) {
    expect(typeof node["@type"]).toBe("string");
    expect(node["@type"]).toMatch(/^[A-Z][A-Za-z]+$/);
  }
  const json = JSON.stringify(doc);
  for (const key of ["aggregateRating", "review", "featureList"]) expect(json).not.toContain(`"${key}"`);
}

const node = (doc: JsonLdDocument, type: string) => doc["@graph"].find((item) => item["@type"] === type);

describe.each(PUBLISHED_TOOLS.map((tool) => [tool.slug, tool] as const))("tool page %s", (slug, tool: ToolContent) => {
  it("has one h1 naming the tool, and no skipped heading levels", async () => {
    const html = await renderToolPage(slug);
    expectHeadingOutline(html);
    // Its text as a screen reader reads it (the sr-only colon joins the two lines).
    const h1 = /<h1[\s\S]*?<\/h1>/.exec(html)![0].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    expect(h1).toBe(`AI ${tool.name}: ${tool.headline}`);
  });

  it("shows its inputs, outputs, steps, costs, limits and FAQ", async () => {
    const visible = text(await renderToolPage(slug));
    for (const item of [...tool.bring, ...tool.get, ...tool.limits, tool.costNote]) expect(visible).toContain(item);
    for (const step of tool.steps) expect(visible).toContain(step.detail);
    for (const cost of tool.costs) expect(visible).toContain(cost.operation);
    for (const faq of tool.faqs) {
      expect(visible).toContain(faq.question);
      expect(visible).toContain(faq.answer);
    }
  });

  it("emits valid JSON-LD: breadcrumbs, the tool as a SoftwareApplication and its FAQ word for word", async () => {
    const docs = jsonLdOf(await renderToolPage(slug));
    expect(docs).toEqual([buildToolJsonLd(tool, getPublicPricing(), SITE)]);
    const [doc] = docs;
    expectValidGraph(doc);

    const crumbs = node(doc, "BreadcrumbList")!.itemListElement as { position: number; name: string; item: string }[];
    expect(crumbs).toEqual([
      { "@type": "ListItem", position: 1, name: "Home", item: SITE },
      { "@type": "ListItem", position: 2, name: "Tools", item: `${SITE}${TOOLS_INDEX_PATH}` },
      { "@type": "ListItem", position: 3, name: tool.name, item: `${SITE}${toolPath(slug)}` },
    ]);

    const app = node(doc, "SoftwareApplication")!;
    expect(app.url).toBe(`${SITE}${toolPath(slug)}`);
    expect(app.description).toBe(tool.seoDescription);
    expect(app.isPartOf).toEqual({ "@id": `${SITE}/#app` });
    expect(app.offers).toEqual(buildPlanOffers(getPublicPricing(), SITE));

    const faq = node(doc, "FAQPage")!.mainEntity as { "@type": string; name: string; acceptedAnswer: { "@type": string; text: string } }[];
    expect(faq).toEqual(
      tool.faqs.map((item) => ({
        "@type": "Question",
        name: item.question,
        acceptedAnswer: { "@type": "Answer", text: item.answer },
      })),
    );
  });

  it("links to its related tools, the tools index and signup", async () => {
    const html = await renderToolPage(slug);
    for (const related of tool.related) expect(html).toContain(`href="${toolPath(related)}"`);
    expect(html).toContain(`href="${TOOLS_INDEX_PATH}"`);
    expect(html).toContain('href="/signup"');
    expect(html).toContain(`href="${tool.appHref}"`);
  });
});

describe("tools index", () => {
  it("has one h1, no skipped heading levels and a link to every published tool", () => {
    const html = renderToolsPage();
    expectHeadingOutline(html);
    for (const tool of PUBLISHED_TOOLS) expect(html).toContain(`href="${toolPath(tool.slug)}"`);
  });

  it("emits valid JSON-LD listing the published tools", () => {
    const docs = jsonLdOf(renderToolsPage());
    expect(docs).toEqual([buildToolsIndexJsonLd(PUBLISHED_TOOLS, SITE)]);
    expectValidGraph(docs[0]);
    const list = node(docs[0], "ItemList")!.itemListElement as { position: number; url: string; name: string }[];
    expect(list.map((item) => [item.position, item.url, item.name])).toEqual(
      PUBLISHED_TOOLS.map((tool, index) => [index + 1, `${SITE}${toolPath(tool.slug)}`, tool.name]),
    );
  });
});

describe("404 page", () => {
  it("is what an unknown tool slug renders", async () => {
    const error = await renderToolPage("no-such-tool").catch((thrown: unknown) => thrown);
    expect((error as { digest?: string }).digest).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
  });

  it("shows the title and message its metadata uses, with one h1 and no structured data", () => {
    const html = renderToStaticMarkup(createElement(NotFound));
    expectHeadingOutline(html);
    const h1 = /<h1[\s\S]*?<\/h1>/.exec(html)![0].replace(/<[^>]+>/g, "").trim();
    expect(h1).toBe(notFoundMetadata.title);
    expect(text(html)).toContain(String(notFoundMetadata.description));
    expect(html).toContain('href="/"');
    expect(jsonLdOf(html)).toEqual([]);
  });
});

describe("home page", () => {
  it("keeps one h1 and links each tool section to its page", () => {
    const html = renderHomePage();
    expectHeadingOutline(html);
    for (const tool of PUBLISHED_TOOLS) expect(html).toContain(`href="${toolPath(tool.slug)}"`);
  });

  it("emits valid, parseable JSON-LD with the product as a SoftwareApplication", () => {
    const docs = jsonLdOf(renderHomePage());
    expect(docs).toHaveLength(1);
    expectValidGraph(docs[0]);
    expect(node(docs[0], "SoftwareApplication")?.["@id"]).toBe(`${SITE}/#app`);
    expect(node(docs[0], "WebSite")?.url).toBe(SITE);
  });
});
