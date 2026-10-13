"use client";

import { X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useState, useSyncExternalStore, useTransition } from "react";

import { setLocaleAction } from "@/lib/i18n/actions";
import { hasLocaleCookie, prefersChinese } from "@/lib/i18n/browser";
import { localizedPath, splitLocalePath } from "@/lib/i18n/config";
import type { ClientMessages } from "@/lib/i18n/messages/en/client";

const DISMISSED_KEY = "dramora.locale-prompt";

type PromptMessages = ClientMessages["i18n"]["prompt"];

function dismissedBefore(): boolean {
  try {
    return window.localStorage.getItem(DISMISSED_KEY) === "dismissed";
  } catch {
    return false;
  }
}

/** Whether to offer Chinese: no language choice yet, not dismissed before, and Chinese before English in the browser. */
function shouldOffer(): boolean {
  if (hasLocaleCookie() || dismissedBefore()) return false;
  const languages = navigator.languages?.length ? navigator.languages : [navigator.language];
  return prefersChinese(languages);
}

const subscribe = () => () => undefined;

function rememberDismissal() {
  try {
    window.localStorage.setItem(DISMISSED_KEY, "dismissed");
  } catch {
    // Storage blocked: the prompt shows again on the next visit, never more than once per page.
  }
}

/**
 * "切换到中文？" (review item R-14): on English public pages and the auth
 * pages, offered once to a visitor whose browser lists Chinese before English
 * and who has no language cookie yet. Decided in the browser after load, so
 * the static page is the same for everyone and crawlers never see or follow
 * it; never a redirect. Dismissing it is remembered in localStorage.
 *
 * `messages` are the Chinese prompt strings (it speaks Chinese on an English
 * page); `variant` says how accepting applies: open the /zh version of a
 * public page, or re-render an auth page.
 */
export function LocalePrompt({ messages, variant }: { messages: PromptMessages; variant: "public" | "app" }) {
  // The server (and hydration) never offers it — it can't know the browser's languages; the browser decides after.
  const offered = useSyncExternalStore(subscribe, shouldOffer, () => false);
  const [closed, setClosed] = useState(false);
  const [pending, startTransition] = useTransition();
  const pathname = usePathname() ?? "/";

  if (!offered || closed) return null;

  const accept = () =>
    startTransition(async () => {
      const result = await setLocaleAction("zh-CN").catch(() => ({ ok: false as const }));
      if (variant === "public") {
        window.location.assign(localizedPath("zh-CN", splitLocalePath(pathname).path));
        return;
      }
      if (result.ok) window.location.reload();
      else setClosed(true);
    });

  const dismiss = () => {
    rememberDismissal();
    setClosed(true);
  };

  return (
    <div
      data-slot="locale-prompt"
      role="region"
      aria-label={messages.label}
      lang="zh-CN"
      className="fixed inset-x-4 bottom-4 z-50 flex flex-wrap items-center gap-3 rounded-md border bg-background p-3 text-sm text-foreground shadow-lg sm:inset-x-auto sm:left-4 sm:max-w-sm"
    >
      <p className="min-w-0 flex-1 font-medium">{messages.question}</p>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={accept}
          disabled={pending}
          className="inline-flex h-9 items-center rounded-sm bg-primary px-3 font-medium text-primary-foreground hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-60"
        >
          {messages.accept}
        </button>
        <button
          type="button"
          onClick={dismiss}
          aria-label={messages.dismiss}
          className="inline-flex size-9 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
