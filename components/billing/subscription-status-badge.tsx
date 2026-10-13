import { Badge } from "@/components/ui/badge";
import type { SubscriptionStatus } from "@/lib/billing/types";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";

const VARIANTS: Record<SubscriptionStatus, React.ComponentProps<typeof Badge>["variant"]> = {
  active: "default",
  trialing: "default",
  past_due: "destructive",
  unpaid: "destructive",
  incomplete: "destructive",
  paused: "secondary",
  canceled: "secondary",
  incomplete_expired: "secondary",
};

/** A subscription's status (the English names equal SUBSCRIPTION_STATUS_LABELS, lib/billing/types.ts). */
export function SubscriptionStatusBadge({ status, i18n = EN_APP }: { status: SubscriptionStatus; i18n?: AppI18n }) {
  return <Badge variant={VARIANTS[status]}>{i18n.m.billing.statuses[status]}</Badge>;
}
