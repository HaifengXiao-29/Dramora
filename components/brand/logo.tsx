import { Clapperboard } from "lucide-react";
import Link from "next/link";

import { FrameMark } from "@/components/brand/frame-mark";
import { cn } from "@/lib/utils";
import { getBrand } from "@/lib/config/brand";
import { DEFAULT_LOCALE, localizedPath, type Locale } from "@/lib/i18n/config";

type LogoProps = {
  /** Defaults to the home page in `locale`. */
  href?: string;
  className?: string;
  onClick?: () => void;
  /** "tile" (app) or "frame" (marketing site). */
  mark?: "tile" | "frame";
  /** The language of the product name (lib/config/brand.ts getBrand). */
  locale?: Locale;
};

export function Logo({ href, className, onClick, mark = "tile", locale = DEFAULT_LOCALE }: LogoProps) {
  return (
    <Link
      href={href ?? localizedPath(locale, "/")}
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-2 rounded-md font-semibold tracking-tight focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
        className,
      )}
    >
      {mark === "frame" ? (
        <FrameMark className="size-[22px] text-brand" />
      ) : (
        <span
          aria-hidden="true"
          className="flex size-7 items-center justify-center rounded-md bg-brand text-brand-foreground"
        >
          <Clapperboard className="size-4" />
        </span>
      )}
      <span className="whitespace-nowrap">{getBrand(locale).productName}</span>
    </Link>
  );
}
