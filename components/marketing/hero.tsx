import { ArrowRight } from "lucide-react";
import Link from "next/link";

import { Container } from "@/components/layout/container";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { brand } from "@/lib/config/brand";

const EXAMPLE_OUTLINE = [
  { label: "Hook", text: "A bride is handed divorce papers at her own wedding." },
  { label: "Conflict", text: "Her new husband's family wants her gone by morning." },
  { label: "Twist", text: "The papers were forged — by someone she trusts." },
  { label: "Cliffhanger", text: "A stranger arrives claiming to be the real groom." },
];

export function Hero() {
  return (
    <section aria-labelledby="hero-heading" className="border-b">
      <Container className="grid items-center gap-12 py-16 sm:py-24 lg:grid-cols-[1.1fr_0.9fr]">
        <div className="space-y-6">
          <Badge variant="outline">Early access</Badge>
          <h1
            id="hero-heading"
            className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl"
          >
            {brand.tagline}
          </h1>
          <p className="max-w-xl text-lg text-pretty text-muted-foreground">
            Understand why a short drama keeps viewers watching — the hook, the
            conflict, the twists — and turn your own ideas into structured,
            episodic stories.
          </p>
          <div className="flex flex-col gap-3 sm:flex-row">
            <Button asChild size="lg" className="h-10 px-4">
              <Link href="/signup">
                Start Creating
                <ArrowRight aria-hidden="true" />
              </Link>
            </Button>
            <Button asChild size="lg" variant="outline" className="h-10 px-4">
              <Link href="#how-it-works">See How It Works</Link>
            </Button>
          </div>
        </div>

        <figure className="rounded-xl border bg-card p-5 shadow-sm" aria-label="Illustrative example of an episode outline">
          <figcaption className="mb-4 flex items-center justify-between text-xs text-muted-foreground">
            <span className="font-medium text-foreground">Episode 1 outline</span>
            <span>Illustrative example</span>
          </figcaption>
          <ol className="space-y-3">
            {EXAMPLE_OUTLINE.map((beat) => (
              <li key={beat.label} className="rounded-lg bg-muted/60 p-3">
                <p className="text-xs font-medium tracking-wide text-brand uppercase">
                  {beat.label}
                </p>
                <p className="mt-1 text-sm">{beat.text}</p>
              </li>
            ))}
          </ol>
        </figure>
      </Container>
    </section>
  );
}
