"use client";

import { CircleAlert, Coins, Loader2, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";

import { CreditTopUpHint } from "@/components/credits/credit-top-up-hint";
import { FieldError, fieldA11y } from "@/components/forms/form-fields";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { analyzeDrama, type AnalyzeFormState } from "@/lib/analyzer/actions";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { ANALYZER_LIMITS, SOURCE_KINDS, type SourceKind } from "@/lib/config/analyzer";
import { formatCredits } from "@/lib/config/credits";
import { PROJECT_GENRES } from "@/lib/projects/constants";
import type { AnalyzeFormField } from "@/lib/validation/analyzer";
import { cn } from "@/lib/utils";

export type AnalyzerFormDefaults = {
  projectId: string;
  title: string;
  sourceKind: SourceKind;
  genre: string;
  sourceText: string;
};

type AnalyzerFormProps = {
  projects: { id: string; name: string }[];
  defaults: AnalyzerFormDefaults;
  /** Server-decided cost of one analysis (display only — the server charges). */
  cost: number;
  /** Current balance, or null when it couldn't be read. */
  balance: number | null;
  /** Where this user can get more credits (decided on the server, see lib/billing/credit-path.ts). */
  creditPath: CreditTopUpPath;
  /** False when no AI provider is configured in this environment. */
  available: boolean;
};

/** Radix Select can't hold an empty value; this stands for "none" and is sent as "". */
const NONE = "__none__";
type VisibleField = Exclude<AnalyzeFormField, "requestId">;
const FIELD_ORDER: VisibleField[] = ["title", "sourceKind", "genre", "projectId", "sourceText"];
const FIELD_IDS: Record<VisibleField, string> = {
  projectId: "analyzer-project",
  title: "analyzer-title",
  sourceKind: "analyzer-kind",
  genre: "analyzer-genre",
  sourceText: "analyzer-source",
};
const LOOKS_AT = [
  "The opening hook and why it holds attention",
  "Story structure, from setup to cliffhanger",
  "Characters, goals and relationships",
  "Retention mechanisms: curiosity gaps, reveals, reversals",
  "Pacing and emotional beats",
  "Short-drama commercial elements and reusable patterns",
];
const CONNECTION_ERROR =
  "We couldn't confirm your analysis — the connection may have dropped. Try again: resubmitting the same text won't charge you twice.";

const initialState: AnalyzeFormState = { status: "idle" };
const numberFormat = new Intl.NumberFormat("en-US");

/** A v4 UUID. randomUUID needs a secure context, so fall back to getRandomValues (e.g. a LAN dev URL). */
function newRequestId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** True for Next.js control flow (the success redirect), which must propagate. */
function isNavigation(error: unknown): boolean {
  try {
    unstable_rethrow(error);
    return false;
  } catch {
    return true;
  }
}

export function AnalyzerForm({ projects, defaults, cost, balance, creditPath, available }: AnalyzerFormProps) {
  const [projectId, setProjectId] = useState(defaults.projectId || NONE);
  const [title, setTitle] = useState(defaults.title);
  const [sourceKind, setSourceKind] = useState<string>(defaults.sourceKind);
  const [genre, setGenre] = useState(defaults.genre || NONE);
  const [sourceText, setSourceText] = useState(defaults.sourceText);
  /** Errors found before submitting; replaced by the server's answer on the next submission. */
  const [localErrors, setLocalErrors] = useState<Partial<Record<AnalyzeFormField, string[]>> | null>(null);

  /**
   * One request id per submission. A retry of the same content (double click,
   * dropped connection) reuses it, so the server replays instead of charging
   * again; changed content, a settled failure or a success starts a new one.
   */
  const attempt = useRef<{ id: string; fingerprint: string } | null>(null);
  const submitting = useRef(false);
  const messageRef = useRef<HTMLDivElement>(null);

  const [state, formAction, pending] = useActionState(
    async (previous: AnalyzeFormState, formData: FormData): Promise<AnalyzeFormState> => {
      const fingerprint = (["projectId", "title", "sourceKind", "genre", "sourceText"] as const)
        .map((field) => String(formData.get(field) ?? ""))
        .join("\u0000");
      if (attempt.current?.fingerprint !== fingerprint) attempt.current = { id: newRequestId(), fingerprint };
      formData.set("requestId", attempt.current.id);

      try {
        const result = await analyzeDrama(previous, formData);
        if (result.retryable) attempt.current = null;
        return result;
      } catch (error) {
        if (isNavigation(error)) {
          attempt.current = null;
          throw error;
        }
        // The request may or may not have reached the server: keep the id so a retry replays it.
        return { status: "error", message: CONNECTION_ERROR };
      } finally {
        submitting.current = false;
      }
    },
    initialState,
  );

  // Move focus to the first problem the server reported.
  useEffect(() => {
    if (state.status !== "error") return;
    const field = FIELD_ORDER.find((name) => state.fieldErrors?.[name]?.length);
    if (field) focusField(field);
    else messageRef.current?.focus();
  }, [state]);

  const shown = localErrors ? { status: "error" as const, fieldErrors: localErrors } : state;
  const errors = pending ? {} : (shown.fieldErrors ?? {});
  // The request id has no field of its own: its error (if any) is the form message.
  const formMessage =
    !pending && !localErrors && state.status === "error"
      ? (state.fieldErrors?.requestId?.[0] ?? state.message)
      : undefined;

  const length = sourceText.trim().length;
  const tooShort = length < ANALYZER_LIMITS.sourceMin;
  const tooLong = length > ANALYZER_LIMITS.sourceMax;
  const insufficient = balance !== null && balance < cost;
  const blocked = !available || insufficient;

  function focusField(field: VisibleField) {
    document.getElementById(FIELD_IDS[field])?.focus();
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    if (submitting.current || blocked) {
      event.preventDefault();
      return;
    }
    const found: Partial<Record<VisibleField, string[]>> = {};
    if (!title.trim()) found.title = ["Give the drama a title."];
    if (tooShort) {
      found.sourceText = [
        `Paste at least ${numberFormat.format(ANALYZER_LIMITS.sourceMin)} characters so there's a story to analyze.`,
      ];
    } else if (tooLong) {
      found.sourceText = [`Keep the text under ${numberFormat.format(ANALYZER_LIMITS.sourceMax)} characters.`];
    }
    const first = FIELD_ORDER.find((name) => found[name]);
    if (first) {
      event.preventDefault();
      setLocalErrors(found);
      focusField(first);
      return;
    }
    setLocalErrors(null);
    submitting.current = true;
  }

  const counterId = "analyzer-source-counter";
  const sourceDescribedBy = [errors.sourceText?.length ? "analyzer-source-error" : null, "analyzer-source-hint", counterId]
    .filter(Boolean)
    .join(" ");

  return (
    <form action={formAction} onSubmit={handleSubmit} className="space-y-6" noValidate aria-busy={pending}>
      {!available ? (
        <Alert>
          <CircleAlert />
          <AlertTitle>The analyzer isn&apos;t available here</AlertTitle>
          <AlertDescription>
            No AI provider is configured in this environment, so analyses can&apos;t run. Nothing will be charged.
          </AlertDescription>
        </Alert>
      ) : null}

      <fieldset disabled={pending || !available} className="min-w-0 space-y-5">
        <legend className="sr-only">Drama details</legend>

        <div className="space-y-2">
          <Label htmlFor="analyzer-title">Title</Label>
          <Input
            id="analyzer-title"
            name="title"
            required
            maxLength={ANALYZER_LIMITS.titleMax}
            autoComplete="off"
            placeholder="e.g. Signed in Rain, episodes 1–3"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            className="h-11 lg:h-9"
            {...fieldA11y("analyzer-title", errors.title)}
          />
          <FieldError id="analyzer-title-error" errors={errors.title} />
        </div>

        <div className="grid gap-5 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="analyzer-kind">What are you pasting?</Label>
            <input type="hidden" name="sourceKind" value={sourceKind} />
            <Select value={sourceKind} onValueChange={setSourceKind} disabled={pending || !available}>
              <SelectTrigger
                id="analyzer-kind"
                className="w-full data-[size=default]:h-11 lg:data-[size=default]:h-9"
                {...fieldA11y("analyzer-kind", errors.sourceKind)}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SOURCE_KINDS.map((kind) => (
                  <SelectItem key={kind.value} value={kind.value}>
                    {kind.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError id="analyzer-kind-error" errors={errors.sourceKind} />
          </div>

          <div className="space-y-2">
            <Label htmlFor="analyzer-genre">
              Genre <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <input type="hidden" name="genre" value={genre === NONE ? "" : genre} />
            <Select value={genre} onValueChange={setGenre} disabled={pending || !available}>
              <SelectTrigger
                id="analyzer-genre"
                className="w-full data-[size=default]:h-11 lg:data-[size=default]:h-9"
                {...fieldA11y("analyzer-genre", errors.genre)}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>Not specified</SelectItem>
                {PROJECT_GENRES.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError id="analyzer-genre-error" errors={errors.genre} />
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="analyzer-project">
            Project <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <input type="hidden" name="projectId" value={projectId === NONE ? "" : projectId} />
          <Select value={projectId} onValueChange={setProjectId} disabled={pending || !available}>
            <SelectTrigger
              id="analyzer-project"
              className="w-full data-[size=default]:h-11 lg:data-[size=default]:h-9"
              aria-describedby={errors.projectId?.length ? "analyzer-project-error" : "analyzer-project-hint"}
              aria-invalid={errors.projectId?.length ? true : undefined}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>No project</SelectItem>
              {projects.map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldError id="analyzer-project-error" errors={errors.projectId} />
          <p id="analyzer-project-hint" className="text-xs text-muted-foreground">
            {projects.length > 0 ? (
              "Keep this analysis with one of your projects."
            ) : (
              <>
                You don&apos;t have any projects yet.{" "}
                <Link
                  href="/dashboard/projects/new"
                  className="font-medium text-foreground underline underline-offset-4"
                >
                  Create a project
                </Link>{" "}
                to keep analyses together, or analyze without one.
              </>
            )}
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="analyzer-source">Script, transcript or story</Label>
          <p id="analyzer-source-hint" className="text-xs text-muted-foreground">
            Paste the text of one or more episodes, a transcript, or a synopsis — at least{" "}
            {numberFormat.format(ANALYZER_LIMITS.sourceMin)} and up to {numberFormat.format(ANALYZER_LIMITS.sourceMax)}{" "}
            characters. Video links can&apos;t be analyzed.
          </p>
          <Textarea
            id="analyzer-source"
            name="sourceText"
            required
            spellCheck={false}
            placeholder="Paste your short drama script, transcript, or story here..."
            value={sourceText}
            onChange={(event) => setSourceText(event.target.value)}
            className="max-h-[36rem] min-h-64 resize-y leading-relaxed"
            aria-invalid={errors.sourceText?.length ? true : undefined}
            aria-describedby={sourceDescribedBy}
          />
          <FieldError id="analyzer-source-error" errors={errors.sourceText} />
          <SourceCounter id={counterId} length={length} />
        </div>
      </fieldset>

      <div className="space-y-4 border-t pt-5">
        {formMessage ? (
          <div ref={messageRef} tabIndex={-1} className="rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
            <Alert variant="destructive">
              <CircleAlert />
              <AlertDescription>{formMessage}</AlertDescription>
            </Alert>
          </div>
        ) : null}

        {available && insufficient ? (
          <Alert id="analyzer-blocked-reason" role="status">
            <TriangleAlert />
            <AlertTitle>Not enough credits</AlertTitle>
            <AlertDescription>
              <p>
                An analysis costs {formatCredits(cost)} credits and you have {formatCredits(balance ?? 0)}.{" "}
                <CreditTopUpHint path={creditPath} />
              </p>
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Coins className="size-4 shrink-0" aria-hidden="true" />
            <span>
              Cost: <span className="font-medium text-foreground">{formatCredits(cost)} credits</span>
              {" · "}
              {balance === null ? (
                "Balance unavailable"
              ) : (
                <>
                  You have{" "}
                  <span className={cn("font-medium text-foreground", insufficient && "text-destructive")}>
                    {formatCredits(balance)} {balance === 1 ? "credit" : "credits"}
                  </span>
                </>
              )}
            </span>
          </p>
          <Button
            type="submit"
            size="lg"
            className="h-11 w-full px-4 sm:w-auto"
            disabled={pending || blocked}
            aria-disabled={pending || blocked}
            aria-describedby={available && insufficient ? "analyzer-blocked-reason" : undefined}
          >
            {pending ? (
              <>
                <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                Analyzing…
              </>
            ) : (
              `Analyze drama · ${formatCredits(cost)} credits`
            )}
          </Button>
        </div>

        <div role="status" aria-live="polite">
          {pending ? (
            <p className="text-sm font-medium">
              Analyzing — this usually takes under a minute. Don&apos;t close this tab.
            </p>
          ) : null}
        </div>
        {pending ? <PendingDetails /> : null}
      </div>
    </form>
  );
}

function SourceCounter({ id, length }: { id: string; length: number }) {
  const { sourceMin, sourceMax } = ANALYZER_LIMITS;
  const over = length > sourceMax;
  const short = length < sourceMin;
  // Announce only when the length crosses a limit, not on every keystroke.
  const bucket = over ? "over" : short ? (length === 0 ? "empty" : "short") : "ok";

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs">
      <p id={id} className={cn("tabular-nums", over ? "font-medium text-destructive" : "text-muted-foreground")}>
        {numberFormat.format(length)} / {numberFormat.format(sourceMax)} characters
        {over
          ? ` · ${numberFormat.format(length - sourceMax)} over the limit`
          : short && length > 0
            ? ` · ${numberFormat.format(sourceMin - length)} more needed`
            : null}
      </p>
      <p className="sr-only" aria-live="polite">
        {bucket === "over"
          ? "The text is over the character limit."
          : bucket === "ok"
            ? "The text is long enough to analyze."
            : ""}
      </p>
    </div>
  );
}

/** Shown while the request runs. A list of what the analysis covers — not progress. */
function PendingDetails() {
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => setSeconds((value) => value + 1), 1000);
    // Leaving now doesn't lose the analysis (it appears in history), but warn anyway.
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    window.addEventListener("beforeunload", warn);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("beforeunload", warn);
    };
  }, []);

  const minutes = Math.floor(seconds / 60);
  const elapsed = `${minutes}:${String(seconds % 60).padStart(2, "0")}`;

  return (
    <div className="rounded-lg border bg-muted/40 p-4 text-sm">
      <div className="flex items-center justify-between gap-4">
        <p className="font-medium">What the analysis looks at</p>
        <p className="text-xs text-muted-foreground tabular-nums" aria-hidden="true">
          Elapsed {elapsed}
        </p>
      </div>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
        {LOOKS_AT.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}
