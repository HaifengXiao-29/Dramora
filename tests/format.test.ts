import { describe, expect, it } from "vitest";

import { formatDate, formatRelativeDate } from "@/lib/format";

const now = new Date("2026-10-02T12:00:00Z");
const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString();

describe("formatRelativeDate", () => {
  it.each([
    [10, "just now"],
    [60, "1 minute ago"],
    [5 * 60, "5 minutes ago"],
    [2 * 3600, "2 hours ago"],
    [26 * 3600, "yesterday"],
    [3 * 86400, "3 days ago"],
  ])("formats %i seconds ago as %s", (seconds, expected) => {
    expect(formatRelativeDate(ago(seconds), now)).toBe(expected);
  });

  it("falls back to an absolute date after a week", () => {
    expect(formatRelativeDate("2026-09-01T08:00:00Z", now)).toBe("Sep 1, 2026");
  });

  it("uses an absolute date for future timestamps (clock skew)", () => {
    expect(formatRelativeDate("2026-10-03T12:00:00Z", now)).toBe(formatDate("2026-10-03T12:00:00Z"));
  });
});
