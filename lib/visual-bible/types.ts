/**
 * The visual bible's shared types (review item R-15): what the story page
 * reads (lib/db/visual-bible.ts) and what its actions answer
 * (lib/visual-bible/actions.ts). Client-safe: types only.
 *
 * Phase 1 drafts character looks. A draft is a suggestion: it lives in the
 * run's result and reaches a character's profile only when the user moves it
 * into the profile form and saves (saveCharacterProfile's revision
 * compare-and-swap). Identity stays in the story bible — drafts are keyed by
 * the bible name's key (lower(trim(name)), as media_characters.name_key).
 *
 * Phase 2 adds locations (media_locations) and the mapping of each script
 * scene to one of them (media_location_scenes): see the types at the end and
 * the pure rules in lib/visual-bible/locations.ts.
 */

/** The run kinds: phase 1's character looks, and phase 2's location extraction ("locations"). */
export type VisualBibleRunKind = "cast_looks" | "character_look" | "locations";

/** The kinds that draft character looks (phase 1): their result is the looks' (lib/ai/schemas/visual-bible.ts). */
export type LookRunKind = Exclude<VisualBibleRunKind, "locations">;

/** The three profile fields a look fills (media_characters columns; bounds in MEDIA_LIMITS). */
export type CharacterLook = {
  appearance: string;
  /** The character's default wardrobe (per-episode or per-scene outfits may come later; R-15 V-3). */
  wardrobe: string;
  consistentTraits: string;
};

/** The latest drafted look of one bible character. */
export type LookDraft = {
  nameKey: string;
  /** The bible name as the run read it. */
  name: string;
  look: CharacterLook;
  runId: string;
  kind: VisualBibleRunKind;
  /** The story version whose bible the run read. */
  storyVersionId: string;
  completedAt: string;
  /** False when the story's current version is another one (the page says "from an earlier story version"). */
  fromCurrentStoryVersion: boolean;
};

/** A character the latest run left out because the story makes them a minor (no look is drafted for minors). */
export type SkippedCharacter = {
  nameKey: string;
  name: string;
  /** The run that skipped them; null when only the bible does (lib/visual-bible/minors.ts) and no run covered them. */
  runId: string | null;
  /** The story version whose bible the run read. */
  storyVersionId: string;
  /** False when the story has changed since: the skip may no longer hold (the page offers a draft again). */
  fromCurrentStoryVersion: boolean;
};

/** A run that ended without a result, for honest status on the page. */
export type FailedLookRun = {
  runId: string;
  kind: VisualBibleRunKind;
  /** The character a redraft targeted; null for a whole-cast draft. */
  targetNameKey: string | null;
  /** A code from lib/visual-bible/errors.ts. */
  errorCode: string;
  creditsCharged: number;
  /** True when the charge was refunded (or nothing was charged); false = refund pending. */
  refunded: boolean;
  at: string;
};

/** What the story page knows about the cast's drafted looks. */
export type StoryLookDrafts = {
  /** The latest completed draft per bible name key (a whole-cast draft or a redraft, whichever completed last). */
  drafts: Readonly<Record<string, LookDraft>>;
  /** Characters the latest whole-cast draft skipped, by name key. */
  skipped: Readonly<Record<string, SkippedCharacter>>;
  /** The run in progress for this story, if any (at most one at a time). */
  processing: { runId: string; kind: VisualBibleRunKind; targetNameKey: string | null; startedAt: string } | null;
  /** The newest run, when it failed (shown until a later run completes). */
  lastFailure: FailedLookRun | null;
};

/**
 * What a visual-bible action answers. Success copy comes from the
 * dictionaries by `outcome`; a refusal or failure carries the errors module's
 * message (English until i18n phase 3) and whether a fresh retry may help.
 */
export type VisualBibleActionResult =
  | { status: "ok"; outcome: "drafted" | "skipped"; replayed: boolean }
  | { status: "error"; code: string; message: string; retryable: boolean };

// ------------------------------------------------------------- locations (phase 2)

/** Who wrote a scene's mapping (media_location_scenes.assigned_by). */
export type LocationAssignedBy = "ai" | "user" | "carried";

/** How a location came to be (media_locations.origin). */
export type LocationOrigin = "extracted" | "user";

/**
 * How one scene of an episode's current generated script stands (decision
 * S-2; computed on read, never stored — lib/visual-bible/locations.ts):
 * - "mapped": mapped to a location, by an extraction or by the user;
 * - "carried": mapped by carry-over, kept from the earlier script (same scene
 *   number, location text and time of day): "Kept from the earlier script";
 * - "no_location": the user put the scene under "No location";
 * - "outdated": no mapping, but the episode's earlier mapped script mapped
 *   this scene number to a location — shown on that location's card as
 *   "based on an earlier script" with the earlier text, never as current;
 * - "not_mapped": no mapping and no earlier one.
 * "outdated" and "not_mapped" scenes are unmapped: an extraction maps them.
 */
