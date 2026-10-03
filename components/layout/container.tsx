import { cn } from "@/lib/utils";

export function Container({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("mx-auto w-full max-w-[80rem] px-4 sm:px-6 lg:px-10", className)}
      {...props}
    />
  );
}
