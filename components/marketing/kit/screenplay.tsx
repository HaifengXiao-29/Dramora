/**
 * Screenplay blocks in the product's scene format (PROJECT_SPEC §20):
 * SCENE n — LOCATION — TIME, [VISUAL]/[ACTION] directions, CHARACTER (delivery):
 * dialogue — the format the Episode Generator renders (lib/episodes/screenplay.ts).
 * For use on script paper (`type-script`). No centered cues; delivery stays
 * inline after the name.
 */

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
