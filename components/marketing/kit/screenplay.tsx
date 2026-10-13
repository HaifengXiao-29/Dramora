/**
 * Screenplay blocks in the product's scene format (PROJECT_SPEC §20):
 * SCENE n — LOCATION — TIME, [VISUAL]/[ACTION] directions, CHARACTER (delivery):
 * dialogue — the format the Episode Generator renders (lib/episodes/screenplay.ts).
 * For use on script paper (`type-script`). No centered cues; delivery stays
 * inline after the name.
 *
 * The format's own words — "Scene", "Characters", the bracketed direction
 * kinds and the time of day (timeOfDayLabel) — are the product's stored
 * screenplay format, so they stay English in every interface language
 * (review item R-14); only the content between them is translated. They are
 * not UI copy and don't belong in the dictionaries.
 */
const FORMAT_WORDS = { scene: "Scene", characters: "Characters" } as const;

/** A scene heading as the product writes it, before uppercasing: "Scene 5 — Hotel steps — Night". */
export function sceneHeadingText(number: number, location: string, time: string): string {
  return `${FORMAT_WORDS.scene} ${number} — ${location} — ${time}`;
}

/** A scene's cast line as the product writes it: "Characters: Elena, Adrian". */
export function sceneCharactersText(characters: readonly string[]): string {
  return `${FORMAT_WORDS.characters}: ${characters.join(", ")}`;
}

export function SceneHeading({ children }: { children: React.ReactNode }) {
  return <p className="font-medium uppercase">{children}</p>;
}

export function Direction({
  kind,
  children,
}: {
  kind: "VISUAL" | "ACTION" | "AUDIO" | "HOOK";
  children: React.ReactNode;
}) {
  return (
    <p className="mt-3">
      <span className="text-paper-muted">[{kind}]</span> {children}
    </p>
  );
}

export function Dialogue({
  character,
  direction,
  children,
}: {
  character: string;
  /** Emotional or delivery direction, e.g. "quiet, certain". */
  direction?: string | null;
  children: React.ReactNode;
}) {
  return (
    <div className="mt-3">
      <p>
        <span className="font-medium uppercase">{character}</span>
        {direction ? <span className="text-paper-muted"> ({direction})</span> : null}
        <span className="font-medium">:</span>
      </p>
      <p className="pl-4">{children}</p>
    </div>
  );
}
