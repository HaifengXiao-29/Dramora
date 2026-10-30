/**
 * English copy: `app.episodes` — the Episode Generator (分集编剧) pages and components (review item R-14, phase 2).
 *
 * The screenplay itself (lib/episodes/screenplay.ts, its scene headings and
 * markers such as [VISUAL]) is stored and exported text, never copy: it stays
 * as written. Download file names stay as they are too (scriptFileName).
 */
export const episodes = {
  // ------------------------------------------------ components/episodes/labels.ts

  /** What a script change writes, listed in its dialog (EPISODE_INCLUDES and the scene dialogs). */
  includes: {
    episode: {
      hookAndObjective: "An opening hook and the episode's objective",
      scenes: "Short scenes with location, time of day and characters",
      dialogue: "Action and concise dialogue with emotional direction",
      direction: "Visual and audio direction, transitions and scene hooks",
      cliffhanger: "An ending cliffhanger",
    },
    scene: {
      setting: "Location, time of day and characters",
      actionAndDialogue: "Action and dialogue with emotional direction",
      direction: "Visual and audio direction, transition and scene hook",
    },
    dialogue: {
      words: "New words for each dialogue line, said by the same characters",
      delivery: "Emotional and delivery direction for each line",
    },
  },
  /** The paid script changes' dialogs (episodeDialogCopy, sceneDialogCopy). */
  dialogs: {
    write: {
      title: "Write episode {number}'s script",
      description: "Writes the screenplay and its production breakdown from the story and this episode's outline.",
      confirmLabel: "Write script",
      directionPlaceholder: "e.g. Open on the wedding toast, and keep the dialogue sharp and short",
    },
    rewrite: {
      title: "Rewrite episode {number}?",
      description:
        "Writes a new script for this episode from the story and its current outline. The current version stays in the version history.",
      confirmLabel: "Rewrite episode",
      directionPlaceholder: "e.g. Open on the slap, and give the rival the last word",
    },
    scene: {
      title: "Regenerate scene {number}?",
      description:
        "Rewrites this scene to fit the scenes around it. The rest of the script stays the same, and the current version stays in the version history.",
      confirmLabel: "Regenerate scene",
      directionPlaceholder: "e.g. Make the confrontation quieter and colder",
    },
    dialogue: {
      title: "Regenerate the dialogue in scene {number}?",
      description:
        "Rewrites only what the characters say in this scene. Action, staging and directions stay the same, and the current version stays in the version history.",
      confirmLabel: "Regenerate dialogue",
      directionPlaceholder: "e.g. Make her answers shorter and colder",
    },
  },
  /** NO_DIALOGUE_REASON: why a scene's dialogue can't be rewritten. */
  noDialogueReason: "This scene has no dialogue.",
  /** TEXT_EDITS_WARNING: generated changes start from the breakdown, not the edited text. */
  textEditsWarning:
    "The current version has text edits. The new version is built from the production breakdown, not your edited text, so it won't include those edits — earlier versions keep them.",
  /** episodeStateLabel: where the script stands (badges). */
  state: {
    empty: "No script",
    writing: "Writing…",
    version: "Version {number}",
    ready: "Script ready",
  },
  /** episodeVersionLabel: what a version is. */
  versionLabel: {
    written: "Written by AI",
    rewritten: "Rewritten by AI",
    scene: "Regenerated scene {number}",
    anyScene: "Regenerated a scene",
    dialogue: "Regenerated dialogue in scene {number}",
    anyDialogue: "Regenerated a scene's dialogue",
    edit: "Edited script",
  },
  /** episodeWorkingLabel: what is happening while a change runs. */
  working: {
    write: "Writing the script",
    rewrite: "Rewriting the script",
    scene: "Regenerating scene {number}",
    anyScene: "Regenerating a scene",
    dialogue: "Rewriting the dialogue in scene {number}",
    anyDialogue: "Rewriting a scene's dialogue",
    edit: "Saving your edit",
  },
  /** episodeCreditOutcome: what a change cost ({amount} is a credit amount, e.g. "10 credits"). */
  creditOutcome: {
    notCharged: {
      label: "Not charged",
      description: "You weren't charged for this attempt — any credits taken were refunded.",
    },
    refundPending: {
      label: "Refund pending",
      description: "A refund of {amount} for this attempt is pending and is retried automatically.",
    },
    free: { label: "Free", description: "Edits are free." },
    processing: "{amount} charged. They're refunded automatically if the change doesn't finish.",
    charged: "{amount} charged.",
  },

  // ------------------------------------------------------------------ pages

  /** The episode workspace (app/(app)/dashboard/stories/[id]/episodes/[number]/page.tsx). */
  page: {
    notFoundTitle: "Episode not found",
    /** The browser title with the script's (or outline's) title. */
    titleWithName: "Ep. {number} · {title}",
    /** An episode's name: the page heading, the browser title without a title, the previous/next links. */
    episode: "Episode {number}",
    unavailableReason:
      "The Episode Generator isn't available here: no AI provider is configured in this environment. Nothing will be charged.",
    runningReason: "A script change is already running for this episode. Wait for it to finish, then try again.",
    /** The status line for screen readers ({label} is what is happening). */
    announcement: {
      working: "{label}…",
      failed: "The last change didn't complete.",
      current: "Version {number} is current.",
      none: "No script yet.",
    },
    /** Screen-reader lead of the back link (the story's title follows). */
    backToStory: "Back to the story:",
    updated: "Updated <time>{date}</time>",
    balanceUnavailable: "Balance unavailable",
    balance: "Balance: <amount>{amount}</amount>",
    otherEpisodes: "Other episodes",
    versionMissing: "That version isn't available — it may not have completed. Showing the current version.",
    /** Names in the script one character away from a name the story established (lib/episodes/continuity.ts). */
    nameCheck: {
      title: "Possible name mix-up",
      item: "The script says “{written}”, one letter away from “{known}” in the story. The same person?",
      hint: "If it's a mistake, edit the script (free) or rewrite the scene.",
    },
    viewing: {
      title: "You're viewing version {number}",
      titleWithCurrent: "You're viewing version {number} (the current version is {current})",
      description: "It's read-only. Make it current to keep working from it — that's free, and nothing is deleted.",
      backToCurrent: "Back to current version",
    },
    unavailable: {
      title: "Script writing isn't available here",
      description:
        "No AI provider is configured in this environment, so scripts can't be written or regenerated. You can still edit, copy and download scripts and browse versions. Nothing will be charged.",
    },
    storyChanged:
      "The story has changed since this script was written. Rewrite the episode to use the latest story and outline — or keep this script as it is.",
    /** Under the script's heading ({change} is what the version is, e.g. "Written by AI"). */
    meta: {
      current: "Version {number} · {change} · current",
      viewing: "Version {number} · {change} (read-only)",
    },
    unreadable: {
      title: "This version can't be displayed",
      description: "It was saved in a format this version of the app can't read. Your other versions are unaffected.",
    },
  },
  /** The episode's not-found page. */
  notFound: {
    title: "Episode not found",
    description: "It isn't in the story's current episode outline, or the story isn't available to you.",
    backToStory: "Back to the story",
    backToStories: "Back to Stories",
  },

  // ------------------------------------------------------------- components

  /** EmptyScript: no script yet. */
  emptyScript: {
    heading: "No script yet",
    intro:
      "Turn episode {number}'s outline into a production-ready screenplay for short vertical drama, written with the story's characters and world.",
    whatYouGet: "What you get",
    afterwards: "You can then edit the script for free, regenerate single scenes or their dialogue, and copy or download it.",
    trigger: "Write script",
    insufficient: "Not enough credits to write this script. <hint></hint>",
  },
  /** Cost and balance lines (the empty script and the dialogs). */
  cost: {
    costs: "Costs <amount>{amount}</amount>",
    cost: "Cost: <amount>{amount}</amount>",
    youHave: "You have <amount>{amount}</amount>",
    balanceUnavailable: "Balance unavailable",
  },
  /** EpisodeProcessing: a change is running. */
  processing: {
    heading: "{label}…",
    slowHeading: "This is taking longer than usual",
    description:
      "This usually takes a minute or two. This page updates on its own — you can also leave and come back. Other changes to this episode's script are paused until it finishes.",
    slowDescription:
      "If the change doesn't finish, it's marked as failed and your credits are refunded automatically. You won't be charged twice.",
    checking: "Checking…",
    checkAgain: "Check again",
  },
  /** EpisodeVersionHistory. */
  history: {
    heading: "Version history",
    intro:
      "Every script, rewrite, regeneration and edit is kept as a version — there's nothing extra to save. The current version is the one you see, copy and download. View an earlier version to make it current again — that's free.",
    empty: "No versions yet.",
    listLabel: "Script versions, newest first",
    limit: "Showing the latest {count} changes.",
    version: "Version {number}",
    inProgress: "In progress",
    failedAttempt: "Failed attempt",
    current: "Current",
    viewing: "Viewing",
    writing: "Writing",
    failed: "Failed",
    /** Screen-reader lead of the version's direction (the direction follows, in quotes). */
    yourDirection: "Your direction:",
    /** The direction as the user wrote it, in quotes. */
    quoted: "“{text}”",
    /** The link's accessible name ({name} is the row's name, e.g. "Version 3"). */
    viewLabel: "View {name}",
    view: "View",
  },
  /** FailedChange: the latest AI change failed. */
  failedChange: {
    title: "The last change didn't complete",
    /** {change}: what was attempted; {failure}: why it failed; {outcome}: what it cost; {next}: what to do. */
    summary: "{change}: {failure} {outcome} {next}",
    unchanged: "Your script is unchanged — you can try again.",
    tryAgainHint: "You can try again.",
    insufficient: "Trying again costs {cost} and you have {balance}. <hint></hint>",
    trigger: "Try again",
    /** What "Try again" applies to, for its accessible name ({change} is what was attempted). */
    triggerContext: "({change})",
  },
  /** GenerateEpisodeDialog and its provider. */
  dialog: {
    connectionError:
      "We couldn't confirm the script change — the connection may have dropped. Check the version history, or try again: retrying the same request won't charge you twice.",
    fallbackError: "Something went wrong while writing the script. Please try again.",
    success: "Script written.",
    defaultPlaceholder: "e.g. More tension in the confrontation, and a sharper cliffhanger",
    /** The trigger's accessible name: the visible text, what it applies to, the cost. */
    triggerLabel: "{label} · {cost}",
    triggerLabelWithContext: "{label} {context} · {cost}",
    writing: "Writing…",
    writingWithContext: "Writing {context}…",
    includes: "This will write:",
    direction: "Direction <optional>(optional)</optional>",
    directionHint: "Tell the writer what to change. The story and this episode's outline are always used.",
    count: "{count} / {max} characters",
    notEnoughCredits: "Not enough credits",
    insufficient: "This costs {cost} and you have {balance}. <hint></hint>",
    runningTitle: "Writing… this usually takes a minute or two.",
    runningDescription:
      "You can close this window or leave the page and come back — the new version appears in the version history. If it fails, your credits are refunded automatically.",
    close: "Close",
    cancel: "Cancel",
    confirm: "{label} · {cost}",
    elapsed: "Elapsed {time}",
  },
  /** EpisodeScriptView. */
  scriptView: {
    heading: "Script",
    editingHeading: "Editing the script",
    editedByYou: "Edited by you",
    aiGenerated: "AI-generated",
    edit: "Edit script",
    rewrite: "Rewrite episode",
    tabsLabel: "Script views",
    scriptTab: "Script",
    breakdownTabShort: "Breakdown",
    breakdownTab: "Production breakdown",
    /** Above the screenplay ({note}: includesEdits or editHint). */
    screenplayIntro: "Screenplay for short vertical drama. {note}",
    includesEdits: "Includes your edits.",
    editHint: "Edit it to make it yours — saving is free.",
    copy: "Copy script",
    downloadText: "Download .txt",
    downloadJson: "Download .json",
    breakdownIntro:
      "Scene by scene: location, time, characters, action, dialogue, and visual and audio direction — structured for production.",
    fromGenerated: {
      title: "From the generated version this edit is based on",
      withVersion:
        "This breakdown is version {number}'s, as the AI wrote it. Your text edits aren't reflected here — the Script tab has them.",
      withoutVersion:
        "This breakdown is the generated version's, as the AI wrote it. Your text edits aren't reflected here — the Script tab has them.",
    },
    unreadable: {
      title: "The production breakdown can't be displayed",
      description: "It was saved in a format this version of the app can't read. The script text is unaffected.",
    },
    /** Below the controls when the balance is low ({have}: the balance; {episode}, {scene}: costs). */
    lowBalance:
      "You have {have}: rewriting the episode costs {episode} and regenerating a scene or its dialogue {scene}. Editing is free. <hint></hint>",
    sceneOnly:
      "You have {have}: enough to regenerate a scene or its dialogue ({scene}), not to rewrite the episode ({episode}). <hint></hint>",
  },
  /** OutlineBriefCard: the outline's entry for this episode. */
  outlineBrief: {
    heading: "Brief for this script",
    inOutline:
      "Episode {number} in the story's current outline. Scripts are written from it, with the story's characters and world.",
    notInOutline: "Episode {number} isn't in the story's current outline any more.",
    hook: "Hook",
    conflict: "Conflict",
    cliffhanger: "Cliffhanger",
    kept: "Its script is kept: you can still edit it and regenerate scenes. Rewriting the whole episode needs it in the outline.",
    viewOutline: "View the full outline",
  },
  /** ProductionBreakdown: the structured package, scene by scene. */
  breakdown: {
    episodeTitle: "Episode title",
    objective: "Objective",
    openingHook: "Opening hook",
    jumpToScene: "Jump to a scene",
    scene: "Scene {number}",
    scenes: "Scenes",
    endingCliffhanger: "Ending cliffhanger",
    /** Screen-reader lead of the scene's location. */
    location: "Location:",
    characters: "Characters",
    visualDirection: "Visual direction",
    audioDirection: "Audio direction",
    transition: "Transition",
    sceneHook: "Scene hook",
    actionAndDialogue: "Action and dialogue",
    /** Screen-reader lead of an action line. */
    action: "Action:",
    regenerate: "Regenerate",
    regenerateDialogue: "Regenerate dialogue",
    /** What the scene's buttons apply to, for their accessible names. */
    sceneContext: "scene {number}",
    dialogueContext: "in scene {number}",
  },
  /** RestoreEpisodeVersionButton. */
  restore: {
    failed: "Couldn't restore this version. Please try again.",
    restored: "Version {number} is now the current version.",
    restoring: "Restoring…",
    makeCurrent: "Make current",
  },
  /** ScriptEditor. */
  editor: {
    connectionError:
      "We couldn't confirm the save — the connection may have dropped. Check the version history, or save again: retrying won't create a duplicate version.",
    fallbackError: "Your edit couldn't be saved. Please try again.",
    discardPrompt: "Discard your unsaved changes to the script?",
    saved: "Saved as a new version.",
    overLimit: "{count} characters over the limit",
    empty: "The script can't be empty.",
    noChanges: "No changes yet.",
    unsaved: "Unsaved changes.",
    label: "Screenplay text",
    hint: "Saving creates a new version — free, and the current one stays in the version history. The production breakdown isn't changed by text edits.",
    count: "{count} / {max} characters",
    overLimitAnnouncement: "The script is over the character limit.",
    cancel: "Cancel",
    saving: "Saving…",
    save: "Save as new version",
    savingAnnouncement: "Saving your edit…",
    discard: {
      title: "Discard your changes?",
      description: "Your edits to the script haven't been saved. The current version stays as it is.",
      keep: "Keep editing",
      confirm: "Discard changes",
    },
  },
  /** CopyTextButton. */
  copy: {
    failed: "Couldn't copy to the clipboard. Select the text and copy it instead.",
    copied: "Copied to the clipboard.",
    done: "Copied",
  },
};
