import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ trackPageView: vi.fn() }));

vi.mock("@/lib/analytics", () => ({ trackPageView: mocks.trackPageView }));

import * as route from "@/app/api/analytics/route";

const URL = "http://localhost:3000/api/analytics";

function post(body: BodyInit | null, headers: Record<string, string> = {}) {
  return new Request(URL, {
    method: "POST",
    body,
    headers: { "Content-Type": "application/json", Cookie: "sb-access-token=secret-session", ...headers },
  });
}

async function expectSilent204(response: Response) {
  expect(response.status).toBe(204);
  expect(await response.text()).toBe("");
  expect(response.headers.get("set-cookie")).toBeNull();
  expect(response.headers.get("cache-control")).toBe("no-store");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.trackPageView.mockResolvedValue(undefined);
});

describe("POST /api/analytics", () => {
  it("exposes only POST", () => {
    expect(Object.keys(route).filter((key) => key !== "default")).toEqual(["POST"]);
  });

  it("counts the path and returns an empty 204 without cookies", async () => {
    await expectSilent204(await route.POST(post(JSON.stringify({ path: "/tools/drama-analyzer" }))));
    expect(mocks.trackPageView).toHaveBeenCalledWith("/tools/drama-analyzer");
  });

  it("forwards only the path (the exact allow-list is enforced by trackPageView)", async () => {
    await route.POST(post(JSON.stringify({ path: "/dashboard", email: "someone@example.com", userId: "x" })));
    expect(mocks.trackPageView).toHaveBeenCalledWith("/dashboard");
    expect(mocks.trackPageView).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["invalid JSON", "{nope"],
    ["a non-string path", JSON.stringify({ path: 42 })],
    ["no path", JSON.stringify({})],
    ["a JSON array", JSON.stringify(["/"])],
    ["an empty body", ""],
  ])("returns the same 204 for %s without counting", async (_label, body) => {
    await expectSilent204(await route.POST(post(body)));
    expect(mocks.trackPageView).not.toHaveBeenCalled();
  });

  it("refuses bodies over the size limit (declared or streamed)", async () => {
    const big = JSON.stringify({ path: "/", padding: "x".repeat(2000) });
    await expectSilent204(await route.POST(post(big)));

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 10; i += 1) controller.enqueue(new TextEncoder().encode("x".repeat(100)));
        controller.close();
      },
    });
    const streamed = new Request(URL, { method: "POST", body: stream, duplex: "half" } as RequestInit);
    await expectSilent204(await route.POST(streamed));
    expect(mocks.trackPageView).not.toHaveBeenCalled();
  });

  it("ignores cross-site requests", async () => {
    await expectSilent204(await route.POST(post(JSON.stringify({ path: "/" }), { "Sec-Fetch-Site": "cross-site" })));
    expect(mocks.trackPageView).not.toHaveBeenCalled();

    await route.POST(post(JSON.stringify({ path: "/" }), { "Sec-Fetch-Site": "same-origin" }));
    expect(mocks.trackPageView).toHaveBeenCalledWith("/");
  });

  it("still returns 204 when counting fails", async () => {
    mocks.trackPageView.mockRejectedValue(new Error("boom"));
    await expectSilent204(await route.POST(post(JSON.stringify({ path: "/" }))));
  });

  it("reads no cookies, IP addresses or user agents", () => {
    const source = readFileSync(new globalThis.URL("../app/api/analytics/route.ts", import.meta.url), "utf8");
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const forbidden of ["cookies", "next/headers", "user-agent", "x-forwarded-for", "x-real-ip", "request.ip", "geo"]) {
      expect(code.toLowerCase()).not.toContain(forbidden);
    }
  });
});
