/**
 * The marketing links (lib/config/navigation.ts getMarketingNav). Its own
 * export: navigation.ts is client-safe and imports only this object.
 */
export const siteNav = {
  howItWorks: "How it works",
  tools: "Tools",
  pricing: "Pricing",
  faq: "FAQ",
  product: "Product",
  allTools: "All tools",
  /** Same verb as the sign-in page. */
  signIn: "Sign in",
  getStarted: "Get started",
};

/**
 * English copy: the `site` namespace (review item R-14) — the public site's
 * chrome (navigation, header, footer), the pricing and FAQ sections of the
 * home page and the 404 page. The client error page's strings are in
 * client.ts (`site.error`).
 */
export const site = {
  nav: siteNav,
  header: {
    /** Accessible name of the header's navigation landmark. */
    navLabel: "Main",
    /** Accessible name of the mobile menu's toggle button. */
    menu: "Menu",
  },
  footer: {
    /** Accessible name of the footer's navigation landmark. */
    navLabel: "Footer",
    columns: { product: "Product", tools: "Tools", account: "Account" },
    /** The screenplay-style sign-off under the brand (decorative; hidden from screen readers). */
    fadeOut: "FADE OUT.",
    copyright: "© {year} {brand}",
    /** Shown only while paid plans can be bought. */
    payments: "Payments are processed by Stripe.",
  },
  /** SC. 08 — credits and plans (components/marketing/pricing.tsx). */
  pricing: {
    slug: "Credits & plans",
    /** Two display lines. */
    headline: { first: "Every tool on every plan.", second: "Plans differ in credits." },
    intro:
      "Credits pay for the AI tools; creating and managing projects, and editing your scripts, doesn't use them. Every account starts with {credits} credits on signup.",
    paidOpen: "Paid plans add a monthly credit allowance. Start free, then upgrade from Billing whenever you need more.",
    paidClosed: "Paid plans aren't open yet — the prices below are planned.",
    /** The rates list's label: no paid tool live yet / every rate live / some live. */
    ratesHeading: {
      expected: "What credits will buy · Expected costs",
      live: "What credits buy",
      mixed: "What credits buy · Costs",
    },
    /** One line per credit-spending operation, by rate id; `{count}` is the outline's episodes per charge. */
    rates: {
      analyze: "Analyze a drama",
      story: "Generate a story",
      outline: "Generate a {count}-episode outline",
      character: "Regenerate one character",
      outlineEpisode: "Regenerate one outline episode",
      script: "Generate an episode script",
      scene: "Regenerate one scene",
      dialogue: "Rewrite one scene's dialogue",
    },
    /** Read by screen readers after each rate's amount. */
    creditsUnit: "credits",
    /** The example quantities are fixed; `{credits}` is their total (SEASON_EXAMPLE_CREDITS). */
    exampleSeason: "Example season: 1 story + 1 ten-episode outline + 10 episode scripts = <total>{credits} credits</total>.",
    expectedMayChange: "Expected costs may change before each tool launches.",
    noCreditTool: {
      first: "No tool spends credits yet — the {tool} will be the first.",
      none: "No tool spends credits yet.",
    },
    table: {
      caption: "Plans and credits",
      plan: "Plan",
      price: "Price",
      credits: "Credits",
      availability: "Availability",
    },
    availability: {
      available: "Available",
      upgrade: "Upgrade from Billing",
      closed: "Not open yet",
    },
    /** `{policy}` is plans.policy. */
    footnote: {
      open: "Prices in {currency}, billed monthly. {policy} Payments are processed by Stripe.",
      closed: "Prices in {currency}. Planned monthly prices; subject to change before paid plans open.",
    },
  },
  /** SC. 09 — straight answers (components/marketing/faq.tsx). */
  faq: {
    slug: "Questions",
    heading: "Straight answers.",
    lead: "Where the product is today, and what it won't do.",
    /** A tool named in a sentence, e.g. "the Drama Analyzer". */
    toolRef: "the {tool}",
    /** Where the tools stand (lib/config/release.ts); `{tools}` is a list of toolRef. */
    status: {
      live: { one: "{tools} is live.", other: "{tools} are live." },
      /** After a sentence about projects. */
      liveToo: { one: "{tools} is live too.", other: "{tools} are live too." },
      building: { one: "{tools} is in development.", other: "{tools} are in development." },
      /** By the number of tools in development, then the number planned. */
      buildingThenPlanned: {
        one: {
          one: "{building} is in development, and {planned} is planned after it.",
          other: "{building} is in development, and {planned} are planned after it.",
        },
        other: {
          one: "{building} are in development, and {planned} is planned after them.",
          other: "{building} are in development, and {planned} are planned after them.",
        },
      },
      planned: { one: "{tools} is planned.", other: "{tools} are planned." },
    },
    today: {
      question: "What can I do with {brand} today?",
      projects:
        "Create a project for each short-drama series — with a description, a genre and a status — and see every credit added or used in your credit history.",
    },
    free: {
      question: "Is it free to start?",
      answer: "Yes. Every account starts on the {plan} plan with {credits} credits on signup, and no card is required.",
      open: "Paid plans add a monthly credit allowance; you can upgrade from Billing at any time.",
      closed: "Paid plans aren't open yet, so there's nothing to pay.",
    },
    credits: {
      question: "How do credits work?",
      intro: "Each AI tool has a set credit cost, shown before you run it.",
      /** The Story Generator's further costs; `{block}` is the episodes per outline charge. */
      storySame:
        "In the {tool}, an outline costs {outline} per started block of {block} episodes, and regenerating one character or one episode costs {regenerate}.",
      storyDifferent:
        "In the {tool}, an outline costs {outline} per started block of {block} episodes, and regenerating one character costs {character} and one episode {episode}.",
      episode:
        "In the {tool}, rewriting a whole episode costs the same as writing it, regenerating one scene costs {scene}, and editing the script yourself is free.",
      refunds:
        "If a run fails, its credits are refunded automatically. Projects don't use credits. Every credit added or used appears in your credit history, and your balance can never go below zero.",
      noToolSpendsYet: "No tool spends credits yet — the {tool} will be the first.",
    },
    /** Asked only while the Story Generator is live and the Episode Generator isn't. */
    storyEpisodes: {
      question: "Does the {tool} write the episodes?",
      answer:
        "It outlines them: every episode gets a summary, a hook, a conflict, major events, an emotional objective and a cliffhanger, and you can regenerate the whole outline or a single episode. Full episode scripts and production breakdowns are planned for the {scenesTool}.",
    },
    viral: {
      question: "Will this make my drama go viral?",
      answer:
        "No tool can promise that. The goal is to help you understand storytelling structure — hooks, conflict, twists and cliffhangers — and apply it to your own ideas. Results depend on your content and audience.",
    },
    video: {
      question: "Does it generate video or voices?",
      /** Once the production breakdown is live. */
      answerLive:
        "No. {brand} is built for the story work, not video: the {tool} writes episode scripts and a production breakdown — locations, characters, dialogue, and visual and audio direction — for your crew or other tools, but it doesn't generate video, voices, images or music. Video generation, AI voices and auto-posting aren't part of the product.",
      /** Before that; `{status}` is where the tools stand. */
      answerLater:
        "Not today. {brand} is built for the story work, not video. {status} Video generation, AI voices and auto-posting aren't part of the product.",
    },
    analyzerLinks: {
      question: "Can the Analyzer read a TikTok or YouTube link?",
      answerLive:
        "No. It's built for text: paste a script, transcript or synopsis. It won't download, scrape or watch videos, and there's no integration with TikTok, YouTube Shorts or Instagram Reels — the platforms this vertical, serialized format is made for.",
      answerBuilding:
        "No. It's being built for text: paste a script, transcript or synopsis. It won't download, scrape or watch videos, and there's no integration with TikTok, YouTube Shorts or Instagram Reels — the platforms this vertical, serialized format is made for.",
    },
    team: {
      question: "Can my team share a workspace?",
      answer: "Not today. Accounts are individual, and each series lives in its own project.",
    },
  },
  /** The 404 page (app/(site)/not-found.tsx, app/(site-zh)/not-found.tsx, app/global-not-found.tsx). */
  notFound: {
    title: "Page not found",
    message: "The page you're looking for doesn't exist or has moved.",
    home: "Go home",
    /** The global 404's link to the other language's home page. */
    otherHome: "Go to the Chinese home page",
  },
};
