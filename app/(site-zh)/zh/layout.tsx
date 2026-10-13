import { notoSansSC } from "@/lib/cjk-fonts";
import { notoSerifSC } from "@/lib/cjk-serif-font";
// After the fonts on purpose (see below).
import { MarketingShell } from "@/components/marketing/marketing-shell";

/**
 * The Chinese public pages' shell with the Chinese web fonts (review item
 * R-14). Their CSS must reach the /zh routes alone. Two things keep it there
 * (measured on the production build, 2026-10-12): the fonts are imported
 * here, below the root layout, and before the shell — imported in a root
 * layout, or after the shell's own font imports, Turbopack's CSS chunking
 * merged them into the chunk every page loads (~34 KB gzipped of font CSS on
 * English pages). tests/i18n-layouts.test.ts pins the order. The wrapper
 * only carries the font variables (`display: contents`, no box);
 * app/globals.css's `.font-cjk` stack uses them.
 */
export default function ZhPagesLayout({ children }: LayoutProps<"/zh">) {
  return (
    <div className={`${notoSansSC.variable} ${notoSerifSC.variable} font-cjk contents`}>
      <MarketingShell locale="zh-CN">{children}</MarketingShell>
    </div>
  );
}
