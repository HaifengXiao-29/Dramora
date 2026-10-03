"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";
import { toast } from "sonner";

import { NOTICE_PARAM, getNoticeMessage } from "@/lib/notices";

/** Shows the `?notice=` toast once, then removes the parameter from the URL. */
export function FlashToast() {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const shown = useRef<string | null>(null);

  const code = searchParams.get(NOTICE_PARAM);

  useEffect(() => {
    const message = getNoticeMessage(code);
    if (!code || shown.current === `${pathname}?${code}`) return;
    shown.current = `${pathname}?${code}`;

    if (message) toast.success(message);

    // Drop the parameter without a refetch so a reload doesn't repeat it.
    const params = new URLSearchParams(searchParams.toString());
    params.delete(NOTICE_PARAM);
    const query = params.toString();
    window.history.replaceState(null, "", query ? `${pathname}?${query}` : pathname);
  }, [code, pathname, searchParams]);

  return null;
}
