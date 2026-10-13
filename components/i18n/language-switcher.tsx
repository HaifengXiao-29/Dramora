"use client";

import { Languages } from "lucide-react";
import { usePathname } from "next/navigation";
import { useTransition, type MouseEvent } from "react";
import { toast } from "sonner";

import { setLocaleAction } from "@/lib/i18n/actions";
import { useClientMessages, useLocale } from "@/lib/i18n/client";
import { HTML_LANG, localizedPath, splitLocalePath, type Locale } from "@/lib/i18n/config";
import { t } from "@/lib/i18n/format";
import { cn } from "@/lib/utils";

const OTHER: Readonly<Record<Locale, Locale>> = { en: "zh-CN", "zh-CN": "en" };

/**
 * The visible language switcher (review item R-14). It names the other
 * language in that language ("中文" / "English").
 *
 * - `public` (site header): a real link to the same page in the other
 *   language; the choice is saved first (cookie, and the profile when signed
 *   in), then the page loads — the two languages are separate documents.
 * - `app` (app header): saves the choice, then reloads the page in the new
 *   language (its <html lang> and fonts change too).
 *
 * `data-slot` lets the golden English renders leave it out (an addition the
 * plan names; tests/i18n-english-golden.test.ts). `className` styles the
 * wrapper (its placement), `controlClassName` the link or button; `as: "li"`
 * when it is a list item (the mobile menu).
 */
export function LanguageSwitcher({
  variant,
  className,
  controlClassName,
  as: Wrapper = "div",
}: {
  variant: "public" | "app";
  className?: string;
  controlClassName?: string;
  as?: "div" | "li";
}) {
  const locale = useLocale();
  const { i18n } = useClientMessages();
  const pathname = usePathname() ?? "/";
  const [pending, startTransition] = useTransition();

  const target = OTHER[locale];
  const name = i18n.languageNames[target];
  const label = t(i18n.switcher.switchTo, { language: name });
  const classes = cn(
    "inline-flex h-10 shrink-0 items-center gap-1.5 rounded-sm px-2.5 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors duration-150 ease-out hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-60 motion-reduce:transition-none",
    controlClassName,
  );
  const wrapperClasses = cn("flex shrink-0 items-center", className);
  const content = (
    <>
      <Languages className="size-4 shrink-0" aria-hidden="true" />
      <span lang={HTML_LANG[target]}>{name}</span>
    </>
  );

  if (variant === "public") {
    const href = localizedPath(target, splitLocalePath(pathname).path);
    const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      startTransition(async () => {
        // The link works without the cookie too: the other language's pages don't depend on it.
        await setLocaleAction(target).catch(() => undefined);
        window.location.assign(href);
      });
    };
    return (
      <Wrapper data-slot="language-switcher" className={wrapperClasses}>
        <a href={href} hrefLang={HTML_LANG[target]} aria-label={label} aria-busy={pending || undefined} onClick={onClick} className={classes}>
          {content}
        </a>
      </Wrapper>
    );
  }

  const onSwitch = () =>
    startTransition(async () => {
      const result = await setLocaleAction(target).catch(() => ({ ok: false as const }));
      if (!result.ok) {
        toast.error(i18n.settings.failed);
        return;
      }
      window.location.reload();
    });

  return (
    <Wrapper data-slot="language-switcher" className={wrapperClasses}>
      <button type="button" aria-label={label} disabled={pending} onClick={onSwitch} className={classes}>
        {content}
      </button>
    </Wrapper>
  );
}
