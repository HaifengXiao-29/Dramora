import { ArrowRight, type LucideIcon } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { cn } from "@/lib/utils";

type ActionCardProps = {
  href: string;
  title: string;
  description: string;
  icon: LucideIcon;
  /** The destination is a placeholder for an unreleased feature. */
  comingSoon?: boolean;
  primary?: boolean;
  /** The app's strings in the page's language (lib/i18n/app.ts); English by default. */
  i18n?: AppI18n;
};

/** A large, clickable quick action. Unreleased features say so up front. */
export function ActionCard({
  href,
  title,
  description,
  icon: Icon,
  comingSoon = false,
  primary = false,
  i18n = EN_APP,
}: ActionCardProps) {
  return (
    <Link
      href={href}
      className={cn(
        "group flex h-full flex-col rounded-xl border bg-card p-5 shadow-xs transition-colors hover:border-foreground/20 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
        primary && "border-brand/30 bg-brand/[0.03]",
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <span
          className={cn(
            "flex size-9 items-center justify-center rounded-lg",
            primary ? "bg-brand text-brand-foreground" : "bg-muted text-foreground",
          )}
        >
          <Icon className="size-4" aria-hidden="true" />
        </span>
        {comingSoon ? <Badge variant="secondary">{i18n.m.dashboard.actionCard.comingSoon}</Badge> : null}
      </div>
      <h3 className="mt-4 flex items-center gap-1.5 font-semibold">
        {title}
        <ArrowRight
          className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none"
          aria-hidden="true"
        />
      </h3>
      <p className="mt-1 text-sm text-muted-foreground">{description}</p>
    </Link>
  );
}
