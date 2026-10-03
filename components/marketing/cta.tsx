import Link from "next/link";

import { Container } from "@/components/layout/container";
import { Button } from "@/components/ui/button";

export function CallToAction() {
  return (
    <section aria-labelledby="cta-heading">
      <Container className="py-16 sm:py-20">
        <div className="flex flex-col items-start gap-6 rounded-2xl bg-primary px-6 py-10 text-primary-foreground sm:px-10 md:flex-row md:items-center md:justify-between">
          <div className="space-y-2">
            <h2 id="cta-heading" className="text-2xl font-semibold tracking-tight">
              Start building your next series.
            </h2>
            <p className="text-primary-foreground/75">
              Create a free account and set up your first project in minutes.
            </p>
          </div>
          <Button asChild size="lg" variant="secondary" className="h-10 px-4">
            <Link href="/signup">Start Creating</Link>
          </Button>
        </div>
      </Container>
    </section>
  );
}
