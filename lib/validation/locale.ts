import { z } from "zod";

import { LOCALES } from "@/lib/i18n/config";

/** The language switcher's input: exactly one of the supported locales. */
export const localeSchema = z.enum(LOCALES);
