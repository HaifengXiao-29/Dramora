import type { Locale } from "@/lib/i18n/config";

/**
 * Product branding — the single source of truth for the product's name and
 * positioning copy. The final name is not decided yet: change it here and it
 * updates the logo, page titles, metadata, Open Graph image and footer.
 *
 * Per interface language (review item R-14): `brand` is the English copy
 * (also what data uses — download filenames, Stripe's app info); the Chinese
 * name is a placeholder until the PO decides one — never invent it.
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
    "A workspace for serialized short drama: analyze a drama, turn your idea into a story bible and episode outline, then script each episode scene by scene.",
} as const;

export type Brand = {
  readonly productName: string;
  readonly category: string;
  readonly headlineLines: readonly string[];
  readonly seoTitle: string;
  readonly seoDescription: string;
};

const BRANDS: Readonly<Record<Locale, Brand>> = {
  en: brand,
  "zh-CN": {
    /** Placeholder: the Chinese product name is not decided (PO). */
    productName: "[品牌名]",
    category: "系列短剧制作工作台",
    headlineLines: ["开拍第一场之前，", "先规划好整季。"],
    seoTitle: "短剧制作工作台",
    seoDescription: "面向系列短剧的工作台：拆解一部剧，把创意变成故事圣经和分集大纲，再逐场写出每一集的剧本。",
  },
};

/** The brand copy in an interface language. */
export function getBrand(locale: Locale): Brand {
  return BRANDS[locale];
}
