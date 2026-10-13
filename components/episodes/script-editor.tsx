"use client";

import { CircleAlert, Loader2, Save } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";

import { FieldError } from "@/components/forms/form-fields";
import { newRequestId } from "@/components/stories/request-id";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { EPISODE_LIMITS } from "@/lib/config/episodes";
import { saveEpisodeEditAction, type SaveEpisodeEditState } from "@/lib/episodes/actions";
import { useAppI18n } from "@/lib/i18n/app-client";
import { formatNumber, t } from "@/lib/i18n/format";
import { cn } from "@/lib/utils";

/**
 * Edits the screenplay text of the current version; saving creates a new,
 * free version (the production breakdown carries over unchanged). The edit is
 * based on the version that was current when the editor opened: if the script
 * changed since (e.g. in another tab), the server refuses and nothing is lost
 * here.
 *
 * Request ids: a save gets a fresh id unless it repeats an attempt whose
 * answer never arrived (same text after a dropped connection) — then it reuses
 * that id, so the server replays the earlier save instead of adding a
 * duplicate version.
 */

const initialState: SaveEpisodeEditState = { status: "idle" };

type ScriptEditorProps = {
  storyId: string;
  episodeNumber: number;
  /** The current version being edited. */
  baseVersionId: string;
  initialText: string;
  /** Leave the editor (after saving, or discarding changes). */
  onClose: () => void;
};

