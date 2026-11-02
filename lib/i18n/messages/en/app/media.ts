/**
 * English copy: `app.media` — the media UI: character references, shots, keyframes, clips, the project media overview (review item R-14, phase 2).
 *
 * Read through components/media/labels.ts, shot-labels.ts and
 * project-media-labels.ts and the media components. Failure explanations
 * (describeMediaFailure, MEDIA_ERROR_MESSAGES) and the server actions'
 * messages are not here: they come from lib/media/errors.ts (phase 3). Costs,
 * limits and counts are placeholders filled from lib/config.
 */
export const media = {
  /** Words several media components share. */
  shared: {
    /**
     * Two sentences (or a label and its screen-reader suffix) in a row: a
     * space between them in English, none in Chinese. With an empty `first`
     * it gives the gap before a suffix (" of …" / "：…").
     */
    join: "{first} {second}",
    /** A name inside a sentence (Chinese quotes it). */
    quoted: "{name}",
    /** Two items of a plain list ("Mara Quinn, Elias Venn"), applied pairwise. */
    list: "{first}, {second}",
    /** Screen-reader suffixes after a visible label ("Approve" + " Mara — reference image 1"). */
    srTarget: "{label}",
    srOf: "of {label}",
    srFor: "for {label}",
    optional: "(optional)",
    characterCount: "{count} / {max} characters",
    saving: "Saving…",
    unsaved: "Unsaved changes",
    savingFree: "Saving is free.",
    starting: "Starting…",
    cancelling: "Cancelling…",
    cancelGeneration: "Cancel generation",
    approve: "Approve",
    useInstead: "Use this instead",
    clearApproval: "Clear approval",
    approvedReference: "Approved reference",
    connectionError: "We couldn't confirm that change — the connection may have dropped. Please try again.",
    startConnectionError: "We couldn't confirm the generation started — the connection may have dropped. Try again: retrying won't charge you twice.",
    reloadUnchanged: "Reload the page to try again. Nothing was changed or charged.",
    characters: "Characters",
    scene: "Scene",
    prompt: "Prompt",
    keyframe: "Keyframe",
    clip: "Clip",
    clipLength: "Clip length",
    sound: "Sound",
    /** A clip length choice. */
    seconds: "{seconds} seconds",
    /** A clip length in short, e.g. "5 s" (also a measured one, "5.0 s"). */
    duration: "{seconds} s",
    /** A shot's sound, as a label. */
    audio: { native: "With sound", off: "Silent" },
    /** The same inside a sentence. */
    audioInline: { native: "with sound", off: "silent" },
    /** A scene of the script, e.g. "Scene 2 · Town archive · Day" (the location is the script's). */
    sceneLabel: "Scene {number} · {location} · {time}",
    sceneNumber: "Scene {number}",
  },
  /** What a reference, keyframe or clip job is doing (labels.ts jobStatusCopy, shot-labels.ts shotJobStatusCopy). */
  status: {
    queued: "Queued",
    generating: "Generating…",
    starting: "Starting…",
    cancelled: "Cancelled",
    checkingProvider: "Checking with the provider",
    waitingSlot: "Waiting for a free generation slot",
    sending: "Sending to the provider…",
    rendering: "Rendering at the provider (can take several minutes)",
    failedReference: "The last generation failed",
    failedKeyframe: "The last keyframe failed",
    failedClip: "The last clip failed",
    updates: "This section updates on its own — you can leave and come back.",
    refundedIfFails: "If it fails, your credits are refunded automatically.",
    queuedDetail: "Waiting for its turn, or for another try after a provider hiccup. {updates} {refund}",
    imageRunning: "The image is being generated. {updates} {refund}",
    claimedDetail: "The generation is being started. {updates}",
    keyframeRunning: "The keyframe is being generated. {updates} {refund}",
    clipSentQueued:
      "The clip was sent, but the provider's answer didn't arrive, so it's being checked on first — you won't be charged twice. {updates} {refund}",
    clipWaiting:
      "The clip hasn't been sent to the provider yet: it goes as soon as a slot is free (or after another try, following a provider hiccup). {updates} {refund}",
    clipSending: "The clip is being submitted. {updates} {refund}",
    clipRendering: "Video generation usually takes a few minutes and sometimes much longer. {updates} {refund}",
    clipReconciling:
      "The provider's answer didn't arrive, so the clip is being checked on before anything else happens — you won't be charged twice. If it can't be confirmed, it fails and your credits are refunded automatically. {updates}",
    /** Under a Cancel button (CANCEL_HINT). */
    cancelHint: "You can cancel it until it's first sent to the provider. Cancelled generations are refunded.",
    /** Why a clip at the provider has no Cancel (noCancelCopy). */
    noCancel: {
      kling: "Kling can't cancel a clip once it's submitted, so it can't be stopped from here.",
      other: "Clips can't be cancelled once they're submitted to the provider.",
    },
  },
  /** The story page's "Characters & locations" section: its "Characters" subsection (the character references) and their cards. */
  references: {
    /** The section's heading (review item R-15, phase 2: characters and locations). */
    sectionTitle: "Characters & locations",
    /** The section's first subsection: the cast's references and looks. */
    charactersTitle: "Characters",
    description: "Describe how each character looks, generate reference images ({cost} each) and approve the one that fits. Saving a description is free.",
    unreadableTitle: "Character references couldn't be loaded",
    /** Profiles of characters the current bible no longer has. */
    departed: {
      title: "Not in the current story",
      body: "These characters aren't in the story's current version. Their descriptions and images are kept and come back into use if a character of the same name returns.",
      noDescription: "No description saved.",
      approvedAlt: "{name} — approved reference image",
      othersLabel: "Other reference images of {name}",
    },
    /** A reference image's name (alt text, screen-reader suffixes). */
    imageLabel: "{name} — reference image {number}",
    fields: {
      appearance: { label: "Appearance", hint: "How they look: age, build, face, hair. Needed before generating." },
      wardrobe: { label: "Wardrobe", hint: "What they usually wear." },
      consistentTraits: { label: "Consistent traits", hint: "Details that should stay the same in every image, e.g. a scar or glasses." },
    },
    saveConnectionError: "We couldn't confirm your description was saved — the connection may have dropped. Please try again.",
    saved: "Description saved.",
    disclaimer: "A reference guides future images; it doesn't guarantee an identical look.",
    stale: {
      title: "This description was saved somewhere else",
      body: "It changed after you started editing (another tab?). Load the saved description to keep working from it — your unsaved edits here are discarded.",
      load: "Load the saved description",
    },
    save: "Save description",
    generate: "Generate reference",
    /** After "Generate reference", for screen readers. */
    generateSr: "image of {name}",
    /** After "Starting…", for screen readers. */
    startingSr: "a reference image of {name}",
    notEnough: "Not enough credits: a reference image costs {cost} and you have {balance}.",
    left: "{left} of {limit} generations left for {name}.",
    imagesTitle: "Reference images",
    none: "No reference images yet.",
    /** Why "Generate reference" is disabled (generateState). */
    gate: {
      noProfile: "Describe how {name} looks and save it first: the image is made from the saved description.",
      dirty: "Save your changes first: the image is made from the saved description.",
      active: "A reference image is being generated. Wait for it to finish.",
      limit: "You've generated {limit} reference images for {name}, the most allowed.",
    },
  },
  /**
   * Looks drafted with AI on the story page's cast cards (review item R-15,
   * phase 1; look-*.tsx, look-labels.ts). A draft is a suggestion: it fills
   * the description form only when the user uses it, and nothing is saved
   * until they save the description. Failure explanations come from
   * lib/visual-bible/errors.ts (phase 3); costs are placeholders.
   */
  looks: {
    intro:
      "AI can draft each character's look — appearance, default wardrobe and consistent traits — from the story bible and the scripts. Drafts are suggestions: a description changes only when you save it.",
    /** The section's button; the cost follows. */
    draftAll: { one: "Draft a look for {count} character", other: "Draft looks for all {count} characters" },
    /** A card's button (before its first draft / after it); the cost follows. */
    draftOne: "Draft with AI",
    redraftOne: "Redraft with AI",
    drafting: "Drafting…",
    castDialog: {
      title: { one: "Draft a look for {count} character?", other: "Draft looks for all {count} characters?" },
      description:
        "AI drafts an appearance, a default wardrobe and consistent traits for every character, from the story bible, the episode scripts and the descriptions you've saved.",
      saved: "Your saved descriptions aren't changed: each suggestion appears on its character's card, and you choose what to use, then save.",
      review: "Review every suggestion before you use it — AI can get details wrong.",
      minors: "No look is drafted for a character the story makes a minor.",
      confirm: "Draft looks",
    },
    characterDialog: {
      draftTitle: "Draft a look for {name}?",
      redraftTitle: "Redraft {name}'s look?",
      description:
        "AI drafts {name}'s appearance, default wardrobe and consistent traits from the story bible, the scripts and the descriptions you've saved. The saved description isn't changed: the suggestion appears on this card for you to review.",
      /** <o>: muted. */
      direction: "Direction <o>(optional)</o>",
      directionHint: "What the look should change or keep. The story bible is always used.",
      directionPlaceholder: "e.g. Older and more weathered, with a uniform for the hospital scenes",
      draftConfirm: "Draft look",
      redraftConfirm: "Redraft look",
    },
    runningTitle: "Drafting… this can take a minute or two.",
    runningBody:
      "You can close this window — the suggestions appear on the cards when the draft is done. If it fails, your credits are refunded automatically.",
    /** Toasts after a draft (the action's outcome). */
    outcome: {
      cast: "Looks drafted. Review each suggestion on the cards, then use what fits and save.",
      castSkipped: "Looks drafted. Characters the story makes minors got none.",
      character: "Look drafted. Review the suggestion on {name}'s card.",
      characterSkipped: "No look was drafted for {name}: the story makes this character a minor.",
    },
    connectionError: "We couldn't confirm the draft — the connection may have dropped. Try again: retrying won't charge you twice.",
    /** Why a draft button is disabled (lookDraftGate). */
    gate: {
      aiUnavailable: "Drafting looks with AI isn't available here: no AI provider is configured in this environment. Nothing will be charged.",
      storyRunning: "A story generation is running. Wait for it to finish: looks are drafted from the finished story.",
      processing: "Looks are already being drafted for this story. Wait for that to finish.",
      runningHere: "Wait for the draft that's running to finish.",
    },
    /** A card's other buttons while a draft runs in this tab. */
    sectionBusy: "An AI draft is running: saving, generating and approving here wait until it finishes.",
    /** The notice for a draft started in another tab or before a reload (look-processing.tsx). */
    processing: {
      cast: "Drafting the cast's looks",
      character: "Drafting {name}'s look",
      /** A redraft of a character who isn't on a card (no longer in the current bible). */
      otherCharacter: "Drafting a character's look",
      body: "An AI draft is running for this story. This section updates on its own when it finishes — you can also leave and come back.",
      exhausted:
        "If the draft doesn't finish, it's marked as failed and your credits are refunded automatically. You won't be charged twice.",
    },
    /** The suggestion block on a card (look-suggestion.tsx). */
    suggestion: {
      title: "AI suggestion",
      /** <time></time> wraps {date}. */
      drafted: "Drafted <time>{date}</time>",
      earlier: "From an earlier story version — check it still fits.",
      details: "Suggested appearance, wardrobe and traits",
      review: "Review it before you use it. Using a suggestion only fills the form: nothing is saved until you save the description.",
      use: "Use suggestion",
      replace: "Replace with suggestion",
      inForm: "In the form",
      useAll: "Use all",
      /** The polite status after "Use" ({field}: the field's label). */
      usedOne: "The suggestion is in {field}. It isn't saved yet — review it, then save the description.",
      usedAll: "The suggestion is in the form. It isn't saved yet — review it, then save the description.",
    },
    skipped: "No look was drafted: the story makes this character a minor.",
    /** The last draft failed (lookFailureCopy). */
    failure: {
      cast: "The last AI draft of the cast's looks didn't finish",
      character: "The last AI draft of this look didn't finish",
      /** On the section: a redraft of a character who isn't on a card. */
      otherCharacter: "The last AI draft of a character's look didn't finish",
      notCharged: "You weren't charged.",
      refunded: "Not charged: the credits taken were refunded.",
      pending: "A refund of {amount} is pending and is retried automatically.",
    },
    unreadable: "AI look suggestions couldn't be loaded.",
  },
  /**
   * The story page's "Locations" subsection (review item R-15, phase 2;
   * location-*.tsx, location-labels.ts): the places the scripts' scenes
   * happen in, extracted with AI (paid) or added by hand, and which scene
   * happens where. Adding, editing, moving, merging and removing are free.
   * Failure explanations and the server's refusals come from
   * lib/visual-bible/errors.ts (phase 3); costs and limits are placeholders.
   */
  locations: {
    title: "Locations",
    description:
      "Where the scripts' scenes take place. AI can extract the locations from the episode scripts and map every scene to one. Adding, editing, moving and merging locations is free.",
    unreadable: "Locations couldn't be loaded.",
    /** The header's button: before the story has locations / once it has some. The cost follows. */
    extract: "Extract locations",
    extractAgain: "Extract again",
    extracting: "Extracting…",
    /** The header's counts of the current scripts' scenes (locationSummaryLines). */
    summary: {
      notMapped: { one: "{count} scene not mapped yet", other: "{count} scenes not mapped yet" },
      outdated: { one: "{count} based on an earlier script", other: "{count} based on an earlier script" },
      allMapped: "Every scene is mapped.",
      noScenes: "No episode scripts to read yet: locations are extracted from the scenes of the episodes' scripts.",
    },
    /** The paid extraction's dialog. */
    dialog: {
      title: "Extract the story's locations?",
      againTitle: "Extract locations again?",
      description:
        "AI reads the scenes of the current episode scripts that have no location yet, merges different spellings of the same place into one location, describes each new location and maps every scene to one.",
      kept: "Your saved locations and the scenes you placed by hand aren't changed.",
      again: "Existing locations are reused where they fit; a new one is added only for a place that doesn't match.",
      review: "Review the descriptions — AI can get details wrong.",
      scenes: { one: "{count} scene has no location yet.", other: "{count} scenes have no location yet." },
      confirm: "Extract locations",
      againConfirm: "Extract again",
    },
    runningTitle: "Extracting… this can take a minute or two.",
    runningBody:
      "You can close this window — the locations appear here when the extraction is done. If it fails, your credits are refunded automatically.",
    connectionError: "We couldn't confirm the extraction — the connection may have dropped. Try again: retrying won't charge you twice.",
    /** Toasts after an extraction or a free edit (the action's outcome). */
    outcome: {
      extracted: "Locations extracted. Review them below, then edit, move or merge as you like.",
      unplaced: {
        one: "{count} scene couldn't be placed and is listed under Not mapped yet.",
        other: "{count} scenes couldn't be placed and are listed under Not mapped yet.",
      },
      created: "Location added.",
      saved: "Location saved.",
      moved: "Scene moved.",
      merged: "Locations merged.",
      removed: "Location removed.",
      /** A free edit that changed nothing (the same text saved, a scene already there). */
      unchanged: "Nothing changed.",
    },
    /** Why "Extract locations" is disabled (locationExtractGate). */
    gate: {
      aiUnavailable: "Extracting locations with AI isn't available here: no AI provider is configured in this environment. Nothing will be charged.",
      storyRunning: "A story generation is running. Wait for it to finish: locations are extracted from the finished story's scripts.",
      processing: "Locations are already being extracted for this story. Wait for that to finish.",
      looksProcessing: "Looks are being drafted for this story. Wait for that to finish: one AI draft runs at a time.",
      runningHere: "Wait for the AI draft that's running to finish.",
      noScenes: "There are no script scenes to map yet: write an episode's script first.",
      allMapped: "Every scene already has a location. New or changed scenes can be extracted later.",
      limit: "This story has {limit} locations, the most allowed. Merge or remove some to extract again.",
    },
    /** While an AI draft runs in this tab, the other server-action buttons wait (Next serves a tab's actions one at a time). */
    busy: {
      /** Location changes, while a draft or an extraction runs in this tab. */
      here: "An AI draft is running: location changes wait until it finishes.",
      /** The cast's AI drafts, while locations are being extracted. */
      looks: "Locations are being extracted for this story. Wait for that to finish: one AI draft runs at a time.",
      /** The cast's other buttons, while an extraction runs in this tab. */
      cast: "Locations are being extracted: saving, generating and approving characters wait until it finishes.",
    },
    /** The notice for an extraction started in another tab or before a reload. */
    processing: {
      title: "Extracting locations",
      body: "An AI extraction is running for this story. This section updates on its own when it finishes — you can also leave and come back.",
      exhausted:
        "If the extraction doesn't finish, it's marked as failed and your credits are refunded automatically. You won't be charged twice.",
    },
    /** The last extraction failed (locationFailureCopy; "not charged" and "refunded" are the looks' failure.* sentences). */
    failure: {
      title: "The last location extraction didn't finish",
      pending: "A refund of {amount} is pending and is retried automatically.",
    },
    empty: "No locations yet. Extract them from the episode scripts, or add one by hand.",
    /** A location's card (location-card.tsx). */
    card: {
      fields: {
        name: { label: "Name", hint: "One line, as it should read everywhere." },
        description: {
          label: "Description",
          hint: "What the place looks like: era, architecture or interior, colors, light and mood. No people, no plot.",
        },
        dayNotes: { label: "Day notes", hint: "What changes in daylight (dawn and dusk too)." },
        nightNotes: { label: "Night notes", hint: "What changes at night." },
      },
      save: "Save location",
      saveConnectionError: "We couldn't confirm the location was saved — the connection may have dropped. Please try again.",
      stale: {
        title: "This location was changed somewhere else",
        body: "It changed after you started editing (another tab?). Load the saved location to keep working from it — your unsaved edits here are discarded.",
        load: "Load the saved location",
      },
      scenesTitle: "Scenes",
      /** The card's list of scenes (aria-label). */
      scenesLabel: "Scenes at {name}",
      noScenes: "No scenes are mapped to this location.",
      /** Scenes of the current scripts with no mapping that an earlier script mapped here. */
      earlierTitle: "From an earlier script",
      earlierHint: "An earlier version of these scripts placed these scenes here. Extract again or move each one to map its current script.",
      merge: "Merge into…",
      /** After "Merge into…", for screen readers ({name}: this location). */
      mergeSr: "(merge {name} into another location)",
      remove: "Remove",
      mergeDialog: {
        title: "Merge {name} into another location?",
        description:
          "Its scenes move to the location you choose, and {name} is removed. The other location's name, description and notes stay as they are.",
        target: "Merge into",
        placeholder: "Choose a location",
        confirm: "Merge",
        merging: "Merging…",
      },
      removeDialog: {
        title: "Remove {name}?",
        description: "Its scenes won't have a location any more — extract again or move them to map them. This can't be undone.",
        confirm: "Remove location",
        removing: "Removing…",
      },
      /** The card's reference images (review item R-15, phase 3; location-reference.tsx). Costs and limits are placeholders. */
      references: {
        title: "Reference images",
        hint: "Generate a photorealistic picture of the empty place ({cost} each) from its saved description and approve the one that fits as its visual reference.",
        generate: "Generate reference",
        /** After "Generate reference", for screen readers. */
        generateSr: "image of {name}",
        /** After "Starting…", for screen readers. */
        startingSr: "a reference image of {name}",
        notEnough: "Not enough credits: a reference image costs {cost} and you have {balance}.",
        left: "{left} of {limit} generations left for {name}.",
        none: "No reference images yet.",
        unreadable: "Reference images couldn't be loaded.",
        /** A reference image's name (alt text, screen-reader suffixes). */
        imageLabel: "{name} — reference image {number}",
        disclaimer: "A reference guides future images; it doesn't guarantee an identical place.",
        /** Why "Generate reference" is disabled (locationGenerateState). */
        gate: {
          dirty: "Save your changes first: the image is made from the saved description.",
          noDescription: "Describe the location and save it first: the image is made from the saved description.",
          active: "A reference image is being generated. Wait for it to finish.",
          limit: "You've generated {limit} reference images for {name}, the most allowed.",
        },
      },
    },
    /** A scene in a list (location-scenes.tsx). */
    scene: {
      /** The link to the episode page, e.g. "Episode 2 · Scene 3". */
      label: "Episode {episode} · Scene {scene}",
      /** The scene's place and time as the script has them, e.g. "Su family ballroom · Night". */
      detail: "{location} · {time}",
      carried: "Kept from the earlier script",
      outdated: "Based on an earlier script",
      /** The move select's label (screen readers), {scene}: the scene's label. */
      moveLabel: "Move {scene} to",
      movePlaceholder: "Move to…",
      moving: "Moving…",
      noLocation: "No location",
    },
    notMapped: {
      title: "Not mapped yet",
      body: "Scenes without a location. Extract locations, or move each one by hand.",
    },
    noLocation: {
      title: "No location",
      body: "Scenes you chose to leave without a location.",
    },
    /** The add-location form (location-add-form.tsx). */
    add: {
      title: "Add a location",
      submit: "Add location",
      adding: "Adding…",
      connectionError: "We couldn't confirm the location was added — the connection may have dropped. Reload the page to check.",
      limit: "This story has {limit} locations, the most allowed. Merge or remove one to add another.",
    },
  },
  /** The polling notices (media-processing.tsx, shots-processing.tsx). */
  processing: {
    references: {
      title: "Checking for new reference images",
      body: "A reference image is queued or generating. This section updates on its own — you can also leave and come back.",
    },
    shots: {
      title: "Checking on your shots",
      keyframe: "A keyframe is queued or generating. This section updates on its own — you can also leave and come back.",
      clip: "A clip is being made. Clips usually take a few minutes at the provider and sometimes much longer — this section keeps checking on its own, and you can leave and come back.",
    },
    exhausted: {
      title: "This is taking longer than usual",
      body: "If a generation doesn't finish, it's marked as failed and your credits are refunded automatically. You won't be charged twice.",
      clip: "Clips can take a long time at the provider. If one doesn't finish, it's marked as failed and your credits are refunded automatically. You won't be charged twice.",
    },
    checking: "Checking…",
    checkAgain: "Check again",
  },
  /** The local simulators' banner (simulated-banner.tsx); the files themselves are marked SIMULATED. */
  simulated: {
    images: {
      title: "Simulated images — local development only; no provider is called",
      description:
        "Images here are drawn on this machine and marked SIMULATED. Credits are charged and refunded as usual, so the whole flow can be tried.",
    },
    clips: {
      title: "Simulated clips — local development only; no provider is called",
      description:
        "Clips here are made on this machine and marked SIMULATED: a still frame, with a silent soundtrack when sound is on. Credits are charged and refunded as usual, so the whole flow can be tried.",
    },
    "images-and-clips": {
      title: "Simulated images and clips — local development only; no provider is called",
      description:
        "Images and clips here are made on this machine and marked SIMULATED (a clip is a still frame, with a silent soundtrack when sound is on). Credits are charged and refunded as usual, so the whole flow can be tried.",
    },
  },
  /** The episode page's "Video shots" section (video-shots.tsx, shot-labels.ts). */
  shots: {
    title: "Video shots",
    description:
      "Turn this script's scenes into vertical clips: add a shot (free), generate its keyframe ({keyframe}), approve the one you like, then generate a clip that starts from it ({clipPrices}).",
    /** The per-second clip prices (CLIP_PRICE_SUMMARY). */
    clipPrices: "{silent} per second silent, {native} per second with sound",
    noPin: {
      title: "Shots need a generated script version",
      body: "Shots belong to a version the Episode Generator wrote. This version is a text edit, and the generated version it was edited from isn't among this episode's recent versions, so it has no shots here. Open or regenerate a generated version to add shots.",
    },
    /** {version} is "?" when the version has no number. */
    fromEdit:
      "You're looking at a text edit. Its shots belong to version {version}, the generated version it was edited from: text edits don't change the scenes.",
    unreadableTitle: "Shots couldn't be loaded",
    charactersUnreadable: {
      title: "Characters couldn't be loaded",
      body: "New shots can't use character references until they load. Reload the page to try again.",
    },
    empty: "No shots yet. Add the first one below.",
    /** A scene's list of shots (aria-label). */
    sceneShots: "Shots of {scene}",
    /** A shot's place in its scene. */
    shotTitle: "Shot {number}",
    /** A shot's character whose profile isn't among the story's. */
    unknownCharacter: "A character",
    scenesUnreadable: {
      title: "This version's scenes can't be read",
      body: "New shots can't be added to it. Your other versions are unaffected.",
    },
    limit: "This script version has reached its limit of {limit} shots.",
    /** Why a scene's character can't be put in a shot (sceneCast). */
    cast: {
      unreadable: "Characters couldn't be loaded.",
      noProfile: "No visual profile yet: describe this character on the story page and approve a reference.",
      notApproved: "No approved reference yet: approve one on the story page.",
    },
    /** Why "Generate keyframe" is disabled (keyframeGenerateState). */
    keyframeGate: {
      dirty: "Save your changes first: the keyframe is made from the saved direction.",
      missing: "Approve a reference image for {names} on the story page first: keyframes use the approved references.",
      active: "A keyframe is being generated. Wait for it to finish.",
      limit: "You've generated {limit} keyframes for this shot, the most allowed.",
    },
    /** Why "Generate clip" is disabled (clipGenerateState). */
    clipGate: {
      dirty: "Save your changes first: the clip is made from the saved direction.",
      noKeyframe: "Approve a keyframe first: the clip starts from it.",
      active: "A clip is being generated. Wait for it to finish.",
      limit: "You've generated {limit} clips for this shot, the most allowed.",
      unpriced: "This clip length and sound can't be generated. Choose another and save.",
    },
  },
  /** The add-shot form (add-shot-form.tsx). */
  addShot: {
    connectionError: "We couldn't confirm the shot was added — the connection may have dropped. Reload the page to check.",
    added: "Shot added.",
    title: "Add a shot",
    priced: "Adding a shot is free. Its keyframe costs {keyframe}; its clip is priced by length and sound.",
    pricedClip:
      "Adding a shot is free. Its keyframe costs {keyframe}; its clip is priced by length and sound — {clip} for {seconds} seconds {audio}.",
    remaining: { one: "This version can take {count} more shot.", other: "This version can take {count} more shots." },
    promptHint: "Starts from the scene's visual direction and first action lines — edit it to describe this shot. The script isn't changed.",
    charactersHint:
      "Up to {max}. Only characters with an approved reference can be chosen; they can't be changed once the shot is added. None: the keyframe shows the scene only.",
    adding: "Adding…",
    add: "Add shot",
  },
  /** A shot's card (shot-card.tsx). */
  /** A shot's location (review item R-15, phase 4; shot-location.tsx): the add-shot form and the shot card. */
  shotLocation: {
    label: "Location",
    none: "No location",
    hint: "Where the shot takes place. Its keyframes show this place: its description and, once one is approved, its reference image.",
    /** The add-shot form: the scene's location from the story page is chosen to start with. */
    preselected: "Chosen from the scene's location on the story page.",
    /** The shot card's line under its characters. */
    line: "Location: {name} — {detail}",
    withReference: "its approved reference image guides the keyframe.",
    textOnly: "no approved reference image yet — the keyframe uses its description.",
  },
  shotCard: {
    saveConnectionError: "We couldn't confirm the direction was saved — the connection may have dropped. Please try again.",
    saved: "Direction saved.",
    keyframeDisclaimer: "Keyframes use the characters' approved references as a guide; they don't guarantee an identical look.",
    /** The shot's full name in accessible names: its scene, then its title. */
    name: "{scene}, {shot}",
    keyframeApproved: "Keyframe approved",
    takeSelected: "Take selected",
    /** The tag wraps the characters' names. */
    characters: "Characters: <names></names>",
    noCharacters: "No characters: the keyframe shows the scene only.",
    promptHint: "What the viewer sees: framing, action, mood. Keyframes and clips are made from the saved prompt.",
    stale: {
      title: "This shot was changed somewhere else",
      body: "Its direction changed after you started editing (another tab?). Load the saved direction to keep working from it — your unsaved edits here are discarded.",
      load: "Load the saved direction",
    },
    save: "Save direction",
    keyframeHint: "The first frame of the clip, made from the prompt and the characters' approved references.",
    generateKeyframe: "Generate keyframe",
    generateClip: "Generate clip",
    keyframesLeft: "{left} of {limit} keyframe generations left for this shot.",
    clipsLeft: "{left} of {limit} clip generations left for this shot.",
    notEnoughKeyframe: "Not enough credits: a keyframe costs {cost} and you have {balance}.",
    notEnoughClip: "Not enough credits: this clip costs {cost} and you have {balance}.",
    /** After a missing reference's reason. */
    openStory: "<link>Open the story page</link>.",
    keyframes: "Keyframes of {name}",
    keyframeLabel: "{name} — keyframe {number}",
    noKeyframes: "No keyframes yet.",
    approvedKeyframe: "Approved keyframe",
    clipHint:
      "A {duration} vertical clip ({audio}) that starts from the approved keyframe. Clips usually take a few minutes at the provider, sometimes much longer.",
    takes: "Takes of {name}",
    noClips: "No clips yet.",
    cancelKeyframe: "Cancel keyframe",
    cancelClip: "Cancel clip",
    remove: "Remove shot",
    removeHint: "Nothing was generated for this shot yet, so it can still be removed.",
    take: {
      label: "{name} — take {number}",
      number: "Take {number}",
      /** Inside the video, for browsers that can't play it. */
      download: "Download {label}",
      downloadButton: "Download",
      selected: "Selected take",
      clearSelection: "Clear selection",
      useInstead: "Use this take instead",
      select: "Select take",
    },
  },
  /** The project page's Media tab (project-media.tsx, project-media-labels.ts). */
  project: {
    title: "Media",
    description: "Character references and video shots made for this project's stories.",
    descriptionLive:
      "Character references and video shots made for this project's stories. Characters are described and approved on each story's page, shots are made on each episode's page.",
    readOnly: {
      title: "Media is read-only here for now",
      body: "Media generation isn't available to your account right now, so nothing new can be started. What you've made stays listed here, and generations already started may wait until it's available again. You can cancel a generation that hasn't been sent to the provider yet — cancelled generations are refunded.",
    },
    shotsReadOnly: {
      title: "Shots are read-only here for now",
      body: "Video clips aren't available to your account right now, so episode pages don't show these shots. They stay listed here, and you can cancel a keyframe or clip that hasn't been sent to the provider yet — cancelled generations are refunded.",
    },
    unreadable: "We couldn't load this project's media. Please refresh to try again.",
    empty: {
      title: "No media yet",
      description:
        "Character reference images are made on a story's page, and video shots on an episode's page. They'll be listed here. Open one of this project's stories (see Stories) to start.",
    },
    totals: {
      referencesApproved: "References approved",
      /** The approved references of all characters and locations. */
      referencesValue: "{approved} of {total}",
      shots: "Shots",
      clipsReady: "Clips ready",
      jobsRunning: "Generations running",
      jobsFailed: "Generations failed",
      jobsRefunded: "Generations refunded",
    },
    asOf: "Statuses are as of when this page loaded. Refresh to see the latest.",
    videoShots: "Video shots",
    approvedAlt: "{name} — approved reference",
    noApprovedReference: "No approved reference yet",
    referenceImages: { one: "{count} reference image", other: "{count} reference images" },
    takes: { one: "{count} take", other: "{count} takes" },
    keyframeApproved: "Approved",
    keyframeNotApproved: "Not approved yet",
    takeSelected: "Take selected ({duration})",
    noTake: "No take yet",
    /** After "Cancel generation", for screen readers. */
    cancelReference: "of a reference image of {name}",
    cancelKeyframe: "of the keyframe of {shot}",
    cancelClip: "of the clip of {shot}",
    cancelled: "Generation cancelled.",
    /** A finished job's refund state, worded as describeMediaFailure's credits sentence (refundNote). */
    refund: {
      notCharged: "You haven't been charged.",
      chargeReturned: "If a charge went through, your credits will be returned.",
      refunded: "Your credits were refunded.",
      pending: "Your refund is pending.",
    },
    /** The episode and script version a group of shots is pinned to (shotGroupLabel). */
    group: {
      currentVersion: "Episode {episode} · version {version} (current)",
      version: "Episode {episode} · version {version}",
      current: "Episode {episode} (current)",
      plain: "Episode {episode}",
    },
    /** A shot, numbered within its scene (shotTitles). */
    shotTitle: "Scene {scene}, shot {shot}",
    /** What the bounded reads left out (limitNotes). */
    limits: {
      stories: "Showing the first {stories} stories with media, newest first (from this project's {scan} newest stories).",
      characters: "Showing the {count} newest characters.",
      locations: "Showing the {count} locations with the newest reference images.",
      shots: "Showing the {count} newest shots.",
      details: "Some older statuses or files of very busy characters or shots aren't included.",
      totals: "The totals count only what's shown here.",
    },
  },
};
