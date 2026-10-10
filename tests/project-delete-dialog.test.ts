import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { deleteProjectDescription } from "@/components/projects/delete-copy";

/*
 * The delete dialog as it reads when opened. Radix only mounts the dialog's
 * content in a browser portal once it is open, so the primitives are replaced
 * by pass-through elements: the test then sees exactly what the dialog shows.
 */

type SlotProps = { children?: ReactNode; asChild?: boolean };

function slot(name: string, tag = "div") {
  return function Slot({ children, asChild }: SlotProps) {
    return createElement(asChild ? "span" : tag, { "data-slot": name }, children);
  };
}

vi.mock("@/components/ui/alert-dialog", () => ({
  AlertDialog: slot("alert-dialog"),
  AlertDialogTrigger: slot("alert-dialog-trigger"),
  AlertDialogContent: slot("alert-dialog-content"),
  AlertDialogHeader: slot("alert-dialog-header"),
  AlertDialogFooter: slot("alert-dialog-footer"),
  AlertDialogTitle: slot("alert-dialog-title", "h2"),
  AlertDialogDescription: slot("alert-dialog-description", "p"),
  AlertDialogCancel: slot("alert-dialog-cancel", "button"),
}));

const { DeleteProjectDialog } = await import("@/components/projects/delete-project-dialog");

function render(projectName: string): string {
  return renderToStaticMarkup(
    createElement(DeleteProjectDialog, { action: vi.fn(async () => ({ status: "idle" as const })), projectName }),
  );
}

describe("delete project dialog", () => {
  it("shows the accurate copy: the project goes, its analyses, stories and episode scripts stay", () => {
    const html = render("Rain project");
    expect(html).toContain(
      '<p data-slot="alert-dialog-description">“Rain project” will be deleted. Its analyses, stories and episode scripts are kept and stay in your account without a project. This cannot be undone.</p>',
    );
    expect(html).not.toContain("permanently");
    expect(html).toContain("Delete this project?");
    expect(html).toContain("Delete project");
  });

  it("renders the description from the shared copy helper, with the name escaped", () => {
    const name = "<b>Rain</b> & co";
    const html = render(name);
    const escaped = deleteProjectDescription(name).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    expect(html).toContain(`<p data-slot="alert-dialog-description">${escaped}</p>`);
    expect(html).not.toContain("<b>Rain</b>");
  });
});
