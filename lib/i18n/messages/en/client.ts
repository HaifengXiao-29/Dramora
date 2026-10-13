/**
 * English strings that client components need (lib/i18n/client.tsx). Kept
 * separate from the server-only dictionaries so only this slice reaches the
 * browser; the root layouts pass the active locale's copy to the provider.
 */
export const enClient = {
  i18n: {
    /** Each language's own name: the same in every dictionary. */
    languageNames: { en: "English", "zh-CN": "中文" },
    switcher: {
      label: "Language",
      /** Accessible name of the control that switches to `{language}`. */
      switchTo: "Switch to {language}",
      current: "{language} (current)",
    },
    prompt: {
      label: "Language suggestion",
      question: "Switch to Chinese?",
      accept: "Switch to Chinese",
      dismiss: "Keep English",
    },
    settings: {
      title: "Language",
      description:
        "The language of menus, buttons and messages, on every device you sign in on. Generated stories and scripts keep the language you write in.",
      saved: "Language saved.",
      failed: "Couldn't change the language. Please try again.",
    },
  },
  /** The public site's error page (app/(site)/error.tsx, app/(site-zh)/error.tsx). */
  site: {
    error: {
      title: "Something went wrong",
      message: "Please try again. If the problem continues, come back later.",
      /** The error's digest goes in the tag; never the message or stack. */
      reference: "Reference: <ref>{digest}</ref>",
      retry: "Try again",
      home: "Go home",
    },
  },
};

export type ClientMessages = typeof enClient;
