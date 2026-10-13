"use client";

import { createContext, useContext, type ReactNode } from "react";

import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/config";
import { enClient, type ClientMessages } from "@/lib/i18n/messages/en/client";

/**
 * The client slice of the dictionary (lib/i18n/messages/<locale>/client.ts)
 * for client components. Each root layout mounts the provider with the
 * active locale's slice; without one (tests, a stray tree) components get
 * English, which is the slice already in the bundle.
 */
type ClientI18n = { locale: Locale; messages: ClientMessages };

const ClientI18nContext = createContext<ClientI18n>({ locale: DEFAULT_LOCALE, messages: enClient });

export function MessagesProvider({
  locale,
  messages,
  children,
}: {
  locale: Locale;
  messages: ClientMessages;
  children: ReactNode;
}) {
  return <ClientI18nContext.Provider value={{ locale, messages }}>{children}</ClientI18nContext.Provider>;
}

/** The active locale's client strings. */
export function useClientMessages(): ClientMessages {
  return useContext(ClientI18nContext).messages;
}

/** The active locale (the page's; never the browser's). */
export function useLocale(): Locale {
  return useContext(ClientI18nContext).locale;
}
