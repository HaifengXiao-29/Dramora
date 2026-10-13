import { HomePageContent, homePageMetadata } from "@/components/marketing/pages/home-page";

/** The home page's own metadata in English (the Chinese page: app/(site-zh)/zh/page.tsx). */
export const generateMetadata = homePageMetadata("en");

/** The public landing page in English (components/marketing/pages/home-page.tsx). */
export default function HomePage() {
  return <HomePageContent locale="en" />;
}
