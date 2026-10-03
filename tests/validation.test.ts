import { describe, expect, it } from "vitest";

import { loginSchema, signupSchema } from "@/lib/validation/auth";
import { updateProfileSchema } from "@/lib/validation/profile";
import {
  createProjectSchema,
  projectIdSchema,
  updateProjectSchema,
} from "@/lib/validation/project";

describe("auth schemas", () => {
  it("normalizes email and accepts valid login input", () => {
    const result = loginSchema.parse({ email: "  Creator@Example.COM ", password: "x" });
    expect(result.email).toBe("creator@example.com");
  });

  it("rejects invalid email and empty password on login", () => {
    const result = loginSchema.safeParse({ email: "not-an-email", password: "" });
    expect(result.success).toBe(false);
    const fields = result.error?.issues.map((issue) => issue.path[0]);
    expect(fields).toEqual(expect.arrayContaining(["email", "password"]));
  });

  it("enforces password length on signup", () => {
    expect(signupSchema.safeParse({ email: "a@b.co", password: "short" }).success).toBe(false);
    expect(signupSchema.safeParse({ email: "a@b.co", password: "x".repeat(73) }).success).toBe(false);
    expect(signupSchema.safeParse({ email: "a@b.co", password: "long-enough" }).success).toBe(true);
  });
});

describe("createProjectSchema", () => {
  it("trims the name and converts blank optional fields to null", () => {
    const result = createProjectSchema.parse({
      name: "  My Revenge Drama  ",
      description: "   ",
      genre: "",
    });
    expect(result).toEqual({ name: "My Revenge Drama", description: null, genre: null });
  });

  it("treats missing optional fields as null", () => {
    expect(createProjectSchema.parse({ name: "Drama" })).toEqual({
      name: "Drama",
      description: null,
      genre: null,
    });
  });

  it("accepts a known genre", () => {
    expect(createProjectSchema.parse({ name: "Drama", genre: "sci_fi" }).genre).toBe("sci_fi");
  });

  it.each([
    [{ name: "" }, "name"],
    [{ name: "   " }, "name"],
    [{ name: "x".repeat(101) }, "name"],
    [{ name: "Drama", description: "x".repeat(2001) }, "description"],
    [{ name: "Drama", genre: "western" }, "genre"],
  ])("rejects invalid input %#", (input, field) => {
    const result = createProjectSchema.safeParse(input);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path[0]).toBe(field);
  });

  it("ignores unknown fields such as user_id", () => {
    const result = createProjectSchema.parse({
      name: "Drama",
      user_id: "someone-else",
    });
    expect(result).not.toHaveProperty("user_id");
  });
});

describe("updateProjectSchema", () => {
  it("requires a valid status", () => {
    expect(updateProjectSchema.safeParse({ name: "Drama", status: "in_progress" }).success).toBe(true);
    expect(updateProjectSchema.safeParse({ name: "Drama", status: "published" }).success).toBe(false);
    expect(updateProjectSchema.safeParse({ name: "Drama" }).success).toBe(false);
  });
});

describe("projectIdSchema", () => {
  it("accepts UUIDs and rejects anything else", () => {
    expect(projectIdSchema.safeParse("3f2b8c1e-9a4d-4e8f-b6a2-1c3d5e7f9a0b").success).toBe(true);
    expect(projectIdSchema.safeParse("not-a-uuid").success).toBe(false);
    expect(projectIdSchema.safeParse("1; drop table projects").success).toBe(false);
  });
});

describe("updateProfileSchema", () => {
  it("trims the display name", () => {
    expect(updateProfileSchema.parse({ displayName: "  Avery  " })).toEqual({ displayName: "Avery" });
  });

  it("treats a blank name as cleared", () => {
    expect(updateProfileSchema.parse({ displayName: "   " })).toEqual({ displayName: null });
  });

  it("rejects names that are too long or contain control characters", () => {
    expect(updateProfileSchema.safeParse({ displayName: "x".repeat(101) }).success).toBe(false);
    expect(updateProfileSchema.safeParse({ displayName: "Ave\u0000ry" }).success).toBe(false);
  });

  it("ignores attempts to set other profile fields", () => {
    const result = updateProfileSchema.parse({ displayName: "Avery", email: "x@y.z", id: "abc" });
    expect(result).toEqual({ displayName: "Avery" });
  });
});
