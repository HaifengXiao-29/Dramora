import type { Metadata } from "next";

import { AuthCard } from "@/components/auth/auth-card";
import { NotConfiguredNotice } from "@/components/auth/notice";
import { SignupFooter, SignupForm } from "@/components/auth/signup-form";
import { isSupabaseConfigured } from "@/lib/env";

export const metadata: Metadata = {
  title: "Create your account",
};

export default function SignupPage() {
  return (
    <AuthCard
      title="Create your account"
      description="Start organizing your short-drama projects."
      footer={<SignupFooter />}
    >
      {!isSupabaseConfigured() ? <NotConfiguredNotice /> : null}
      <SignupForm />
    </AuthCard>
  );
}
