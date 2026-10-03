import { Container } from "@/components/layout/container";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import { brand } from "@/lib/config/brand";
import { cn } from "@/lib/utils";

const AUDIENCES = [
  {
    role: "Short-form creators",
    description:
      "You publish serialized drama on vertical video and need every episode to end on a reason to watch the next.",
  },
  {
    role: "Short-drama producers",
    description: "You plan full seasons and want the structure settled before production starts.",
  },
  {
    role: "Writers",
    description: "You want to understand why a short drama holds attention, then apply it to your own ideas.",
  },
  {
    role: "Studios & content teams",
    description:
      "You run several series at once and want one project per series. Accounts are individual today; there are no shared workspaces or seats.",
  },
] as const;

/** Label above its description on phones; two columns from md (fixed label column), 3:5 from lg. */
const ROW =
  "grid gap-y-2 md:grid-cols-[12rem_minmax(0,1fr)] md:items-baseline md:gap-x-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,5fr)] lg:gap-x-8";

/**
 * SC. 07 — who the product is for: one row per role (h3), then, after a
 * dashed hairline, what isn't part of the product today.
 */
export function Audiences() {
  return (
    <section id="who-its-for" aria-labelledby="who-its-for-heading" className="scroll-mt-20 border-y bg-card">
      <Container className="grid gap-y-10 py-16 md:gap-y-12 md:py-20 lg:grid-cols-12 lg:gap-x-8 lg:py-24">
        <div className="min-w-0 lg:col-span-4">
          <SlugRow name="Who it's for" />
          <h2 id="who-its-for-heading" className="mt-6 type-display-l">
            Made for people who make series.
          </h2>
        </div>

        <div className="min-w-0 lg:col-span-8 lg:col-start-5">
          <ul>
            {AUDIENCES.map((audience) => (
              <li key={audience.role} className={cn(ROW, "border-t py-4 sm:py-6")}>
                <h3 className="text-foreground type-label">{audience.role}</h3>
                <p className="text-base leading-[1.6] text-muted-foreground">{audience.description}</p>
              </li>
            ))}
          </ul>
          <div className={cn(ROW, "border-t border-dashed border-line-strong pt-6")}>
            <p className="text-faint type-label">Not in the script</p>
            <p className="text-base leading-[1.6] text-muted-foreground">
              Finished video, AI voices and auto-posting aren&apos;t part of {brand.productName} today, and no tool
              can guarantee views.
            </p>
          </div>
        </div>
      </Container>
    </section>
  );
}
