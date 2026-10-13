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
import { episodeLengthDisplay, type AppI18n } from "@/lib/i18n/app";
import { useAppI18n } from "@/lib/i18n/app-client";
import { formatNumber, t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";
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
const EPISODE_COUNTS = Array.from(
  { length: STORY_LIMITS.episodesMax - STORY_LIMITS.episodesMin + 1 },
  (_, index) => STORY_LIMITS.episodesMin + index,
);
const SELECT_CLASS = "w-full data-[size=default]:h-11 lg:data-[size=default]:h-9";
const HINT_LINK = "font-medium text-foreground underline underline-offset-4";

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
  const i18n = useAppI18n();
  const m = i18n.m.stories.fields;
  /** A field's label with "(optional)" after it. */
  const optional = (label: string) =>
    rich(m.withOptional, { o: (text) => <span className="font-normal text-muted-foreground">{text}</span> }, { label });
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
        <legend className="text-sm font-semibold">{m.idea}</legend>

        <div className="space-y-2">
          <Label htmlFor={id("title")}>{m.titleLabel}</Label>
          <Input
            id={id("title")}
            name="title"
            required
            maxLength={STORY_LIMITS.titleMax}
            autoComplete="off"
            placeholder={m.titlePlaceholder}
            value={values.title}
            onChange={(event) => onChange("title", event.target.value)}
            className="h-11 lg:h-9"
            {...describe("title")}
          />
          <FieldError id={`${id("title")}-error`} errors={errors.title} />
        </div>

        <div className="space-y-2">
          <Label htmlFor={id("premise")}>{m.premiseLabel}</Label>
          <p id={`${id("premise")}-hint`} className="text-xs text-muted-foreground">
            {t(m.premiseHint, { min: STORY_LIMITS.premiseMin })}
          </p>
          <Textarea
            id={id("premise")}
            name="premise"
            required
            placeholder={m.premisePlaceholder}
            value={values.premise}
            onChange={(event) => onChange("premise", event.target.value)}
            className="max-h-[28rem] min-h-36 resize-y leading-relaxed"
            {...describe("premise", `${id("premise")}-hint ${id("premise")}-counter`)}
          />
          <FieldError id={`${id("premise")}-error`} errors={errors.premise} />
          <PremiseCounter id={`${id("premise")}-counter`} length={values.premise.trim().length} i18n={i18n} />
        </div>
      </fieldset>

      <fieldset disabled={disabled} className="min-w-0 space-y-5">
        <legend className="text-sm font-semibold">{m.style}</legend>

        <div className="grid gap-5 sm:grid-cols-2">
          <OptionalSelect
            id={id("genre")}
            name="genre"
            label={optional(m.genre)}
            value={values.genre}
            onChange={(value) => onChange("genre", value)}
            noneLabel={m.notSpecified}
            options={PROJECT_GENRES.map((genre) => ({ id: genre.value, label: i18n.m.labels.genres[genre.value] }))}
            errors={errors.genre}
            disabled={disabled}
            describe={describe("genre")}
          />
          <OptionalSelect
            id={id("platform")}
            name="platform"
            label={optional(m.platform)}
            value={values.platform}
            onChange={(value) => onChange("platform", value)}
            noneLabel={m.notSpecified}
            options={STORY_PLATFORMS.map((platform) => ({
              id: platform.value,
              label: i18n.m.labels.storyPlatforms[platform.value],
            }))}
            errors={errors.platform}
            disabled={disabled}
            describe={describe("platform")}
          />
        </div>

        <div className="grid gap-5 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor={id("tone")}>
              {optional(m.tone)}
            </Label>
            <Input
              id={id("tone")}
              name="tone"
              maxLength={STORY_LIMITS.toneMax}
              autoComplete="off"
              placeholder={m.tonePlaceholder}
              value={values.tone}
              onChange={(event) => onChange("tone", event.target.value)}
              className="h-11 lg:h-9"
              {...describe("tone")}
            />
            <FieldError id={`${id("tone")}-error`} errors={errors.tone} />
          </div>
          <div className="space-y-2">
            <Label htmlFor={id("targetAudience")}>
              {optional(m.audience)}
            </Label>
            <Input
              id={id("targetAudience")}
              name="targetAudience"
              maxLength={STORY_LIMITS.audienceMax}
              autoComplete="off"
              placeholder={m.audiencePlaceholder}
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
        <legend className="text-sm font-semibold">{m.format}</legend>

        <div className="grid gap-5 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor={id("episodeCount")}>{m.episodes}</Label>
            <input type="hidden" name="episodeCount" value={values.episodeCount} />
            <Select value={values.episodeCount} onValueChange={(value) => onChange("episodeCount", value)} disabled={disabled}>
              <SelectTrigger id={id("episodeCount")} className={SELECT_CLASS} {...describe("episodeCount")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EPISODE_COUNTS.map((count) => (
                  <SelectItem key={count} value={String(count)}>
                    {t(m.episodeCountOption, { count: formatNumber(count, i18n.locale) })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError id={`${id("episodeCount")}-error`} errors={errors.episodeCount} />
          </div>
          <div className="space-y-2">
            <Label htmlFor={id("episodeLengthSeconds")}>{m.episodeLength}</Label>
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
                    {episodeLengthDisplay(length.value, i18n)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError id={`${id("episodeLengthSeconds")}-error`} errors={errors.episodeLengthSeconds} />
          </div>
        </div>
      </fieldset>

      <fieldset disabled={disabled} className="min-w-0 space-y-5">
        <legend className="text-sm font-semibold">{m.connections}</legend>

        <OptionalSelect
          id={id("projectId")}
          name="projectId"
          label={optional(m.project)}
          value={values.projectId}
          onChange={(value) => onChange("projectId", value)}
          noneLabel={m.noProject}
          options={projects}
          errors={errors.projectId}
          disabled={disabled}
          describe={describe("projectId", `${id("projectId")}-hint`)}
          hint={
            <p id={`${id("projectId")}-hint`} className="text-xs text-muted-foreground">
              {projects.length > 0
                ? m.projectHint
                : rich(m.noProjectsHint, {
                    link: (text) => (
                      <Link href="/dashboard/projects/new" className={HINT_LINK}>
                        {text}
                      </Link>
                    ),
                  })}
            </p>
          }
        />

        <OptionalSelect
          id={id("sourceAnalysisId")}
          name="sourceAnalysisId"
          label={optional(m.inspiration)}
          value={values.sourceAnalysisId}
          onChange={(value) => onChange("sourceAnalysisId", value)}
          noneLabel={m.noInspiration}
          options={analyses}
          errors={errors.sourceAnalysisId}
          disabled={disabled}
          describe={describe("sourceAnalysisId", `${id("sourceAnalysisId")}-hint`)}
          hint={
            <p id={`${id("sourceAnalysisId")}-hint`} className="text-xs text-muted-foreground">
              {analyses.length > 0
                ? m.inspirationHint
                : rich(m.noAnalysesHint, {
                    link: (text) => (
                      <Link href="/dashboard/analyzer" className={HINT_LINK}>
                        {text}
                      </Link>
                    ),
                  })}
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
  /** The label, with "(optional)" after it. */
  label: React.ReactNode;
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
        {label}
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

function PremiseCounter({ id, length, i18n }: { id: string; length: number; i18n: AppI18n }) {
  const m = i18n.m.stories.fields;
  const format = (value: number) => formatNumber(value, i18n.locale);
  const { premiseMin, premiseMax } = STORY_LIMITS;
  const over = length > premiseMax;
  const short = length < premiseMin;
  // Announce only when the length crosses a limit, not on every keystroke.
  const bucket = over ? "over" : short ? (length === 0 ? "empty" : "short") : "ok";

  return (
    <div className="text-xs">
      <p id={id} className={cn("tabular-nums", over ? "font-medium text-destructive" : "text-muted-foreground")}>
        {over
          ? t(m.premiseCounterOver, { length: format(length), max: format(premiseMax), count: format(length - premiseMax) })
          : short && length > 0
            ? t(m.premiseCounterShort, { length: format(length), max: format(premiseMax), count: format(premiseMin - length) })
            : t(m.premiseCounter, { length: format(length), max: format(premiseMax) })}
      </p>
      <p className="sr-only" aria-live="polite">
        {bucket === "over" ? m.premiseOverAnnouncement : bucket === "ok" ? m.premiseOkAnnouncement : ""}
      </p>
    </div>
  );
}
