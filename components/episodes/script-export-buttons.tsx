"use client";

import { Check, Copy, Download } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useAppI18n } from "@/lib/i18n/app-client";
import { cn } from "@/lib/utils";

const BUTTON_CLASS = "h-11 px-4 lg:h-8 lg:px-2.5";

/** Copies text to the clipboard, with a short "Copied" confirmation (`label` in the page's language). */
export function CopyTextButton({ text, label, className }: { text: string; label: string; className?: string }) {
  const copy = useAppI18n().m.episodes.copy;
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copyText() {
    try {
      // Needs a secure context; fails e.g. on a LAN dev URL or when permission is denied.
      await navigator.clipboard.writeText(text);
    } catch {
      toast.error(copy.failed);
      return;
    }
    setCopied(true);
    toast.success(copy.copied);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 2000);
  }

  return (
    <Button type="button" variant="outline" className={cn(BUTTON_CLASS, className)} onClick={copyText}>
      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      {copied ? copy.done : label}
    </Button>
  );
}

/** Saves text as a file (built in the browser — nothing is uploaded); `fileName` is data, `label` in the page's language. */
export function DownloadTextButton({
  text,
  fileName,
  mimeType,
  label,
  className,
}: {
  text: string;
  fileName: string;
  mimeType: "text/plain" | "application/json";
  label: string;
  className?: string;
}) {
  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: `${mimeType};charset=utf-8` }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.rel = "noopener";
    document.body.append(link);
    link.click();
    link.remove();
    // Give the browser a moment to start the download before releasing the file.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <Button type="button" variant="outline" className={cn(BUTTON_CLASS, className)} onClick={download}>
      <Download aria-hidden="true" />
      {label}
    </Button>
  );
}
