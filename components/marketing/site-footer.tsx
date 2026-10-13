import { Logo } from "@/components/brand/logo";
import { Container } from "@/components/layout/container";
import { NavLink } from "@/components/marketing/kit/nav-link";
import { getPublicPricing } from "@/lib/billing/public-pricing";
import { getBrand } from "@/lib/config/brand";
import { getMarketingNav, type MarketingLink } from "@/lib/config/navigation";
import { DEFAULT_LOCALE, localizedPath, type Locale } from "@/lib/i18n/config";
import { t } from "@/lib/i18n/format";
import { getMessages } from "@/lib/i18n/messages";

const FOOTER_LINK =
  "flex h-11 w-full items-center rounded-sm text-sm text-muted-foreground transition-colors duration-150 ease-out hover:text-foreground motion-reduce:transition-none";

/**
 * Public site footer: brand and category ("FADE OUT."), the Product, Tools
 * and Account link columns, and the copyright line. The Stripe line shows only
 * while paid plans can be bought. Public links point at the page's language
 * (localizedPath); the Account links (sign in, sign up) carry no prefix.
 */
export function SiteFooter({ locale = DEFAULT_LOCALE }: { locale?: Locale }) {
  const m = getMessages(locale).site.footer;
  const localBrand = getBrand(locale);
  const links = getMarketingNav(locale);
  const { billingLive } = getPublicPricing(locale);
  const localize = (items: MarketingLink[]) => items.map((link) => ({ ...link, href: localizedPath(locale, link.href) }));

  const columns: { id: string; title: string; links: MarketingLink[] }[] = [
    { id: "footer-product", title: m.columns.product, links: localize(links.footer) },
    { id: "footer-tools", title: m.columns.tools, links: localize(links.tools) },
    { id: "footer-account", title: m.columns.account, links: [links.auth.login, links.auth.signup] },
  ];

  return (
    <footer className="border-t">
      <Container className="py-10 md:py-12">
        <div className="grid gap-y-10 md:grid-cols-12 md:gap-x-6 lg:gap-x-8">
          <div className="md:col-span-5">
            <Logo mark="frame" locale={locale} className="-mt-3 h-11" />
            <p className="mt-1 text-sm text-muted-foreground">{localBrand.category}</p>
            <p aria-hidden="true" className="mt-6 text-faint type-label">
              {m.fadeOut}
            </p>
          </div>
          <nav
            aria-label={m.navLabel}
            className="grid grid-cols-2 gap-x-6 gap-y-8 sm:grid-cols-3 md:col-span-7 md:col-start-6 lg:gap-x-8"
          >
            {columns.map((column) => (
              <div key={column.id}>
                <p id={column.id} className="text-faint type-label">
                  {column.title}
                </p>
                <ul aria-labelledby={column.id} className="mt-1">
                  {column.links.map((link) => (
                    <li key={link.href}>
                      <NavLink href={link.href} className={FOOTER_LINK}>
                        {link.label}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
        <div className="mt-10 flex flex-col gap-2 border-t pt-6 text-faint type-meta sm:flex-row sm:justify-between sm:gap-6">
          <p>{t(m.copyright, { year: new Date().getFullYear(), brand: localBrand.productName })}</p>
          {billingLive ? <p>{m.payments}</p> : null}
        </div>
      </Container>
    </footer>
  );
}
