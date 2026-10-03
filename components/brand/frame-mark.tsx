import { cn } from "@/lib/utils";

/**
 * The marketing brand mark: a portrait 9:16 frame inside two crop marks — a
 * vertical short-drama shot being framed. Decorative; color via currentColor.
 */
export function FrameMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="square"
      aria-hidden="true"
      className={cn("shrink-0", className)}
    >
      <path d="M3 8V3h5" />
      <path d="M21 16v5h-5" />
      <rect x="8.625" y="6" width="6.75" height="12" rx="0.75" fill="currentColor" stroke="none" />
    </svg>
  );
}
