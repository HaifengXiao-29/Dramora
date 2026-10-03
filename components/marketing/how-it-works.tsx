import { Container } from "@/components/layout/container";

const STEPS = [
  {
    title: "Analyze a drama",
    description:
      "Paste a script or transcript. Break it down into hook, conflict, structure, twists and cliffhangers.",
  },
  {
    title: "Find the patterns",
    description:
      "See which storytelling mechanisms keep viewers watching, and save them as reusable patterns.",
  },
  {
    title: "Build your series",
    description:
      "Turn your own idea into a season arc, an episode-by-episode outline and short-form scripts.",
  },
];

export function HowItWorks() {
  return (
    <section
      id="how-it-works"
      aria-labelledby="how-it-works-heading"
      className="scroll-mt-16 border-b bg-muted/30"
    >
      <Container className="py-16 sm:py-20">
        <div className="max-w-2xl space-y-2">
          <h2
            id="how-it-works-heading"
            className="text-2xl font-semibold tracking-tight sm:text-3xl"
          >
            How it works
          </h2>
          <p className="text-muted-foreground">
            A structured workflow from study to script.
          </p>
        </div>
        <ol className="mt-10 grid gap-6 md:grid-cols-3">
          {STEPS.map((step, index) => (
            <li key={step.title} className="rounded-xl border bg-card p-6">
              <span
                aria-hidden="true"
                className="flex size-8 items-center justify-center rounded-full border text-sm font-medium"
              >
                {index + 1}
              </span>
              <h3 className="mt-4 font-semibold">{step.title}</h3>
              <p className="mt-2 text-sm text-muted-foreground">
                {step.description}
              </p>
            </li>
          ))}
        </ol>
      </Container>
    </section>
  );
}
