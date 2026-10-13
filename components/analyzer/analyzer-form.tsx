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
import { creditsLabel, type AppI18n } from "@/lib/i18n/app";
import { useAppI18n } from "@/lib/i18n/app-client";
import { formatNumber, t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";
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
/** What the analysis covers, in order (their text: `form.looksAt`). */
const LOOKS_AT = ["hook", "structure", "characters", "retention", "pacing", "commercial"] as const;

const initialState: AnalyzeFormState = { status: "idle" };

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
  const i18n = useAppI18n();
  const m = i18n.m.analyzer.form;
  const number = (value: number) => formatNumber(value, i18n.locale);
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
        return { status: "error", message: m.connectionError };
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
    if (!title.trim()) found.title = [m.titleRequired];
    if (tooShort) {
      found.sourceText = [t(m.sourceTooShort, { min: number(ANALYZER_LIMITS.sourceMin) })];
    } else if (tooLong) {
      found.sourceText = [t(m.sourceTooLong, { max: number(ANALYZER_LIMITS.sourceMax) })];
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
          <AlertTitle>{m.unavailableTitle}</AlertTitle>
          <AlertDescription>{m.unavailableDescription}</AlertDescription>
        </Alert>
      ) : null}

      <fieldset disabled={pending || !available} className="min-w-0 space-y-5">
        <legend className="sr-only">{m.legend}</legend>

        <div className="space-y-2">
          <Label htmlFor="analyzer-title">{m.titleLabel}</Label>
          <Input
            id="analyzer-title"
            name="title"
            required
            maxLength={ANALYZER_LIMITS.titleMax}
            autoComplete="off"
            placeholder={m.titlePlaceholder}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            className="h-11 lg:h-9"
            {...fieldA11y("analyzer-title", errors.title)}
          />
          <FieldError id="analyzer-title-error" errors={errors.title} />
        </div>

        <div className="grid gap-5 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="analyzer-kind">{m.sourceKindLabel}</Label>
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
                    {i18n.m.labels.sourceKinds[kind.value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError id="analyzer-kind-error" errors={errors.sourceKind} />
          </div>

          <div className="space-y-2">
            <Label htmlFor="analyzer-genre">{rich(m.genreLabel, { optional: optionalHint })}</Label>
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
                <SelectItem value={NONE}>{m.genreNone}</SelectItem>
                {PROJECT_GENRES.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {i18n.m.labels.genres[option.value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError id="analyzer-genre-error" errors={errors.genre} />
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="analyzer-project">{rich(m.projectLabel, { optional: optionalHint })}</Label>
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
              <SelectItem value={NONE}>{m.projectNone}</SelectItem>
              {projects.map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldError id="analyzer-project-error" errors={errors.projectId} />
          <p id="analyzer-project-hint" className="text-xs text-muted-foreground">
            {projects.length > 0
              ? m.projectHint
              : rich(m.noProjectsHint, {
                  link: (text) => (
                    <Link href="/dashboard/projects/new" className="font-medium text-foreground underline underline-offset-4">
                      {text}
                    </Link>
                  ),
                })}
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="analyzer-source">{m.sourceLabel}</Label>
          <p id="analyzer-source-hint" className="text-xs text-muted-foreground">
            {t(m.sourceHint, { min: number(ANALYZER_LIMITS.sourceMin), max: number(ANALYZER_LIMITS.sourceMax) })}
          </p>
          <Textarea
            id="analyzer-source"
            name="sourceText"
            required
            spellCheck={false}
            placeholder={m.sourcePlaceholder}
            value={sourceText}
            onChange={(event) => setSourceText(event.target.value)}
            className="max-h-[36rem] min-h-64 resize-y leading-relaxed"
            aria-invalid={errors.sourceText?.length ? true : undefined}
            aria-describedby={sourceDescribedBy}
          />
          <FieldError id="analyzer-source-error" errors={errors.sourceText} />
          <SourceCounter id={counterId} length={length} i18n={i18n} />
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
            <AlertTitle>{m.notEnoughTitle}</AlertTitle>
            <AlertDescription>
              <p>
                {rich(
                  m.notEnoughLead,
                  { hint: () => <CreditTopUpHint path={creditPath} i18n={i18n} /> },
                  { cost: creditsLabel(cost, i18n), balance: number(balance ?? 0) },
                )}
              </p>
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Coins className="size-4 shrink-0" aria-hidden="true" />
            <span>
              {rich(
                m.cost,
                { amount: (text) => <span className="font-medium text-foreground">{text}</span> },
                { amount: creditsLabel(cost, i18n) },
              )}
              {" · "}
              {balance === null
                ? m.balanceUnavailable
                : rich(
                    m.balance,
                    {
                      amount: (text) => (
                        <span className={cn("font-medium text-foreground", insufficient && "text-destructive")}>{text}</span>
                      ),
                    },
                    { amount: creditsLabel(balance, i18n) },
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
                {m.analyzing}
              </>
            ) : (
              t(m.submit, { cost: creditsLabel(cost, i18n) })
            )}
          </Button>
        </div>

        <div role="status" aria-live="polite">
          {pending ? (
            <p className="text-sm font-medium">{m.pendingStatus}</p>
          ) : null}
        </div>
        {pending ? <PendingDetails i18n={i18n} /> : null}
      </div>
    </form>
  );
}

/** The "(optional)" after a field's label. */
function optionalHint(text: string) {
  return <span className="font-normal text-muted-foreground">{text}</span>;
}

function SourceCounter({ id, length, i18n }: { id: string; length: number; i18n: AppI18n }) {
  const m = i18n.m.analyzer.form;
  const number = (value: number) => formatNumber(value, i18n.locale);
  const { sourceMin, sourceMax } = ANALYZER_LIMITS;
  const over = length > sourceMax;
  const short = length < sourceMin;
  // Announce only when the length crosses a limit, not on every keystroke.
  const bucket = over ? "over" : short ? (length === 0 ? "empty" : "short") : "ok";

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs">
      <p id={id} className={cn("tabular-nums", over ? "font-medium text-destructive" : "text-muted-foreground")}>
        {over
          ? t(m.counterOver, { length: number(length), max: number(sourceMax), over: number(length - sourceMax) })
          : short && length > 0
            ? t(m.counterShort, { length: number(length), max: number(sourceMax), needed: number(sourceMin - length) })
            : t(m.counter, { length: number(length), max: number(sourceMax) })}
      </p>
      <p className="sr-only" aria-live="polite">
        {bucket === "over" ? m.overLimit : bucket === "ok" ? m.longEnough : ""}
      </p>
    </div>
  );
}

/** Shown while the request runs. A list of what the analysis covers — not progress. */
function PendingDetails({ i18n }: { i18n: AppI18n }) {
  const m = i18n.m.analyzer.form;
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
        <p className="font-medium">{m.looksAtTitle}</p>
        <p className="text-xs text-muted-foreground tabular-nums" aria-hidden="true">
          {t(m.elapsed, { time: elapsed })}
        </p>
      </div>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
        {LOOKS_AT.map((item) => (
          <li key={item}>{m.looksAt[item]}</li>
        ))}
      </ul>
    </div>
  );
}
