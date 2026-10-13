"use client";

import { Eye, EyeOff } from "lucide-react";
import { useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { useAppI18n } from "@/lib/i18n/app-client";
import { rich } from "@/lib/i18n/rich";

/**
 * "Hide" for the getting-started guide: a per-browser convenience only, kept
 * in localStorage. Storage can be unavailable (private windows, blocked site
 * data), so every access is guarded and hiding still works for the visit.
 * Hiding is always reversible: a "Show" button takes the guide's place.
 */
const STORAGE_KEY = "dashboard.getting-started.hidden";

/**
 * Focus targets: the guide's heading when it comes back (its id is spelled out
 * in onboarding-guide.tsx — a server component gets client references, not
 * values, for this module's exports), the restore button when it goes.
 */
const GUIDE_HEADING_ID = "getting-started-heading";
const SHOW_GUIDE_BUTTON_ID = "show-getting-started";
/** Long enough to read and reach by keyboard; the Show button remains afterwards. */
export const UNDO_TOAST_DURATION_MS = 10_000;

/** One Undo toast at a time; dismissed once the guide is back. */
const UNDO_TOAST_ID = "getting-started-hidden";

const listeners = new Set<() => void>();
/** In-memory fallback when storage can't be written. */
let memoryHidden: boolean | null = null;

function readHidden(): boolean {
  if (memoryHidden !== null) return memoryHidden;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeHidden(hidden: boolean) {
  memoryHidden = hidden;
  try {
    if (hidden) window.localStorage.setItem(STORAGE_KEY, "1");
    else window.localStorage.removeItem(STORAGE_KEY);
    memoryHidden = null;
  } catch {
    // Keep the in-memory value for this visit.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Hiding in another tab hides it here too.
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/**
 * The server can't know what this browser chose, so it renders the guide (the
 * common case) and it's in the HTML from the start: only browsers that hid it
 * see it collapse after hydration. React hydrates with this snapshot and then
 * re-renders with the browser's, so there is no hydration mismatch.
 */
const serverSnapshot = () => false;

export function useGuideHidden(): boolean {
  return useSyncExternalStore(subscribe, readHidden, serverSnapshot);
}

/** Renders the guide, or the button that brings it back when this browser hid it. */
export function OnboardingVisibility({ children }: { children: React.ReactNode }) {
  const hidden = useGuideHidden();
  return hidden ? <ShowGuideButton /> : children;
}

/**
 * Hides the guide. Hiding is reversible at any time through the "Show getting
 * started guide" button that takes the guide's place (so no time limit applies,
 * WCAG 2.2.1); the Undo toast is a shortcut and closes on its own like other
 * toasts, so it doesn't follow the user across pages. The toast speaks the
 * page's language (`i18n`, English by default).
 */
export function hideGuide(i18n: AppI18n = EN_APP) {
  const m = i18n.m.dashboard.guide;
  // Render now, so focus can move to the button that took the guide's place.
  flushSync(() => writeHidden(true));
  const target = document.getElementById(SHOW_GUIDE_BUTTON_ID) ?? document.getElementById("main");
  target?.focus({ preventScroll: true });
  toast.success(m.hidden, {
    id: UNDO_TOAST_ID,
    duration: UNDO_TOAST_DURATION_MS,
    closeButton: true,
    action: { label: m.undo, onClick: () => showGuide() },
  });
}

/** Shows the guide again and moves focus to its heading (or the main region). */
export function showGuide() {
  flushSync(() => writeHidden(false));
  toast.dismiss(UNDO_TOAST_ID);
  (document.getElementById(GUIDE_HEADING_ID) ?? document.getElementById("main"))?.focus();
}

/** The rest of the Hide button's name, for screen readers. */
const SR_ONLY = { sr: (text: string) => <span className="sr-only">{text}</span> };

/*
 * HideGuideButton and ShowGuideButton stay plain functions without hooks (a
 * test calls them directly to reach their click handlers): the buttons inside
 * read the page's language and hand it to `onClick`, so the toast speaks it too.
 */

function HideButton({ onClick }: { onClick: (i18n: AppI18n) => void }) {
  const i18n = useAppI18n();
  return (
    <Button variant="ghost" size="sm" onClick={() => onClick(i18n)}>
      <EyeOff aria-hidden="true" />
      {rich(i18n.m.dashboard.guide.hide, SR_ONLY)}
    </Button>
  );
}

function ShowButton({ onClick }: { onClick: () => void }) {
  const { m } = useAppI18n();
  return (
    <Button id={SHOW_GUIDE_BUTTON_ID} variant="outline" size="sm" onClick={() => onClick()}>
      <Eye aria-hidden="true" />
      {m.dashboard.guide.show}
    </Button>
  );
}

export function HideGuideButton() {
  return <HideButton onClick={hideGuide} />;
}

export function ShowGuideButton() {
  return (
    <div>
      <ShowButton onClick={() => showGuide()} />
    </div>
  );
}
