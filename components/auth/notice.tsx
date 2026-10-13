import { Info, TriangleAlert } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { rich } from "@/lib/i18n/rich";

type NoticeProps = {
  variant?: "info" | "warning";
  title?: string;
  children: React.ReactNode;
};

/** Static, page-level notice (e.g. "Please sign in to continue."). */
export function Notice({ variant = "info", title, children }: NoticeProps) {
  const Icon = variant === "warning" ? TriangleAlert : Info;
  return (
    <Alert
      variant={variant === "warning" ? "destructive" : "default"}
      className="mb-4"
    >
      <Icon />
      {title ? <AlertTitle>{title}</AlertTitle> : null}
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

/**
 * Shown when Supabase env vars are missing, with setup hints in development
 * (the variable and file names are code, filled in as they are). Rendered by
 * server pages, which pass the page's strings (English by default).
 */
export function NotConfiguredNotice({ i18n = EN_APP }: { i18n?: AppI18n }) {
  const m = i18n.m.account.notConfigured;
  return (
    <Notice variant="warning" title={m.title}>
      {process.env.NODE_ENV === "development"
        ? rich(
            m.devHint,
            { code: (name) => <code>{name}</code> },
            { url: "NEXT_PUBLIC_SUPABASE_URL", key: "NEXT_PUBLIC_SUPABASE_ANON_KEY", file: ".env.local" },
          )
        : m.message}
    </Notice>
  );
}
