"use client";

import Link from "next/link";

import { FieldError } from "@/components/forms/form-fields";
import {
  briefFieldId,
  type BriefErrors,
  type BriefField,
  type BriefOption,
  type StoryBriefValues,
} from "@/components/stories/brief-values";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { EPISODE_LENGTHS, STORY_LIMITS, STORY_PLATFORMS } from "@/lib/config/stories";
import { PROJECT_GENRES } from "@/lib/projects/constants";
import { cn } from "@/lib/utils";

/**
 * The user's story brief: the fields shared by "New story" and "Edit brief".
 * Every input is controlled, so values survive React's post-submit form reset
 * and a failed submission keeps what the user typed. The server validates
 * everything again (lib/validation/story.ts). Values and helpers live in
 * brief-values.ts so server pages can use them too.
 */

/** Radix Select can't hold an empty value; this stands for "none" and is sent as "". */
const NONE = "__none__";
const numberFormat = new Intl.NumberFormat("en-US");
const EPISODE_COUNTS = Array.from(
  { length: STORY_LIMITS.episodesMax - STORY_LIMITS.episodesMin + 1 },
  (_, index) => STORY_LIMITS.episodesMin + index,
);
const SELECT_CLASS = "w-full data-[size=default]:h-11 lg:data-[size=default]:h-9";

type StoryBriefFieldsProps = {
  /** Prefix for element ids, unique per form on the page. */
  idPrefix: string;
  values: StoryBriefValues;
  onChange: (field: BriefField, value: string) => void;
  errors: BriefErrors;
  disabled: boolean;
  projects: BriefOption[];
  /** The user's completed analyses that can inspire the story. */
  analyses: BriefOption[];
};

