import { Logo } from "@/components/brand/logo";
import { Container } from "@/components/layout/container";
import { CtaLink } from "@/components/marketing/kit/cta-link";
import { NavLink } from "@/components/marketing/kit/nav-link";
import { MobileNav } from "@/components/marketing/mobile-nav";
import { MARKETING_AUTH, MARKETING_MENU, MARKETING_NAV } from "@/lib/config/navigation";
import { cn } from "@/lib/utils";

/** Bar text links: an h-10 box whose ::before stretches the hit area to 44px. */
const BAR_LINK =
  "relative inline-flex h-10 items-center rounded-sm px-2.5 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors duration-150 ease-out before:absolute before:inset-x-0 before:-inset-y-0.5 hover:text-foreground motion-reduce:transition-none lg:px-3";

/**
 * Public site header: sticky on a solid stage background (no blur). Section
 * links and Log in show from `md`; below it they move into MobileNav, and the
 * Get started CTA hides under 360px.
 */
export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b bg-background">
      <Container className="flex h-14 items-center md:h-16">
        <Logo mark="frame" className="h-11 shrink-0 text-[15px] md:text-base" />
        <nav aria-label="Main" className="ml-auto flex items-center gap-2 md:ml-10 md:flex-1">
          <ul className="hidden items-center md:flex">
            {MARKETING_NAV.map((link) => (
              <li key={link.href}>
                <NavLink href={link.href} className={BAR_LINK}>
                  {link.label}
                </NavLink>
              </li>
            ))}
          </ul>
          <NavLink
            href={MARKETING_AUTH.login.href}
            className={cn(BAR_LINK, "hidden md:ml-auto md:inline-flex")}
          >
            {MARKETING_AUTH.login.label}
          </NavLink>
          <CtaLink
            href={MARKETING_AUTH.signup.href}
            variant="primary"
            size="md"
            className="relative before:absolute before:inset-x-0 before:-inset-y-0.5 max-[359px]:hidden md:h-9 md:px-4 md:before:-inset-y-1"
          >
            {MARKETING_AUTH.signup.label}
          </CtaLink>
          <MobileNav items={MARKETING_MENU} />
        </nav>
      </Container>
    </header>
  );
}
