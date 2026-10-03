/** The scene-heading style label that opens every section, e.g. "How it works". */
export function SlugRow({ name, aside }: { name: string; aside?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <p className="text-muted-foreground type-label">{name}</p>
      {aside}
    </div>
  );
}
