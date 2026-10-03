import { z } from "zod";

import { signupSchema } from "@/lib/validation/auth";

/**
 * Password reset forms. The email and the new password follow exactly the
 * same rules as signup (lib/validation/auth.ts), so a reset can never set a
 * password that signup would refuse.
 */

export const forgotPasswordSchema = z.object({
  email: signupSchema.shape.email,
});

export const resetPasswordSchema = z
  .object({
    password: signupSchema.shape.password,
    confirmPassword: z
      .string({ error: "Confirm your new password." })
      .min(1, "Confirm your new password.")
      // Bounded like the password itself (bcrypt ignores bytes beyond 72).
      .max(72, "Passwords don't match."),
  })
  .refine((input) => input.password === input.confirmPassword, {
    path: ["confirmPassword"],
    error: "Passwords don't match.",
  });

export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
