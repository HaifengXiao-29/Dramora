"use client";

import { Loader2, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";

import { episodePath } from "@/components/episodes/labels";
import { Button } from "@/components/ui/button";
import { restoreEpisodeVersionAction } from "@/lib/episodes/actions";
import { useAppI18n } from "@/lib/i18n/app-client";
import { t } from "@/lib/i18n/format";

type RestoreEpisodeVersionButtonProps = {
  storyId: string;
  episodeNumber: number;
  versionId: string;
  versionNumber: number;
  /** Why restoring isn't possible right now (e.g. a script change is running), or null. */
  disabledReason?: string | null;
};

/** Makes an earlier completed version of the script current again (free; nothing is deleted). */
export function RestoreEpisodeVersionButton({
  storyId,
  episodeNumber,
  versionId,
  versionNumber,
  disabledReason = null,
}: RestoreEpisodeVersionButtonProps) {
  const router = useRouter();
  const copy = useAppI18n().m.episodes.restore;
  const [pending, startTransition] = useTransition();
  const disabled = pending || disabledReason !== null;

  function restore() {
    startTransition(async () => {
      let result: Awaited<ReturnType<typeof restoreEpisodeVersionAction>>;
      try {
        result = await restoreEpisodeVersionAction(storyId, episodeNumber, versionId);
      } catch {
        toast.error(copy.failed);
        return;
      }
      if (result.status === "error") {
        toast.error(result.message);
        return;
      }
      toast.success(t(copy.restored, { number: versionNumber }));
      router.push(episodePath(storyId, episodeNumber));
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
      {pending ? copy.restoring : copy.makeCurrent}
    </Button>
  );
}
