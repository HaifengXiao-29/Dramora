import { LoadingStatus } from "@/components/dashboard/loading-status";
import { Skeleton } from "@/components/ui/skeleton";

export default function EpisodeLoading() {
  return (
    <div className="space-y-8" aria-busy="true" aria-live="polite">
      <LoadingStatus subject="episode" />
      <div className="space-y-2">
        <Skeleton className="h-5 w-40 max-w-full" />
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-3">
            <Skeleton className="h-7 w-80 max-w-full" />
            <Skeleton className="h-5 w-64 max-w-full" />
          </div>
          <Skeleton className="h-11 w-48 max-w-full lg:h-8" />
        </div>
      </div>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_19rem] xl:grid-rows-[auto_1fr]">
        <div className="space-y-6 xl:col-start-1 xl:row-span-2 xl:row-start-1">
          <Skeleton className="h-28 rounded-xl" />
          <Skeleton className="h-11 w-72 max-w-full rounded-lg lg:h-8" />
          <Skeleton className="h-[32rem] rounded-xl" />
        </div>
        <Skeleton className="h-72 rounded-xl xl:col-start-2 xl:row-start-1" />
        <Skeleton className="h-64 rounded-xl xl:col-start-2 xl:row-start-2" />
      </div>
    </div>
  );
}
