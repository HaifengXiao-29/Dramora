import { ArrowDown, ArrowRight } from "lucide-react";
import { NavLink } from "@/components/marketing/kit/nav-link";

import { cn } from "@/lib/utils";

type CtaLinkProps = {
  href: string;
  variant: "primary" | "quiet";
  size: "sm" | "md" | "lg";
  icon?: "right" | "down";
  className?: string;
  /** Pass false for links into the signed-in app, so anonymous visitors don't prefetch a redirect. */
  prefetch?: boolean;
  children: React.ReactNode;
};

const SIZES = {
  sm: "h-9 px-4 text-sm",
  md: "h-10 px-3.5 text-sm",
  lg: "h-12 px-6 text-[15px]",
} as const;

/** Marketing call-to-action link. Primary = the one signal-colored action; quiet = underlined. */
export function CtaLink({ href, variant, size, icon, className, prefetch, children }: CtaLinkProps) {
  const Icon = icon === "down" ? ArrowDown : icon === "right" ? ArrowRight : null;
  return (
    <NavLink
      href={href}
      prefetch={prefetch}
      className={cn(
        "group inline-flex items-center justify-center gap-2 font-medium whitespace-nowrap transition-colors duration-150 ease-out motion-reduce:transition-none",
        variant === "primary"
          ? cn("rounded-[4px] bg-signal text-signal-foreground hover:bg-signal-hover", SIZES[size])
          : cn(
              "text-foreground underline decoration-line-strong underline-offset-[6px] hover:decoration-foreground",
              size === "lg" ? "h-12 text-[15px]" : "h-10 text-sm",
            ),
        className,
      )}
    >
      {children}
      {Icon ? (
        <Icon
          aria-hidden="true"
          className={cn(
            "size-4 transition-transform duration-150 ease-out motion-reduce:transition-none",
            icon === "right" ? "motion-safe:group-hover:translate-x-0.5" : "motion-safe:group-hover:translate-y-0.5",
          )}
        />
      ) : null}
    </NavLink>
  );
}
