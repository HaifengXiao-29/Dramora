import { Container } from "@/components/layout/container";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import { getBrand } from "@/lib/config/brand";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { t } from "@/lib/i18n/format";
import { getMessages } from "@/lib/i18n/messages";
import { cn } from "@/lib/utils";

/** The audiences, in display order (their words: the `home` dictionary's audiences.roles). */
const AUDIENCE_ORDER = ["creators", "producers", "writers", "studios"] as const;

/** Label above its description on phones; two columns from md (fixed label column), 3:5 from lg. */
const ROW =
  "grid gap-y-2 md:grid-cols-[12rem_minmax(0,1fr)] md:items-baseline md:gap-x-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,5fr)] lg:gap-x-8";

/**
 * SC. 07 — who the product is for: one row per role (h3), then, after a
 * dashed hairline, what isn't part of the product today.
 */
export function Audiences({ locale = DEFAULT_LOCALE }: { locale?: Locale } = {}) {
  const copy = getMessages(locale).home.audiences;
  return (
    <section id="who-its-for" aria-labelledby="who-its-for-heading" className="scroll-mt-20 border-y bg-card">
      <Container className="grid gap-y-10 py-16 md:gap-y-12 md:py-20 lg:grid-cols-12 lg:gap-x-8 lg:py-24">
        <div className="min-w-0 lg:col-span-4">
          <SlugRow name={copy.slug} />
          <h2 id="who-its-for-heading" className="mt-6 type-display-l">
            {copy.heading}
          </h2>
        </div>

        <div className="min-w-0 lg:col-span-8 lg:col-start-5">
          <ul>
            {AUDIENCE_ORDER.map((id) => (
              <li key={id} className={cn(ROW, "border-t py-4 sm:py-6")}>
                <h3 className="text-foreground type-label">{copy.roles[id].role}</h3>
                <p className="text-base leading-[1.6] text-muted-foreground">{copy.roles[id].description}</p>
              </li>
            ))}
          </ul>
          <div className={cn(ROW, "border-t border-dashed border-line-strong pt-6")}>
            <p className="text-faint type-label">{copy.notInScriptLabel}</p>
            <p className="text-base leading-[1.6] text-muted-foreground">
              {t(copy.notInScript, { product: getBrand(locale).productName })}
            </p>
          </div>
        </div>
      </Container>
    </section>
  );
}
