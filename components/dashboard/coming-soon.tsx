import { Clock } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

type ComingSoonProps = {
  title: string;
  description: string;
  /** What the feature will do once released. */
  plannedItems?: string[];
};

/** Honest placeholder for features that are not built yet. */
export function ComingSoon({ title, description, plannedItems }: ComingSoonProps) {
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>{title}</CardTitle>
          <Badge variant="secondary">
            <Clock aria-hidden="true" />
            Coming in the next release.
          </Badge>
        </div>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      {plannedItems?.length ? (
        <CardContent>
          <p className="mb-2 text-sm font-medium">What&apos;s planned</p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            {plannedItems.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </CardContent>
      ) : null}
    </Card>
  );
}
