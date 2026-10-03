import type { Metadata } from "next";

import { CallToAction } from "@/components/marketing/cta";
import { Faq } from "@/components/marketing/faq";
import { Features } from "@/components/marketing/features";
import { Hero } from "@/components/marketing/hero";
import { HowItWorks } from "@/components/marketing/how-it-works";
import { Pricing } from "@/components/marketing/pricing";
import { brand } from "@/lib/config/brand";

export const metadata: Metadata = {
  title: { absolute: `${brand.productName} — ${brand.tagline}` },
  description: brand.description,
  alternates: { canonical: "/" },
};

export default function HomePage() {
  return (
    <>
      <Hero />
      <HowItWorks />
      <Features />
      <Pricing />
      <Faq />
      <CallToAction />
    </>
  );
}
