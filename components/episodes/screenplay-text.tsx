import { cn } from "@/lib/utils";

/**
 * The screenplay text (generated or the user's edit) with light screenplay
 * formatting: scene headings, tags such as [VISUAL], character cues and their
 * dialogue, transitions. Formatting is a reading aid only — every line is
 * rendered as plain text (never as HTML), unknown lines are shown as written,
 * and long lines wrap.
 */

type ScreenplayLine =
  | { kind: "blank" }
  | { kind: "title"; text: string }
  | { kind: "scene"; text: string }
  | { kind: "tag"; tag: string; text: string }
  | { kind: "label"; label: string; text: string }
  | { kind: "cue"; name: string; direction: string | null }
  | { kind: "dialogue"; text: string }
  | { kind: "transition"; text: string }
  | { kind: "text"; text: string };

const TITLE = /^EPISODE \d{1,2}\b/;
const SCENE = /^SCENE \d{1,2}\b/i;
const TAG = /^\[([A-Z][A-Z ]{0,19})\]\s*(.*)$/;
const LABEL = /^(Objective|Opening hook|Characters|Ending cliffhanger):\s*(.*)$/i;
/** "MARA (whispering, furious):" — a name without lowercase letters, an optional direction, a colon. */
const CUE = /^([^:()]{1,80}?)(?:\s*\(([^()]{1,160})\))?:$/;
const TRANSITION_WORDS = /\b(CUT|FADE|DISSOLVE|SMASH|MATCH|WIPE|IRIS|JUMP)\b/;

const hasLetter = (value: string) => /\p{L}/u.test(value);
const hasLowercase = (value: string) => /\p{Ll}/u.test(value);

function classify(lines: string[]): ScreenplayLine[] {
  const result: ScreenplayLine[] = [];
  let inDialogue = false;

  lines.forEach((raw, index) => {
    const line = raw.trim();
    const next = lines[index + 1]?.trim() ?? "";
    const previous = index > 0 ? (lines[index - 1]?.trim() ?? "") : "";

    if (line === "") {
      inDialogue = false;
      result.push({ kind: "blank" });
      return;
    }
    // Only the first line with text can be the title.
    if (TITLE.test(line) && !result.some((entry) => entry.kind !== "blank")) {
      result.push({ kind: "title", text: line });
      return;
    }
    if (SCENE.test(line)) {
      inDialogue = false;
      result.push({ kind: "scene", text: line });
      return;
    }
    const tag = TAG.exec(line);
    if (tag) {
      inDialogue = false;
      result.push({ kind: "tag", tag: tag[1], text: tag[2] });
      return;
    }
    const label = LABEL.exec(line);
    if (label && !inDialogue) {
      result.push({ kind: "label", label: label[1], text: label[2] });
      return;
    }
    const cue = CUE.exec(line);
    if (cue && next !== "" && hasLetter(cue[1]) && !hasLowercase(cue[1])) {
      inDialogue = true;
      result.push({ kind: "cue", name: cue[1].trim(), direction: cue[2]?.trim() ?? null });
      return;
    }
    if (inDialogue) {
      result.push({ kind: "dialogue", text: line });
      return;
    }
    if (
      previous === "" &&
      next === "" &&
      hasLetter(line) &&
      !hasLowercase(line) &&
      line.length <= 60 &&
      (line.endsWith(":") || TRANSITION_WORDS.test(line))
    ) {
      result.push({ kind: "transition", text: line });
      return;
    }
    result.push({ kind: "text", text: raw.trimEnd() });
  });

  return result;
}

export function ScreenplayText({ text, className }: { text: string; className?: string }) {
  const lines = classify(text.split(/\r?\n/));

  return (
    <div
      className={cn(
        "max-w-3xl min-w-0 font-mono text-[0.8125rem] leading-relaxed break-words sm:text-sm [&>*]:whitespace-pre-wrap",
        className,
      )}
    >
      {lines.map((line, index) => {
        switch (line.kind) {
          case "blank":
            return <div key={index} className="h-3" aria-hidden="true" />;
          case "title":
            return (
              <p key={index} className="text-base font-semibold">
                {line.text}
              </p>
            );
          case "scene":
            return (
              <h3 key={index} className="mt-4 border-t pt-4 font-semibold first:mt-0 first:border-t-0 first:pt-0">
                {line.text}
              </h3>
            );
          case "tag":
            return (
              <p key={index} className={cn(line.tag !== "ACTION" && "text-muted-foreground")}>
                <span className="mr-2 text-xs font-semibold tracking-wide text-muted-foreground">[{line.tag}]</span>
                {line.text}
              </p>
            );
          case "label":
            return (
              <p key={index}>
                <span className="font-semibold">{line.label}:</span> {line.text}
              </p>
            );
          case "cue":
            return (
              <p key={index} className="mt-1 pl-4 font-semibold sm:pl-24">
                {line.name}
                {line.direction ? (
                  <span className="font-normal text-muted-foreground italic"> ({line.direction})</span>
                ) : null}
                :
              </p>
            );
          case "dialogue":
            return (
              <p key={index} className="pl-4 sm:pr-12 sm:pl-12">
                {line.text}
              </p>
            );
          case "transition":
            return (
              <p key={index} className="text-right font-semibold">
                {line.text}
              </p>
            );
          case "text":
            return <p key={index}>{line.text}</p>;
        }
      })}
    </div>
  );
}
