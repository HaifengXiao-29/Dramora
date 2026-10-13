import type { COMMERCIAL_ELEMENTS, EMOTIONS } from "@/lib/ai/schemas/drama-analysis";
import type { AnalysisStatus, AnalysisSummary } from "@/lib/db/analyses";
import { EN_APP, creditsLabel, type AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";

/**
 * Display labels for the Drama Analyzer (client-safe). The values themselves
 * come from the analysis schema; this file only names them for people, in the
 * page's language (lib/i18n/messages/<locale>/app/analyzer.ts). The exported
 * constants are the English names (tests and older imports read them); the
 * screen uses the getters.
 */

type CommercialElement = (typeof COMMERCIAL_ELEMENTS)[number];
type Emotion = (typeof EMOTIONS)[number];

/** An analysis's status, e.g. "Analyzing". */
export function statusLabels(i18n: AppI18n = EN_APP): Record<AnalysisStatus, string> {
  return i18n.m.analyzer.statuses;
}

/** The commercial elements an analysis can name. */
export function commercialElementLabels(i18n: AppI18n = EN_APP): Record<CommercialElement, string> {
  return i18n.m.analyzer.commercialElements;
}

/** The emotions an analysis can name. */
export function emotionLabels(i18n: AppI18n = EN_APP): Record<Emotion, string> {
  return i18n.m.analyzer.emotions;
}

export const STATUS_LABELS: Record<AnalysisStatus, string> = { ...statusLabels(EN_APP) };

export const COMMERCIAL_ELEMENT_LABELS: Record<CommercialElement, string> = { ...commercialElementLabels(EN_APP) };

export const EMOTION_LABELS: Record<Emotion, string> = { ...emotionLabels(EN_APP) };

/** Decorative dot color per emotion (the label always carries the meaning). */
export const EMOTION_DOT_CLASSES: Record<Emotion, string> = {
  curiosity: "bg-sky-500",
  surprise: "bg-violet-500",
  anger: "bg-red-500",
  sympathy: "bg-rose-400",
  anticipation: "bg-amber-500",
  satisfaction: "bg-emerald-500",
  tension: "bg-orange-500",
  fear: "bg-slate-500",
  joy: "bg-yellow-400",
  sadness: "bg-blue-500",
  relief: "bg-teal-500",
};

/**
 * "1 credit", "10 credits" — lib/i18n/app.ts's, re-exported for the modules
 * that still import it from here (stories, episodes, media).
 */
export { creditsLabel };

export type CreditOutcome = {
  /** Short visible text, e.g. "10 credits" or "Not charged". */
  label: string;
  /** Full sentence for assistive technology and detail views. */
  description: string;
  tone: "default" | "muted" | "warning";
};

/**
 * What an analysis cost the user. A failed analysis is refunded (or was never
 * charged); both read as "not charged".
 */
export function creditOutcome(
  analysis: Pick<AnalysisSummary, "status" | "creditsCharged" | "creditsRefunded">,
  i18n: AppI18n = EN_APP,
): CreditOutcome {
  const m = i18n.m.analyzer.creditOutcome;
  const amount = creditsLabel(analysis.creditsCharged, i18n);
  if (analysis.status === "failed") {
    return analysis.creditsRefunded
      ? { label: m.notChargedLabel, description: m.notChargedDescription, tone: "muted" }
      : { label: m.refundPendingLabel, description: t(m.refundPendingDescription, { amount }), tone: "warning" };
  }
  if (analysis.status === "processing") {
    return { label: amount, description: t(m.processingDescription, { amount }), tone: "default" };
  }
  return { label: amount, description: t(m.chargedDescription, { amount }), tone: "default" };
}