export function StoryBriefFields({ idPrefix, values, onChange, errors, disabled, projects, analyses }: StoryBriefFieldsProps) {
  const id = (field: BriefField) => briefFieldId(idPrefix, field);
  /** Connects a field to its error and (optional) hint for screen readers. */
  const describe = (field: BriefField, hint?: string) => {
    const error = errors[field]?.length ? `${id(field)}-error` : null;
    const describedBy = [error, hint].filter(Boolean).join(" ");
    return { "aria-invalid": error ? true : undefined, "aria-describedby": describedBy || undefined };
  };

  return (
    <div className="space-y-8">
      <fieldset disabled={disabled} className="min-w-0 space-y-5">
        <legend className="text-sm font-semibold">The idea</legend>

        <div className="space-y-2">
          <Label htmlFor={id("title")}>Working title</Label>
          <Input
            id={id("title")}
            name="title"
            required
            maxLength={STORY_LIMITS.titleMax}
            autoComplete="off"
            placeholder="e.g. The Contract Bride"
            value={values.title}
            onChange={(event) => onChange("title", event.target.value)}
            className="h-11 lg:h-9"
            {...describe("title")}
          />
          <FieldError id={`${id("title")}-error`} errors={errors.title} />
        </div>

        <div className="space-y-2">
          <Label htmlFor={id("premise")}>Premise</Label>
          <p id={`${id("premise")}-hint`} className="text-xs text-muted-foreground">
            The concept in your own words: who it&apos;s about, what they want, what stands in the way. At least{" "}
            {STORY_LIMITS.premiseMin} characters.
          </p>
          <Textarea
            id={id("premise")}
            name="premise"
            required
            placeholder="e.g. A broke violinist agrees to a one-year fake marriage with a cold heir — then discovers his family ruined hers…"
            value={values.premise}
            onChange={(event) => onChange("premise", event.target.value)}
            className="max-h-[28rem] min-h-36 resize-y leading-relaxed"
            {...describe("premise", `${id("premise")}-hint ${id("premise")}-counter`)}
          />
          <FieldError id={`${id("premise")}-error`} errors={errors.premise} />
          <PremiseCounter id={`${id("premise")}-counter`} length={values.premise.trim().length} />
        </div>
      </fieldset>

      <fieldset disabled={disabled} className="min-w-0 space-y-5">
        <legend className="text-sm font-semibold">Style</legend>

        <div className="grid gap-5 sm:grid-cols-2">
          <OptionalSelect
            id={id("genre")}
            name="genre"
            label="Genre"
            value={values.genre}
            onChange={(value) => onChange("genre", value)}
            noneLabel="Not specified"
            options={PROJECT_GENRES.map((genre) => ({ id: genre.value, label: genre.label }))}
            errors={errors.genre}
            disabled={disabled}
            describe={describe("genre")}
          />
          <OptionalSelect
            id={id("platform")}
            name="platform"
            label="Platform"
            value={values.platform}
            onChange={(value) => onChange("platform", value)}
            noneLabel="Not specified"
            options={STORY_PLATFORMS.map((platform) => ({ id: platform.value, label: platform.label }))}
            errors={errors.platform}
            disabled={disabled}
            describe={describe("platform")}
          />
        </div>

        <div className="grid gap-5 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor={id("tone")}>
              Tone <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input
              id={id("tone")}
              name="tone"
              maxLength={STORY_LIMITS.toneMax}
              autoComplete="off"
              placeholder="e.g. Tense, bittersweet"
              value={values.tone}
              onChange={(event) => onChange("tone", event.target.value)}
              className="h-11 lg:h-9"
              {...describe("tone")}
            />
            <FieldError id={`${id("tone")}-error`} errors={errors.tone} />
          </div>
          <div className="space-y-2">
            <Label htmlFor={id("targetAudience")}>
              Target audience <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input
              id={id("targetAudience")}
              name="targetAudience"
              maxLength={STORY_LIMITS.audienceMax}
              autoComplete="off"
              placeholder="e.g. Women 25–40 who love romance reversals"
              value={values.targetAudience}
              onChange={(event) => onChange("targetAudience", event.target.value)}
              className="h-11 lg:h-9"
              {...describe("targetAudience")}
            />
            <FieldError id={`${id("targetAudience")}-error`} errors={errors.targetAudience} />
          </div>
        </div>
      </fieldset>

      <fieldset disabled={disabled} className="min-w-0 space-y-5">
        <legend className="text-sm font-semibold">Format</legend>

        <div className="grid gap-5 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor={id("episodeCount")}>Episodes</Label>
            <input type="hidden" name="episodeCount" value={values.episodeCount} />
            <Select value={values.episodeCount} onValueChange={(value) => onChange("episodeCount", value)} disabled={disabled}>
              <SelectTrigger id={id("episodeCount")} className={SELECT_CLASS} {...describe("episodeCount")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EPISODE_COUNTS.map((count) => (
                  <SelectItem key={count} value={String(count)}>
                    {count} episodes
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError id={`${id("episodeCount")}-error`} errors={errors.episodeCount} />
          </div>
          <div className="space-y-2">
            <Label htmlFor={id("episodeLengthSeconds")}>Episode length</Label>
            <input type="hidden" name="episodeLengthSeconds" value={values.episodeLengthSeconds} />
            <Select
              value={values.episodeLengthSeconds}
              onValueChange={(value) => onChange("episodeLengthSeconds", value)}
              disabled={disabled}
            >
              <SelectTrigger id={id("episodeLengthSeconds")} className={SELECT_CLASS} {...describe("episodeLengthSeconds")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EPISODE_LENGTHS.map((length) => (
                  <SelectItem key={length.value} value={String(length.value)}>
                    {length.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError id={`${id("episodeLengthSeconds")}-error`} errors={errors.episodeLengthSeconds} />
          </div>
        </div>
      </fieldset>

      <fieldset disabled={disabled} className="min-w-0 space-y-5">
        <legend className="text-sm font-semibold">Connections</legend>

        <OptionalSelect
          id={id("projectId")}
          name="projectId"
          label="Project"
          value={values.projectId}
          onChange={(value) => onChange("projectId", value)}
          noneLabel="No project"
          options={projects}
          errors={errors.projectId}
          disabled={disabled}
          describe={describe("projectId", `${id("projectId")}-hint`)}
          hint={
            <p id={`${id("projectId")}-hint`} className="text-xs text-muted-foreground">
              {projects.length > 0 ? (
                "Keep this story with one of your projects."
              ) : (
                <>
                  You don&apos;t have any projects yet.{" "}
                  <Link href="/dashboard/projects/new" className="font-medium text-foreground underline underline-offset-4">
                    Create a project
                  </Link>{" "}
                  to keep your work together, or continue without one.
                </>
              )}
            </p>
          }
        />

        <OptionalSelect
          id={id("sourceAnalysisId")}
          name="sourceAnalysisId"
          label="Inspiration"
          value={values.sourceAnalysisId}
          onChange={(value) => onChange("sourceAnalysisId", value)}
          noneLabel="No inspiration"
          options={analyses}
          errors={errors.sourceAnalysisId}
          disabled={disabled}
          describe={describe("sourceAnalysisId", `${id("sourceAnalysisId")}-hint`)}
          hint={
            <p id={`${id("sourceAnalysisId")}-hint`} className="text-xs text-muted-foreground">
              {analyses.length > 0 ? (
                "Borrow the hooks, pacing and structure of one of your completed analyses — never its characters or plot."
              ) : (
                <>
                  No completed analyses yet.{" "}
                  <Link href="/dashboard/analyzer" className="font-medium text-foreground underline underline-offset-4">
                    Analyze a drama
                  </Link>{" "}
                  to borrow its structure, or continue without one.
                </>
              )}
            </p>
          }
        />
      </fieldset>
    </div>
  );
}

function OptionalSelect({
  id,
  name,
  label,
  value,
  onChange,
  noneLabel,
  options,
  errors,
  disabled,
  describe,
  hint,
}: {
  id: string;
  name: BriefField;
  label: string;
  value: string;
  onChange: (value: string) => void;
  noneLabel: string;
  options: BriefOption[];
  errors?: string[];
  disabled: boolean;
  describe: { "aria-invalid"?: boolean; "aria-describedby"?: string };
  hint?: React.ReactNode;
}) {
  return (
    <div className="min-w-0 space-y-2">
      <Label htmlFor={id}>
        {label} <span className="font-normal text-muted-foreground">(optional)</span>
      </Label>
      <input type="hidden" name={name} value={value} />
      <Select value={value || NONE} onValueChange={(next) => onChange(next === NONE ? "" : next)} disabled={disabled}>
        <SelectTrigger id={id} className={SELECT_CLASS} {...describe}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>{noneLabel}</SelectItem>
          {options.map((option) => (
            <SelectItem key={option.id} value={option.id}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <FieldError id={`${id}-error`} errors={errors} />
      {hint}
    </div>
  );
}

function PremiseCounter({ id, length }: { id: string; length: number }) {
  const { premiseMin, premiseMax } = STORY_LIMITS;
  const over = length > premiseMax;
  const short = length < premiseMin;
  // Announce only when the length crosses a limit, not on every keystroke.
  const bucket = over ? "over" : short ? (length === 0 ? "empty" : "short") : "ok";

  return (
    <div className="text-xs">
      <p id={id} className={cn("tabular-nums", over ? "font-medium text-destructive" : "text-muted-foreground")}>
        {numberFormat.format(length)} / {numberFormat.format(premiseMax)} characters
        {over
          ? ` · ${numberFormat.format(length - premiseMax)} over the limit`
          : short && length > 0
            ? ` · ${numberFormat.format(premiseMin - length)} more needed`
            : null}
      </p>
      <p className="sr-only" aria-live="polite">
        {bucket === "over" ? "The premise is over the character limit." : bucket === "ok" ? "The premise is long enough." : ""}
      </p>
    </div>
  );
}
