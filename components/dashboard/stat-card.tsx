import type { LucideIcon } from "lucide-react";

import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

type StatCardProps = {
  label: string;
  value: React.ReactNode;
  icon: LucideIcon;
  footer?: React.ReactNode;
};

export function StatCard({ label, value, icon: Icon, footer }: StatCardProps) {
  return (
    <Card className="gap-3 shadow-xs">
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl font-semibold tracking-tight tabular-nums">
          {value}
        </CardTitle>
        <CardAction>
          <span className="flex size-8 items-center justify-center rounded-lg bg-muted">
            <Icon className="size-4 text-muted-foreground" aria-hidden="true" />
          </span>
        </CardAction>
      </CardHeader>
      {footer ? <CardContent className="text-sm text-muted-foreground">{footer}</CardContent> : null}
    </Card>
  );
}
