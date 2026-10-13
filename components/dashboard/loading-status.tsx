"use client";

import type { AppMessages } from "@/lib/i18n/app";
import { useAppI18n } from "@/lib/i18n/app-client";

export type LoadingSubject = keyof AppMessages["shell"]["loading"];

/**
 * What screen readers hear while a loading.tsx skeleton shows ("Loading
 * settings…"), in the page's language. A client component so the loading
 * files stay synchronous: they render inside the app's root layout, whose
 * AppMessagesProvider has the request's language.
 */
export function LoadingStatus({ subject = "page" }: { subject?: LoadingSubject }) {
  const { m } = useAppI18n();
  return <span className="sr-only">{m.shell.loading[subject]}</span>;
}
