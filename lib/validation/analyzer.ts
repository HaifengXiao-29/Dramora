import { z } from "zod";

import { ANALYZER_LIMITS, SOURCE_KINDS } from "@/lib/config/analyzer";
import { GENRE_VALUES } from "@/lib/projects/constants";

const optionalId = z
  .string()
  .trim()
  .transform((value) => (value === "" ? null : value))
  .pipe(z.guid({ message: "Choose a valid project." }).nullable());

export const analyzeFormSchema = z.object({
  /** One per form submission (generated in the browser) — retries reuse it. */
  requestId: z.guid({ message: "Please reload the page and try again." }),
  projectId: optionalId,
  title: z
    .string()
    .trim()
    .min(1, "Give the drama a title.")
    .max(ANALYZER_LIMITS.titleMax, `Keep the title under ${ANALYZER_LIMITS.titleMax} characters.`)
    .regex(/^[^\u0000-\u001f\u007f]*$/, "Use a single-line title without special characters."),
  sourceKind: z.enum(SOURCE_KINDS.map((kind) => kind.value) as [string, ...string[]]).default("other"),
  genre: z
    .string()
    .trim()
    .transform((value) => (value === "" ? null : value))
    .pipe(z.enum(GENRE_VALUES).nullable()),
  sourceText: z
    .string()
    // Postgres text can't store NUL; it carries no meaning in a script anyway. Form
    // posts send CRLF line endings, which would count twice against the limit.
    .transform((value) => value.replaceAll("\u0000", "").replace(/\r\n?/g, "\n"))
    .pipe(z.string().trim()
    .min(ANALYZER_LIMITS.sourceMin, `Paste at least ${ANALYZER_LIMITS.sourceMin} characters so there's a story to analyze.`)
    .max(ANALYZER_LIMITS.sourceMax, `Keep the text under ${ANALYZER_LIMITS.sourceMax.toLocaleString("en-US")} characters.`)),
});

export type AnalyzeFormInput = z.output<typeof analyzeFormSchema>;
export type AnalyzeFormField = keyof z.input<typeof analyzeFormSchema>;

export const analysisIdSchema = z.guid();
