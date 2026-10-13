import type { Locale } from "@/lib/i18n/config";
import { formatNumber, plural, t } from "@/lib/i18n/format";
import { enApp, type AppMessages } from "@/lib/i18n/messages/en/app";

/**
 * The app's strings in one language (review item R-14, phase 2): what every
 * app component and label helper takes to render copy. Client-safe — label
 * modules shared by server and client components import it.
 *
 * - Server components: `getAppI18n(await getRequestLocale())`
 *   (lib/i18n/messages/index.ts, server-only), passed down as `i18n`.
 * - Client components: `useAppI18n()` (lib/i18n/app-client.tsx).
 * - Everything defaults to English (EN_APP), the copy the code showed before,
 *   so a component rendered outside the app (a test) reads as it always did.
 *   The Chinese renders in the tests catch a forgotten `i18n`.
 *
 * The public site never imports this module (it would put the app's copy in
 * its bundle; tests/i18n-app-boundary.test.ts).
 */
export type AppI18n = { readonly locale: Locale; readonly m: AppMessages };

export type { AppMessages };

export const EN_APP: AppI18n = { locale: "en", m: enApp };

/** "1 credit", "10 credits", "1,000 credits" (积分 in Chinese). */
export function creditsLabel(amount: number, i18n: AppI18n = EN_APP): string {
  return plural(i18n.m.common.credits, amount, i18n.locale, { count: formatNumber(amount, i18n.locale) });
}

// ------------------------------------------------------- configuration labels
//
// Display names of configuration values. The English equals the `label`
// fields and helpers in lib/config/* and lib/projects/constants.ts, which stay
// English because AI prompts and stored text use them; the screen uses these.

type LabelTable = "genres" | "projectStatuses" | "storyPlatforms" | "sourceKinds" | "episodeLengths" | "timesOfDay";

/** The display name of a stored value, or undefined when the table has none (own keys only). */
function label(table: LabelTable, value: string, i18n: AppI18n): string | undefined {
  const entries: Readonly<Record<string, string>> = i18n.m.labels[table];
  return Object.hasOwn(entries, value) ? entries[value] : undefined;
}

/** A project or story genre (lib/projects/constants.ts genreLabel): unknown values as stored, no value → null. */
export function genreDisplay(value: string | null, i18n: AppI18n = EN_APP): string | null {
  if (!value) return null;
  return label("genres", value, i18n) ?? value;
}

/** A project status (statusLabel). */
export function projectStatusDisplay(value: string, i18n: AppI18n = EN_APP): string {
  return label("projectStatuses", value, i18n) ?? value;
}

/** A target platform (lib/config/stories.ts platformLabel): unknown or none → null. */
export function platformDisplay(value: string | null, i18n: AppI18n = EN_APP): string | null {
  if (!value) return null;
  return label("storyPlatforms", value, i18n) ?? null;
}

/** An analysis source kind (lib/config/analyzer.ts sourceKindLabel): unknown → "Other". */
export function sourceKindDisplay(value: string, i18n: AppI18n = EN_APP): string {
  return label("sourceKinds", value, i18n) ?? i18n.m.labels.sourceKinds.other;
}

/** An episode length in seconds (lib/config/stories.ts episodeLengthLabel). */
export function episodeLengthDisplay(seconds: number, i18n: AppI18n = EN_APP): string {
  return label("episodeLengths", String(seconds), i18n) ?? t(i18n.m.labels.episodeLengthOther, { minutes: Math.round(seconds / 60) });
}

/** A scene's time of day (lib/config/episodes.ts timeOfDayLabel): unknown values as stored. */
export function timeOfDayDisplay(value: string, i18n: AppI18n = EN_APP): string {
  return label("timesOfDay", value, i18n) ?? value;
}
