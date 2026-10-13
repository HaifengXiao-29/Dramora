"use client";

import { Loader2, LogOut } from "lucide-react";
import { useTransition } from "react";

import { Button } from "@/components/ui/button";
import { logout } from "@/lib/auth/actions";
import { useAppI18n } from "@/lib/i18n/app-client";

export function LogoutButton() {
  const [pending, startTransition] = useTransition();
  const { account: m } = useAppI18n().m;

  return (
    <Button
      variant="outline"
      disabled={pending}
      onClick={() => startTransition(() => logout())}
    >
      {pending ? <Loader2 className="animate-spin" aria-hidden="true" /> : <LogOut aria-hidden="true" />}
      {pending ? m.signingOut : m.signOut}
    </Button>
  );
}
