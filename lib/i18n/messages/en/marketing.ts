/** Public site copy (app/(site), app/(site-zh); components/marketing/**). */
export const marketing = {
  shell: {
    skipToContent: "Skip to content",
  },
  seo: {
    /** "{title} · {brand}": every page title below the home page. */
    titleTemplate: "{title} · {brand}",
    /** The home page's title. */
    homeTitle: "{brand} — {tagline}",
    breadcrumbs: { home: "Home", tools: "Tools" },
    /** A tool's name in structured data, e.g. "ShortDrama AI Drama Analyzer". */
    toolAppName: "{brand} {tool}",
  },
};
