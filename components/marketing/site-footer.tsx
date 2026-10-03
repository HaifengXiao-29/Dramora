import { Logo } from "@/components/brand/logo";
import { Container } from "@/components/layout/container";
import { NavLink } from "@/components/marketing/kit/nav-link";
import { getPublicPricing } from "@/lib/billing/public-pricing";
import { brand } from "@/lib/config/brand";
import {
  MARKETING_AUTH,
  MARKETING_FOOTER_NAV,
  MARKETING_TOOLS_NAV,
  type MarketingLink,
} from "@/lib/config/navigation";

const FOOTER_COLUMNS: { id: string; title: string; links: MarketingLink[] }[] = [
  { id: "footer-product", title: "Product", links: MARKETING_FOOTER_NAV },
  { id: "footer-tools", title: "Tools", links: MARKETING_TOOLS_NAV },
  { id: "footer-account", title: "Account", links: [MARKETING_AUTH.login, MARKETING_AUTH.signup] },
];

const FOOTER_LINK =
  "flex h-11 w-full items-center rounded-sm text-sm text-muted-foreground transition-colors duration-150 ease-out hover:text-foreground motion-reduce:transition-none";

/**
 * Public site footer: brand and category ("FADE OUT."), the Product, Tools
 * and Account link columns, and the copyright line. The Stripe line shows only
 * while paid plans can be bought.
 */
export function SiteFooter() {
  const { billingLive } = getPublicPricing();

  return (
    <footer className="border-t">
      <Container className="py-10 md:py-12">
        <div className="grid gap-y-10 md:grid-cols-12 md:gap-x-6 lg:gap-x-8">
          <div className="md:col-span-5">
            <Logo mark="frame" className="-mt-3 h-11" />
            <p className="mt-1 text-sm text-muted-foreground">{brand.category}</p>
            <p aria-hidden="true" className="mt-6 text-faint type-label">
              FADE OUT.
            </p>
          </div>
          <nav
            aria-label="Footer"
            className="grid grid-cols-2 gap-x-6 gap-y-8 sm:grid-cols-3 md:col-span-7 md:col-start-6 lg:gap-x-8"
          >
            {FOOTER_COLUMNS.map((column) => (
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
          <p>
            © {new Date().getFullYear()} {brand.productName}
          </p>
          {billingLive ? <p>Payments are processed by Stripe.</p> : null}
        </div>
      </Container>
    </footer>
  );
}
