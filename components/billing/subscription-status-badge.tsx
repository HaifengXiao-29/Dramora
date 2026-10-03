import { Badge } from "@/components/ui/badge";
import { SUBSCRIPTION_STATUS_LABELS, type SubscriptionStatus } from "@/lib/billing/types";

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

export function SubscriptionStatusBadge({ status }: { status: SubscriptionStatus }) {
  return <Badge variant={VARIANTS[status]}>{SUBSCRIPTION_STATUS_LABELS[status]}</Badge>;
}
