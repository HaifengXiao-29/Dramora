import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";

import { Toaster } from "@/components/ui/sonner";
import { brand } from "@/lib/config/brand";
import { getAppUrl } from "@/lib/env";
import { HOME_SEO } from "@/lib/seo";

import "./globals.css";

const geistSans = Geist({
  variable: "--font-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL(getAppUrl()),
  title: {
    default: HOME_SEO.title,
    template: `%s · ${brand.productName}`,
  },
  description: HOME_SEO.description,
  applicationName: brand.productName,
  // Pages inherit these (and the file-based opengraph-image) unless they set their own.
  openGraph: {
    type: "website",
    siteName: brand.productName,
    title: HOME_SEO.title,
    description: HOME_SEO.description,
  },
  twitter: {
    card: "summary_large_image",
    title: HOME_SEO.title,
    description: HOME_SEO.description,
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      // Lets Next.js disable smooth scrolling during route transitions.
      data-scroll-behavior="smooth"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col">
        {children}
        <Toaster position="bottom-right" closeButton />
      </body>
    </html>
  );
}
