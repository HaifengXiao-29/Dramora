import type { COMMERCIAL_ELEMENTS, EMOTIONS } from "@/lib/ai/schemas/drama-analysis";
import { formatCredits } from "@/lib/config/credits";
import type { AnalysisStatus, AnalysisSummary } from "@/lib/db/analyses";

/**
 * Display labels for the Drama Analyzer (client-safe). The values themselves
 * come from the analysis schema; this file only names them for people.
 */

export const STATUS_LABELS: Record<AnalysisStatus, string> = {
  processing: "Analyzing",
  completed: "Completed",
  failed: "Failed",
};

export const COMMERCIAL_ELEMENT_LABELS: Record<(typeof COMMERCIAL_ELEMENTS)[number], string> = {
  high_concept: "High-concept premise",
  emotional_trigger: "Emotional trigger",
  wish_fulfillment: "Wish fulfillment",
  revenge: "Revenge / payback",
  romance_tension: "Romance tension",
  status_reversal: "Status reversal",
  secret: "Secrets",
  misunderstanding: "Misunderstanding",
  family_conflict: "Family conflict",
  cliffhanger_potential: "Cliffhanger potential",
};

export const EMOTION_LABELS: Record<(typeof EMOTIONS)[number], string> = {
  curiosity: "Curiosity",
  surprise: "Surprise",
  anger: "Anger",
  sympathy: "Sympathy",
  anticipation: "Anticipation",
  satisfaction: "Satisfaction",
  tension: "Tension",
  fear: "Fear",
  joy: "Joy",
  sadness: "Sadness",
  relief: "Relief",
};

/** Decorative dot color per emotion (the label always carries the meaning). */
export const EMOTION_DOT_CLASSES: Record<(typeof EMOTIONS)[number], string> = {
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

export function creditsLabel(amount: number): string {
  return `${formatCredits(amount)} ${amount === 1 ? "credit" : "credits"}`;
}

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
): CreditOutcome {
  const amount = creditsLabel(analysis.creditsCharged);
  if (analysis.status === "failed") {
    return analysis.creditsRefunded
      ? {
          label: "Not charged",
          description: "You weren't charged for this analysis — any credits taken were refunded.",
          tone: "muted",
        }
      : {
          label: "Refund pending",
          description: `A refund of ${amount} for this analysis is pending and is retried automatically.`,
          tone: "warning",
        };
  }
  if (analysis.status === "processing") {
    return {
      label: amount,
      description: `${amount} charged. They're refunded automatically if the analysis doesn't finish.`,
      tone: "default",
    };
  }
  return { label: amount, description: `${amount} charged.`, tone: "default" };
}
