import { LoadingStatus } from "@/components/dashboard/loading-status";
import { Skeleton } from "@/components/ui/skeleton";

export default function AnalyzerLoading() {
  return (
    <div className="space-y-8" aria-busy="true" aria-live="polite">
      <LoadingStatus subject="analyzer" />
      <div className="space-y-2">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem] xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-5 rounded-xl border p-4">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-11 w-full lg:h-9" />
          <div className="grid gap-5 sm:grid-cols-2">
            <Skeleton className="h-11 w-full lg:h-9" />
            <Skeleton className="h-11 w-full lg:h-9" />
          </div>
          <Skeleton className="h-11 w-full lg:h-9" />
          <Skeleton className="h-64 w-full" />
          <div className="flex flex-col gap-3 sm:flex-row sm:justify-between">
            <Skeleton className="h-5 w-56 max-w-full" />
            <Skeleton className="h-11 w-full sm:w-56" />
          </div>
        </div>
        <Skeleton className="h-80 rounded-xl" />
      </div>
      <div className="space-y-3 rounded-xl border p-4">
        <Skeleton className="h-5 w-24" />
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-16 w-full" />
        ))}
      </div>
    </div>
  );
}
