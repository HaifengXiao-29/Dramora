import { Info, TriangleAlert } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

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

/** Shown when Supabase env vars are missing, with setup hints in development. */
export function NotConfiguredNotice() {
  return (
    <Notice variant="warning" title="Authentication is not configured">
      {process.env.NODE_ENV === "development" ? (
        <>
          Set <code>NEXT_PUBLIC_SUPABASE_URL</code> and{" "}
          <code>NEXT_PUBLIC_SUPABASE_ANON_KEY</code> in <code>.env.local</code>,
          then restart the dev server. See README → Supabase Setup.
        </>
      ) : (
        "Sign-in is temporarily unavailable. Please try again later."
      )}
    </Notice>
  );
}
