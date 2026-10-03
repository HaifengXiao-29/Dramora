import { Clock, type LucideIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

type FeaturePreviewProps = {
  icon: LucideIcon;
  title: string;
  description: string;
  /** What the feature will provide, shown as a grid. */
  capabilities: { title: string; description: string }[];
  children?: React.ReactNode;
};

/**
 * Placeholder for an unreleased feature: explains what it will do and shows a
 * disabled "Coming Soon" control, so nothing pretends to work.
 */
export function FeaturePreview({
  icon: Icon,
  title,
  description,
  capabilities,
  children,
}: FeaturePreviewProps) {
  return (
    <div className="space-y-8">
      <section className="rounded-2xl border bg-card p-6 shadow-xs sm:p-10">
        <div className="flex size-11 items-center justify-center rounded-xl bg-brand/10 text-brand">
          <Icon className="size-5" aria-hidden="true" />
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
          <Badge variant="secondary">
            <Clock aria-hidden="true" />
            Coming soon
          </Badge>
        </div>
        <p className="mt-2 max-w-2xl text-pretty text-muted-foreground">{description}</p>
        <div className="mt-6">
          <Button disabled>Coming Soon</Button>
        </div>
      </section>

      {children}

      <section aria-labelledby="capabilities-heading" className="space-y-4">
        <h2 id="capabilities-heading" className="text-base font-semibold">
          What you&apos;ll be able to do
        </h2>
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {capabilities.map((item) => (
            <li key={item.title} className="rounded-xl border bg-card p-5">
              <h3 className="text-sm font-semibold">{item.title}</h3>
              <p className="mt-1 text-sm text-muted-foreground">{item.description}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
