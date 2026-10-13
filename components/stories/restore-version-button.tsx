"use client";

import { Loader2, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useAppI18n } from "@/lib/i18n/app-client";
import { t } from "@/lib/i18n/format";
import { restoreStoryVersionAction } from "@/lib/stories/actions";

type RestoreVersionButtonProps = {
  storyId: string;
  versionId: string;
  versionNumber: number;
  /** Why restoring isn't possible right now (e.g. a generation is running), or null. */
  disabledReason?: string | null;
};

/** Makes an earlier completed version current again (free; nothing is deleted). */
export function RestoreVersionButton({ storyId, versionId, versionNumber, disabledReason = null }: RestoreVersionButtonProps) {
  const m = useAppI18n().m.stories.restore;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const disabled = pending || disabledReason !== null;

  function restore() {
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof restoreStoryVersionAction>>;
      try {
        result = await restoreStoryVersionAction(storyId, versionId);
      } catch {
        toast.error(m.failed);
        return;
      }
      if (result.status === "error") {
        toast.error(result.message);
        return;
      }
      toast.success(t(m.restored, { number: versionNumber }));
      router.push(`/dashboard/stories/${storyId}`);
    });
  }

  return (
    <Button
      className="h-11 px-4 lg:h-8 lg:px-2.5"
      onClick={restore}
      disabled={disabled}
      aria-disabled={disabled}
      title={disabledReason ?? undefined}
    >
      {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Undo2 aria-hidden="true" />}
      {pending ? m.restoring : m.makeCurrent}
    </Button>
  );
}
