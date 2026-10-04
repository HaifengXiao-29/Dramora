import { beforeEach, describe, expect, it, vi } from "vitest";

// The real redactText (instrumentation reuses the logger's redaction), a mocked logger.
vi.mock("@/lib/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/logger")>()),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { onRequestError } from "@/instrumentation";
import { logger } from "@/lib/logger";

const request = {
  path: "/dashboard/stories/5c3a1b2d-7e8f-4a9b-8c1d-2e3f4a5b6c7d?email=someone@example.com",
  method: "POST",
  headers: {
    cookie: "sb-access-token=secret-session",
    authorization: "Bearer secret-token",
    "user-agent": "Mozilla/5.0 Secret Browser",
    "x-forwarded-for": "203.0.113.9",
  },
};

const context = {
  routerKind: "App Router" as const,
  routePath: "/dashboard/stories/[storyId]",
  routeType: "action" as const,
  renderSource: "react-server-components" as const,
  revalidateReason: undefined,
};

function loggedLine() {
  expect(logger.error).toHaveBeenCalledTimes(1);
  const [event, fields] = vi.mocked(logger.error).mock.calls[0];
  return { event, fields: fields as Record<string, unknown>, json: JSON.stringify(fields) };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("onRequestError", () => {
  it("logs one structured line with the route, method, type and digest", async () => {
    const error = Object.assign(new Error("Database said no"), { digest: "1234567890" });
    await onRequestError(error, request, context);

    const { event, fields } = loggedLine();
    expect(event).toBe("request.error");
    expect(fields).toEqual({
      route: "/dashboard/stories/[storyId]",
      routeType: "action",
      routerKind: "App Router",
      renderSource: "react-server-components",
      method: "POST",
      digest: "1234567890",
      errorName: "Error",
      errorMessage: "Database said no",
    });
  });

  it("never logs the request path, query, headers, cookies or stack trace", async () => {
    const error = new Error("failed for someone@example.com while saving");
    await onRequestError(error, request, context);

    const { json, fields } = loggedLine();
    for (const secret of [
      "secret-session",
      "secret-token",
      "Secret Browser",
      "203.0.113.9",
      "someone@example.com",
      "5c3a1b2d-7e8f",
      "?email",
    ]) {
      expect(json).not.toContain(secret);
    }
    expect(json).not.toContain(error.stack!.split("\n")[1].trim());
    expect(fields.errorMessage).toBe("failed for [email] while saving");
  });

  it("redacts key-like secrets an error message echoes back", async () => {
    await onRequestError(new Error("Invalid API Key provided: sk_live_51Habcdef and whsec_abc123"), request, context);
    const { fields, json } = loggedLine();
    expect(json).not.toContain("sk_live_51Habcdef");
    expect(json).not.toContain("whsec_abc123");
    expect(fields.errorMessage).toBe("Invalid API Key provided: [redacted] and [redacted]");
  });

  it("truncates long messages", async () => {
    await onRequestError(new Error("x".repeat(5000)), request, context);
    expect((loggedLine().fields.errorMessage as string).length).toBe(300);
  });

  it("handles non-Error values", async () => {
    await onRequestError("plain failure", request, context);
    expect(loggedLine().fields).toMatchObject({ errorName: "string", errorMessage: "plain failure" });

    vi.clearAllMocks();
    await onRequestError({ secret: "value" }, request, context);
    const { fields, json } = loggedLine();
    expect(fields).toMatchObject({ errorName: "object", errorMessage: "" });
    expect(json).not.toContain("value");
  });

  it("never throws", async () => {
    vi.mocked(logger.error).mockImplementationOnce(() => {
      throw new Error("log drain down");
    });
    expect(() => onRequestError(new Error("x"), request, context)).not.toThrow();
  });
});
