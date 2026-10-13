"use client";

import { useTransition } from "react";
import { toast } from "sonner";

import { setLocaleAction } from "@/lib/i18n/actions";
import { useClientMessages, useLocale } from "@/lib/i18n/client";
import { HTML_LANG, LOCALES, type Locale } from "@/lib/i18n/config";
import { cn } from "@/lib/utils";

/**
 * Settings → Language (review item R-14): one choice per supported language,
 * saved on the profile (every device) and as this device's cookie. Each
 * option names its language in that language. The page then reloads in the
 * new language (its <html lang> and fonts change too); generated stories and
 * scripts keep their own language.
 */
export function LanguageSettings() {
  const locale = useLocale();
  const { i18n } = useClientMessages();
  const [pending, startTransition] = useTransition();

  const choose = (next: Locale) => {
    if (next === locale || pending) return;
    startTransition(async () => {
      const result = await setLocaleAction(next).catch(() => ({ ok: false as const }));
      if (!result.ok) {
        toast.error(i18n.settings.failed);
        return;
      }
      window.location.reload();
    });
  };

  return (
    <div role="radiogroup" aria-labelledby="language-settings-title" className="flex flex-wrap gap-2">
      {LOCALES.map((option) => {
        const selected = option === locale;
        return (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={pending}
            onClick={() => choose(option)}
            className={cn(
              "inline-flex h-10 min-w-24 items-center justify-center rounded-md border px-4 text-sm font-medium transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-60",
              selected ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
            )}
          >
            <span lang={HTML_LANG[option]}>{i18n.languageNames[option]}</span>
          </button>
        );
      })}
    </div>
  );
}
