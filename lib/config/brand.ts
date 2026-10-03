/**
 * Product branding — the single source of truth for the product's name and
 * positioning copy. The final name is not decided yet: change it here and it
 * updates the logo, page titles, metadata, Open Graph image and footer.
 */

const headlineLines = ["Plan the whole season", "before the first scene."] as const;

export const brand = {
  /** Temporary placeholder name. */
  productName: "ShortDrama AI",
  /** What the product is, in a few words (marketing label, footer, social image). */
  category: "Production workspace for serialized short drama",
  /** The marketing headline, one entry per display line. */
  headlineLines,
  seoTitle: "Production workspace for short drama",
  seoDescription:
    "A workspace for creators, writers and studios making serialized short drama. Projects and the Drama Analyzer are live today; story and episode tools roll out in stages.",
} as const;
