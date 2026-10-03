/**
 * Screenplay blocks in the product's scene format (PROJECT_SPEC §20):
 * SCENE n — LOCATION — TIME, [VISUAL]/[ACTION] directions, CHARACTER: dialogue.
 * For use on script paper (`type-script`). No centered cues or parentheticals.
 */

export function SceneHeading({ children }: { children: React.ReactNode }) {
  return <p className="font-medium uppercase">{children}</p>;
}

export function Direction({ kind, children }: { kind: "VISUAL" | "ACTION"; children: React.ReactNode }) {
  return (
    <p className="mt-3">
      <span className="text-paper-muted">[{kind}]</span> {children}
    </p>
  );
}

export function Dialogue({ character, children }: { character: string; children: React.ReactNode }) {
  return (
    <div className="mt-3">
      <p className="font-medium uppercase">{character}:</p>
      <p className="pl-4">{children}</p>
    </div>
  );
}
