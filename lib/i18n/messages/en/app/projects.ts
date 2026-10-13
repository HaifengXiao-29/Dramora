/**
 * English copy: `app.projects` — the Projects pages and components (review item R-14, phase 2).
 *
 * A project's name and description, and the titles of its analyses and
 * stories, are data and are shown as stored. Genre and status names come from
 * `labels` (lib/i18n/app.ts genreDisplay / projectStatusDisplay); costs are
 * dashboard.costs.
 */
export const projects = {
  /** app/(app)/dashboard/projects/page.tsx */
  list: {
    title: "Projects",
    description: "Organize your short-drama ideas, stories, and episodes.",
    newProject: "New project",
    emptyTitle: "No projects yet",
    emptyDescription: "Create your first short-drama project to get started.",
    create: "Create a project",
    count: { one: "{count} project", other: "{count} projects" },
  },

  /** app/(app)/dashboard/projects/new/page.tsx */
  new: {
    title: "New project",
    description: "Start a new short-drama production. You can change these details later.",
    submit: "Create project",
    pending: "Creating…",
    cancel: "Cancel",
  },

  /** app/(app)/dashboard/projects/[id]/not-found.tsx (and the page title of a project that isn't found). */
  notFound: {
    title: "Project not found",
    description: "It may have been deleted, or you may not have access to it.",
    back: "Back to Projects",
  },

  /** app/(app)/dashboard/projects/[id]/page.tsx */
  detail: {
    noGenre: "No genre",
    /** A row's or the header's last change ({date} is a relative date). */
    updated: "Updated <time>{date}</time>",
    tabs: {
      overview: "Overview",
      analyses: "Analyses",
      stories: "Stories",
      episodes: "Episodes",
      media: "Media",
    },
    overview: {
      descriptionHeading: "Description",
      noDescription: "No description yet. Use Edit to add one.",
      nextStepsHeading: "Next steps",
      /** {cost}: dashboard.costs.analysis. */
      analyze: { title: "Analyze a drama", description: "Study a reference drama's hooks, twists and pacing. {cost}." },
      /** {cost}: dashboard.costs.story. */
      story: { title: "Create a story", description: "Develop this idea into a story bible and an episode outline. {cost}." },
      detailsHeading: "Details",
      details: {
        genre: "Genre",
        status: "Status",
        created: "Created",
        lastUpdated: "Last updated",
      },
      notSet: "Not set",
    },
    /** "{cost}, shown before you run it." after a tab's cost ({cost}: a dashboard.costs entry). */
    costNote: "{cost}, shown before you run it.",
    analyses: {
      heading: "Analyses",
      description: "Reference dramas analyzed for this project, newest first.",
      analyze: "Analyze a drama for this project",
      loadFailed: "We couldn't load this project's analyses. Please refresh to try again.",
      emptyTitle: "No analyses yet",
      /** {cost}: dashboard.costs.analysis. */
      emptyDescription:
        "Paste the script, transcript or synopsis of a drama you're studying and keep its analysis with this project. {cost}.",
    },
    stories: {
      heading: "Stories",
      description: "Story bibles and episode outlines for this project, newest first.",
      create: "Create a story for this project",
      loadFailed: "We couldn't load this project's stories. Please refresh to try again.",
      emptyTitle: "No stories yet",
      /** {cost}: dashboard.costs.story. */
      emptyDescription: "Write a short brief and turn it into a story bible, then an episode-by-episode outline. {cost}.",
      /** A story's episode count (the English has no singular: "1 episodes", as before). */
      episodes: "{count} episodes",
      viewAll: "View all stories",
    },
    episodes: {
      heading: "Episode scripts",
      description: "Scene-by-scene scripts with a production breakdown, written from your stories' outlines.",
      openLatestStory: "Open the latest story",
      createStory: "Create a story for this project",
      loadFailed: "We couldn't load this project's stories. Please refresh to try again.",
      emptyTitle: "No episode scripts yet",
      /** {cost}: dashboard.costs.episode. */
      emptyWithStory:
        "Open one of this project's stories (see Stories) and pick an episode from its outline to write its script. {cost}.",
      emptyWithoutStory:
        "Episode scripts are written from a story's outline. Create a story for this project first, then pick an episode to script. {cost}.",
      /** {cost}: dashboard.costs.episode. */
      costNote:
        "{cost}, shown before you run it. To script another episode, open its story and pick the episode from the outline.",
      scripted: "{count} of {total} episodes scripted",
      storyLoadFailed: "We couldn't load this story's episode scripts. Please refresh to try again.",
      episode: "Episode {number}",
      generating: "Generating",
      script: "Script",
      truncated:
        "Showing scripts from this project's newest stories. Older stories' scripts are on each story's page (see Stories).",
    },
  },

  /** components/projects/project-card.tsx */
  card: {
    noDescription: "No description yet.",
    noGenre: "No genre",
    updated: "Updated <time>{date}</time>",
    open: "Open",
    /** The Open link's accessible name (starts with the visible word). */
    openLabel: "Open {name}",
  },

  /** components/projects/project-form.tsx */
  form: {
    name: "Name",
    namePlaceholder: "e.g. The Forged Wedding",
    description: "Description <optional>(optional)</optional>",
    descriptionPlaceholder: "What is this drama about?",
    genre: "Genre <optional>(optional)</optional>",
    genrePlaceholder: "Select a genre",
    status: "Status",
  },

  /** components/projects/edit-project-dialog.tsx */
  editDialog: {
    trigger: "Edit",
    /** The icon trigger's accessible name. */
    triggerLabel: "Edit {name}",
    title: "Edit project",
    description: "Update the details of this project.",
    submit: "Save changes",
    pending: "Saving…",
    cancel: "Cancel",
    /** Toast when the action's answer has no message of its own. */
    updated: "Project updated.",
  },

  /** components/projects/delete-project-dialog.tsx and delete-copy.ts */
  deleteDialog: {
    trigger: "Delete",
    /** The icon trigger's accessible name. */
    triggerLabel: "Delete {name}",
    title: "Delete this project?",
    /** deleteProjectDescription ({name} is the project's name). */
    description:
      "“{name}” will be deleted. Its analyses, stories and episode scripts are kept and stay in your account without a project. This cannot be undone.",
    cancel: "Cancel",
    submit: "Delete project",
    pending: "Deleting…",
    /** Toast when the action's answer has no message of its own. */
    failed: "Could not delete the project.",
  },
};
