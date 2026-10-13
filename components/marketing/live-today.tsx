import { Container } from "@/components/layout/container";
import { LiveFrame } from "@/components/marketing/kit/live-frame";
import { SlugRow } from "@/components/marketing/kit/slug-row";
import { StatusChip } from "@/components/marketing/kit/status-chip";
import { getSampleProduction } from "@/components/marketing/sample-production";
import { FREE_SIGNUP_CREDITS, formatCreditDelta, formatCredits } from "@/lib/config/credits";
import { STAGES } from "@/lib/config/release";
import { PROJECT_GENRES, PROJECT_STATUSES } from "@/lib/projects/constants";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { getMessages, type Messages } from "@/lib/i18n/messages";

type Samples = Messages["samples"];

/*
 * Inside the light "app" island, secondary text is the app foreground at 70%
 * (about 7.6:1 on white) rather than app-muted-foreground (4.7:1), to keep
 * mockup text above the page's 5.4:1 floor.
 */
const ISLAND_LABEL = "text-[11px] leading-4 font-medium tracking-[0.06em] text-app-foreground/70 uppercase";
const ISLAND_SECONDARY = "text-app-foreground/70";

/**
 * SC. 03 — what is live today: Projects and Credits, shown as a simplified
 * rendering of the real screens in a LiveFrame. Taxonomy, amounts and the
 * ledger entry come from config, never from copy; their display names from
 * the `samples` dictionary, keyed by value.
 */
export function LiveToday({ locale = DEFAULT_LOCALE }: { locale?: Locale } = {}) {
  const messages = getMessages(locale).samples;
  const m = messages.liveToday;
  const taxonomy = [
    { id: "genres", term: m.genres, value: PROJECT_GENRES.map((genre) => messages.genres[genre.value]).join(" · ") },
    {
      id: "statuses",
      term: m.statuses,
      value: PROJECT_STATUSES.map((status) => messages.projectStatuses[status.value]).join(" · "),
    },
  ];

  return (
    <section aria-labelledby="live-today-heading" className="scroll-mt-20 py-16 md:py-20 lg:py-24">
      <Container className="grid gap-y-12 lg:grid-cols-12 lg:items-center lg:gap-x-8">
        <div className="min-w-0 lg:col-span-5">
          <SlugRow name={m.slug} aside={<StatusChip status={STAGES.idea.status} locale={locale} />} />
          <h2 id="live-today-heading" className="mt-6 type-display-l">
            {m.heading}
          </h2>
          <p className="mt-6 max-w-[56ch] text-base leading-[1.6] text-muted-foreground">{m.body}</p>
          {/* The frame already shows genres and statuses; phones skip the full lists. */}
          <dl className="mt-8 hidden border-b sm:block">
            {taxonomy.map((row) => (
              <div key={row.id} className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 border-t py-3 sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-x-6 sm:py-4">
                <dt className="text-faint type-label sm:pt-0.5">{row.term}</dt>
                <dd className="text-sm leading-[1.5] text-muted-foreground">{row.value}</dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="min-w-0 lg:col-span-7">
          <LiveFrame label={messages.common.simplifiedView} caption={m.caption} locale={locale}>
            <div className="grid sm:grid-cols-[minmax(0,1fr)_200px]">
              <ProjectsPane messages={messages} locale={locale} />
              <CreditsPane messages={messages} />
            </div>
          </LiveFrame>
        </div>
      </Container>
    </section>
  );
}

/** The Projects screen, simplified: a table from sm up, stacked rows on phones. */
function ProjectsPane({ messages, locale }: { messages: Samples; locale: Locale }) {
  const m = messages.liveToday;
  const { SAMPLE_PROJECTS } = getSampleProduction(locale);

  return (
    <div className="min-w-0 p-3 sm:p-4">
      <p className="text-sm font-semibold">{m.projects}</p>

      <table className="mt-3 hidden w-full text-left text-sm sm:table">
        <caption className="sr-only">{m.projects}</caption>
        <thead>
          <tr className="border-b border-app-border">
            <th scope="col" className={`pr-3 pb-2 ${ISLAND_LABEL}`}>
              {m.columns.name}
            </th>
            <th scope="col" className={`pr-3 pb-2 ${ISLAND_LABEL}`}>
              {m.columns.genre}
            </th>
            <th scope="col" className={`pb-2 ${ISLAND_LABEL}`}>
              {m.columns.status}
            </th>
          </tr>
        </thead>
        <tbody>
          {SAMPLE_PROJECTS.map((project, index) => (
            <tr key={index} className="border-b border-app-border last:border-b-0">
              <td className="py-2.5 pr-3 font-medium">{project.name}</td>
              <td className={`py-2.5 pr-3 ${ISLAND_SECONDARY}`}>{messages.genres[project.genre]}</td>
              <td className="py-2.5">
                <span className="inline-flex h-6 items-center rounded-full bg-app-muted px-2.5 text-xs font-medium whitespace-nowrap">
                  {messages.projectStatuses[project.status]}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <ul className="mt-2 sm:hidden">
        {SAMPLE_PROJECTS.map((project, index) => (
          <li key={index} className="border-t border-app-border py-2.5">
            <p className="text-sm font-medium">{project.name}</p>
            <p className={`mt-0.5 text-xs leading-[1.5] ${ISLAND_SECONDARY}`}>
              {messages.genres[project.genre]} · {messages.projectStatuses[project.status]}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The Credits screen, simplified: the signup balance and its ledger entry. */
function CreditsPane({ messages }: { messages: Samples }) {
  const m = messages.liveToday;
  return (
    <div className="min-w-0 border-t border-app-border p-3 sm:border-t-0 sm:border-l sm:p-4">
      <p className={ISLAND_LABEL}>{m.credits}</p>
      <p className="mt-2 text-[2rem] leading-none font-semibold tracking-[-0.01em] tabular-nums">
        {formatCredits(FREE_SIGNUP_CREDITS)}
      </p>
      <ul className="mt-4 border-t border-app-border pt-3">
        <li className="flex items-baseline justify-between gap-3 text-sm">
          <span>{m.ledger.initial_grant}</span>
          <span className="font-medium tabular-nums">{formatCreditDelta(FREE_SIGNUP_CREDITS)}</span>
        </li>
      </ul>
    </div>
  );
}
