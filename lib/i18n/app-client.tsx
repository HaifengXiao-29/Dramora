"use client";

import { createContext, useContext, type ReactNode } from "react";

import { EN_APP, type AppI18n, type AppMessages } from "@/lib/i18n/app";
import type { Locale } from "@/lib/i18n/config";

/**
 * The app's strings for client components (review item R-14, phase 2). The
 * app's root layout (app/(app)/layout.tsx) mounts the provider with the
 * request language's `app` slice; without one (a test, a stray tree)
 * components read English, the copy they showed before.
 */
const AppI18nContext = createContext<AppI18n>(EN_APP);

export function AppMessagesProvider({
  locale,
  messages,
  children,
}: {
  locale: Locale;
  /** The locale's `app` slice; omitted for English, which the bundle already holds (EN_APP). */
  messages?: AppMessages;
  children: ReactNode;
}) {
  return <AppI18nContext.Provider value={{ locale, m: messages ?? EN_APP.m }}>{children}</AppI18nContext.Provider>;
}

/** The app's strings in the page's language (pass it on to label helpers as `i18n`). */
export function useAppI18n(): AppI18n {
  return useContext(AppI18nContext);
}