export type LocationSceneStatus = "mapped" | "carried" | "no_location" | "outdated" | "not_mapped";

/** One scene of an episode's current generated script, as the Locations section lists it. */
export type LocationScene = {
  episodeId: string;
  episodeNumber: number;
  /** The episode's current generated script version (an edit's generated ancestor): moving the scene names it. */
  episodeVersionId: string;
  sceneNumber: number;
  /** The current script's location text (the script's own field, 地点), exactly as stored. */
  location: string;
  /** The current script's time of day (a TIMES_OF_DAY value). */
  timeOfDay: string;
  status: LocationSceneStatus;
  /** "mapped" / "carried": its location; "outdated": the location the earlier script's mapping names; otherwise null. */
  locationId: string | null;
  /** "outdated" only: the earlier script version and the snapshot its mapping took (the text the page shows); otherwise null. */
  earlier: { episodeVersionId: string; location: string; timeOfDay: string } | null;
};

/** A saved location (media_locations), as its card shows and edits it. */
export type StoryLocation = {
  id: string;
  name: string;
  /** What the place looks like (place, era, architecture or interior, palette, lighting, mood); may be empty. */
  description: string;
  /** What changes in daylight (dawn and dusk use these too); may be empty. */
  dayNotes: string;
  /** What changes at night; may be empty. */
  nightNotes: string;
  origin: LocationOrigin;
  /** The revision the page shows: a save, merge or removal names it (compare-and-swap; stale → LOCATION_CHANGED). */
  revision: number;
  createdAt: string;
  updatedAt: string;
};

/** A location with the scenes the Locations section lists on its card. */
export type StoryLocationWithScenes = StoryLocation & {
  /** Its current scenes ("mapped" and "carried"), by episode and scene number. */
  scenes: LocationScene[];
  /** Current scenes with no mapping that an earlier script mapped here ("outdated"): shown as based on an earlier script. */
  earlierScenes: LocationScene[];
};

/** Scene counts for the Locations header. */
export type LocationSceneSummary = {
  /** Every scene of the current generated scripts of the outlined episodes. */
  scenes: number;
  mapped: number;
  carried: number;
  noLocation: number;
  outdated: number;
  notMapped: number;
  /** What an extraction would map: outdated + notMapped (nothing to extract at 0). */
  unmapped: number;
};

/** What the story page knows about the story's locations. */
export type StoryLocations = {
  /** The story's locations (at most VISUAL_BIBLE_LOCATION_LIMITS.perStory), each with its scenes. */
  locations: StoryLocationWithScenes[];
  /** Current scenes the user put under "No location". */
  noLocation: LocationScene[];
  /** Current scenes with no mapping and no earlier one (and any whose location is gone). */
  notMapped: LocationScene[];
  summary: LocationSceneSummary;
  /** The visual-bible run in progress for this story, of any kind (one at a time per story), if any. */
  processing: { runId: string; kind: VisualBibleRunKind; startedAt: string } | null;
  /** The newest location extraction, when it failed (shown until a later one completes). */
  lastFailure: FailedLookRun | null;
};

/** What a completed extraction did (its stored result's counts; lib/ai/schemas/visual-bible.ts). */
export type LocationExtractionSummary = {
  newLocations: number;
  /** Scenes the extraction mapped. */
  mappedScenes: number;
  /** Scenes left unmapped (the answer couldn't place them within the new-location limit). */
  unplacedScenes: number;
  /** Scenes mapped meanwhile (by the user or carry-over): their mapping was kept. */
  keptScenes: number;
};

/** A visual-bible action's refusal or failure (the error branch of every action result). */
export type VisualBibleActionError = Extract<VisualBibleActionResult, { status: "error" }>;

/** What the extract-locations action answers; `summary` is null for a replay that couldn't read it. */
export type ExtractLocationsActionResult =
  | { status: "ok"; outcome: "extracted"; replayed: boolean; summary: LocationExtractionSummary | null }
  | VisualBibleActionError;

/** What a free location edit answers (add, edit, move, merge, remove); success copy comes from the dictionaries by `outcome`. */
export type LocationEditActionResult =
  | {
      status: "ok";
      outcome: "location_created" | "location_saved" | "scene_moved" | "locations_merged" | "location_removed";
      /** False when the edit changed nothing (e.g. a save with the same text). */
      changed: boolean;
    }
  | VisualBibleActionError;