export function ScriptEditor({ storyId, episodeNumber, baseVersionId, initialText, onClose }: ScriptEditorProps) {
  const router = useRouter();
  const i18n = useAppI18n();
  const copy = i18n.m.episodes.editor;
  const number = (value: number) => formatNumber(value, i18n.locale);
  const id = useId();
  // Fixed for this editing session, even if the page refreshes underneath.
  const [base] = useState({ versionId: baseVersionId, text: initialText });
  const [text, setText] = useState(initialText);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const attempt = useRef<{ id: string; fingerprint: string } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messageRef = useRef<HTMLDivElement>(null);

  const [state, formAction, pending] = useActionState(
    async (previous: SaveEpisodeEditState, formData: FormData): Promise<SaveEpisodeEditState> => {
      const fingerprint = `${base.versionId}\u0000${String(formData.get("scriptText") ?? "")}`;
      if (attempt.current?.fingerprint !== fingerprint) attempt.current = { id: newRequestId(), fingerprint };
      formData.set("requestId", attempt.current.id);

      let result: SaveEpisodeEditState;
      try {
        result = await saveEpisodeEditAction(previous, formData);
      } catch {
        // The request may or may not have reached the server: keep the id so a retry replays it.
        router.refresh();
        return { status: "error", message: copy.connectionError };
      }

      // The server answered: the next save is a new request.
      attempt.current = null;
      if (result.status === "success") {
        toast.success(result.message ?? copy.saved);
        onClose();
      }
      router.refresh();
      return result;
    },
    initialState,
  );

  const length = text.length;
  const over = length > EPISODE_LIMITS.scriptTextMax;
  const empty = text.trim() === "";
  const dirty = text !== base.text;
  const saveDisabled = pending || !dirty || over || empty;
  const scriptErrors = state.status === "error" ? state.fieldErrors?.scriptText : undefined;
  const formError = state.status === "error" && !scriptErrors?.length ? (state.message ?? copy.fallbackError) : null;

  useUnsavedChangesGuard(dirty && !pending, copy.discardPrompt);

  // The editor opens on request: start in the text.
  useEffect(() => {
    textareaRef.current?.focus({ preventScroll: true });
  }, []);

  // Bring a new error into view and focus for keyboard and screen-reader users.
  useEffect(() => {
    if (formError) messageRef.current?.focus();
  }, [formError, state]);

  function cancel() {
    if (dirty) setConfirmDiscard(true);
    else onClose();
  }

  const hint = over
    ? t(copy.overLimit, { count: number(length - EPISODE_LIMITS.scriptTextMax) })
    : empty
      ? copy.empty
      : !dirty
        ? copy.noChanges
        : copy.unsaved;

  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={(event) => {
        if (saveDisabled) event.preventDefault();
      }}
      className="space-y-4"
      noValidate
      aria-busy={pending}
    >
      <input type="hidden" name="storyId" value={storyId} />
      <input type="hidden" name="episodeNumber" value={episodeNumber} />
      <input type="hidden" name="baseVersionId" value={base.versionId} />

      <div className="space-y-2">
        <Label htmlFor={`${id}-script`}>{copy.label}</Label>
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {copy.hint}
        </p>
        <Textarea
          ref={textareaRef}
          id={`${id}-script`}
          name="scriptText"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            // Cmd/Ctrl+S saves, like an editor.
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
              event.preventDefault();
              if (!saveDisabled) formRef.current?.requestSubmit();
            }
          }}
          readOnly={pending}
          spellCheck
          className="field-sizing-fixed h-[60svh] min-h-80 resize-y font-mono text-[0.8125rem] leading-relaxed whitespace-pre-wrap sm:text-sm"
          aria-invalid={over || scriptErrors?.length ? true : undefined}
          aria-describedby={[scriptErrors?.length ? `${id}-error` : null, `${id}-hint`, `${id}-count`]
            .filter(Boolean)
            .join(" ")}
        />
        <FieldError id={`${id}-error`} errors={scriptErrors} />
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs">
          <p id={`${id}-count`} className={cn("tabular-nums", over ? "font-medium text-destructive" : "text-muted-foreground")}>
            {t(copy.count, { count: number(length), max: number(EPISODE_LIMITS.scriptTextMax) })}
          </p>
          <p className={cn(over || empty ? "font-medium text-destructive" : "text-muted-foreground")}>{hint}</p>
        </div>
        {/* Announced only when the text crosses the limit, not on every keystroke. */}
        <p className="sr-only" aria-live="polite">
          {over ? copy.overLimitAnnouncement : ""}
        </p>
      </div>

      {formError ? (
        <div ref={messageRef} tabIndex={-1} className="rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        </div>
      ) : null}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" className="h-11 px-4 lg:h-8 lg:px-2.5" onClick={cancel} disabled={pending}>
          {copy.cancel}
        </Button>
        <Button
          type="submit"
          className="h-11 px-4 lg:h-8 lg:px-2.5"
          disabled={saveDisabled}
          aria-disabled={saveDisabled}
          aria-describedby={`${id}-count`}
        >
          {pending ? (
            <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : (
            <Save aria-hidden="true" />
          )}
          {pending ? copy.saving : copy.save}
        </Button>
      </div>
      <p className="sr-only" role="status">
        {pending ? copy.savingAnnouncement : ""}
      </p>

      <AlertDialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{copy.discard.title}</AlertDialogTitle>
            <AlertDialogDescription>{copy.discard.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="h-11 px-4 lg:h-8 lg:px-2.5">{copy.discard.keep}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" className="h-11 px-4 lg:h-8 lg:px-2.5" onClick={onClose}>
              {copy.discard.confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}

/**
 * Warns before unsaved changes are lost: leaving or reloading the page
 * (browser prompt) and following a link inside the app (confirmation,
 * `message` in the page's language).
 */
function useUnsavedChangesGuard(active: boolean, message: string) {
  useEffect(() => {
    if (!active) return;

    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    function onClick(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; // opens elsewhere
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if ((anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href, window.location.href);
      // Other sites unload the page (onBeforeUnload covers them); in-page anchors don't leave.
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      if (!window.confirm(message)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }

    window.addEventListener("beforeunload", onBeforeUnload);
    // Capture on window runs before the app's link handling.
    window.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("click", onClick, true);
    };
  }, [active, message]);
}
