import { Logo } from "@/components/brand/logo";
import { LanguageSwitcher } from "@/components/i18n/language-switcher";
import { Container } from "@/components/layout/container";
import { CtaLink } from "@/components/marketing/kit/cta-link";
import { NavLink } from "@/components/marketing/kit/nav-link";
import { MobileNav } from "@/components/marketing/mobile-nav";
import { getMarketingNav } from "@/lib/config/navigation";
import { DEFAULT_LOCALE, localizedPath, type Locale } from "@/lib/i18n/config";
import { getMessages } from "@/lib/i18n/messages";
import { cn } from "@/lib/utils";

/** Bar text links: an h-10 box whose ::before stretches the hit area to 44px. */
const BAR_LINK =
  "relative inline-flex h-10 items-center rounded-sm px-2.5 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors duration-150 ease-out before:absolute before:inset-x-0 before:-inset-y-0.5 hover:text-foreground motion-reduce:transition-none lg:px-3";

/**
 * Public site header: sticky on a solid stage background (no blur). Section
 * links and Log in show from `md`; below it they move into MobileNav, and the
 * Get started CTA hides under 360px. Section links and the logo point at the
 * page's language (localizedPath); the auth links never carry a prefix.
 */
export function SiteHeader({ locale = DEFAULT_LOCALE }: { locale?: Locale }) {
  const m = getMessages(locale).site.header;
  const { nav, menu, auth } = getMarketingNav(locale);
  const localize = (links: typeof nav) => links.map((link) => ({ ...link, href: localizedPath(locale, link.href) }));

  return (
    <header className="sticky top-0 z-40 border-b bg-background">
      <Container className="flex h-14 items-center md:h-16">
        <Logo mark="frame" locale={locale} className="h-11 shrink-0 text-[15px] md:text-base" />
        <nav aria-label={m.navLabel} className="ml-auto flex items-center gap-2 md:ml-10 md:flex-1">
          <ul className="hidden items-center md:flex">
            {localize(nav).map((link) => (
              <li key={link.href}>
                <NavLink href={link.href} className={BAR_LINK}>
                  {link.label}
                </NavLink>
              </li>
            ))}
          </ul>
          <NavLink href={auth.login.href} className={cn(BAR_LINK, "hidden md:ml-auto md:inline-flex")}>
            {auth.login.label}
          </NavLink>
          {/* From md up; below it the switcher is in MobileNav (the bar has no room for it at 360px). */}
          <LanguageSwitcher variant="public" className="hidden md:flex" />
          <CtaLink
            href={auth.signup.href}
            variant="primary"
            size="md"
            className="relative before:absolute before:inset-x-0 before:-inset-y-0.5 max-[359px]:hidden md:h-9 md:px-4 md:before:-inset-y-1"
          >
            {auth.signup.label}
          </CtaLink>
          <MobileNav items={localize(menu)} login={auth.login} menuLabel={m.menu} />
        </nav>
      </Container>
    </header>
  );
}
