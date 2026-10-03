import { Clapperboard } from "lucide-react";
import Link from "next/link";

import { cn } from "@/lib/utils";
import { brand } from "@/lib/config/brand";

type LogoProps = {
  href?: string;
  className?: string;
  onClick?: () => void;
};

export function Logo({ href = "/", className, onClick }: LogoProps) {
  return (
    <Link
      href={href}
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-2 rounded-md font-semibold tracking-tight focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="flex size-7 items-center justify-center rounded-md bg-brand text-brand-foreground"
      >
        <Clapperboard className="size-4" />
      </span>
      <span>{brand.productName}</span>
    </Link>
  );
}
