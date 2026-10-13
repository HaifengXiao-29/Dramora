/**
 * English copy: `app.shell` — the dashboard shell: navigation, breadcrumbs, header, sidebar, user menu, skip link, loading states and page-title template (review item R-14, phase 2).
 */
export const shell = {
  /** The dashboard's default page title (app/(app)/dashboard/layout.tsx; the title template appends the product name). */
  title: "Dashboard",
  /** The skip link at the top of every dashboard page. */
  skipToContent: "Skip to content",
  /**
   * The sidebar's sections, by DASHBOARD_NAV key (lib/config/app-navigation.ts).
   * The English equals each item's `label`.
   */
  nav: {
    dashboard: "Dashboard",
    projects: "Projects",
    analyzer: "Analyzer",
    stories: "Stories",
    credits: "Credits",
    billing: "Billing",
    settings: "Settings",
  },
  sidebar: {
    /** The sidebar navigation's accessible name. */
    label: "Main",
    /** The visible badge on an unreleased section (hidden from screen readers)… */
    soon: "Soon",
    /** …and what screen readers hear after the section's name instead. */
    comingSoon: "(coming soon)",
  },
  header: {
    /** The breadcrumb trail's accessible name. */
    breadcrumb: "Breadcrumb",
  },
  /** Breadcrumb crumbs below a section (getBreadcrumbs; the sections use `nav`). */
  breadcrumbs: {
    /** /billing/success, under Billing. */
    checkoutComplete: "Checkout complete",
    /** /billing/cancel, under Billing. */
    checkoutCanceled: "Checkout canceled",
    story: "Story",
    /** An episode page ({number}: the episode number from the URL). */
    episode: "Episode {number}",
    newProject: "New project",
    projectDetails: "Project details",
    analysis: "Analysis",
    newStory: "New story",
    /** Any other page below a section. */
    details: "Details",
  },
  /** The drawer that holds the sidebar below `lg`. */
  mobileNav: {
    open: "Open navigation",
    /** The drawer's title and description (screen readers only). */
    title: "Navigation",
    description: "Main navigation and account menu",
  },
  userMenu: {
    /** The menu button's accessible name ({name}: the visible display name, email or fallback). */
    label: "Account menu for {name}",
    /** Shown when the account has neither a display name nor an email. */
    fallbackName: "Account",
    /** The accessible name when the button shows fallbackName ({name}: fallbackName). */
    fallbackLabel: "Account menu for {name}",
  },
  /** What screen readers hear while a page loads (its loading.tsx skeleton). */
  loading: {
    page: "Loading…",
    analysis: "Loading analysis…",
    analyzer: "Loading the analyzer…",
    billing: "Loading billing…",
    credits: "Loading credits…",
    project: "Loading project…",
    projects: "Loading projects…",
    settings: "Loading settings…",
    episode: "Loading episode…",
    story: "Loading story…",
    stories: "Loading stories…",
  },
};
