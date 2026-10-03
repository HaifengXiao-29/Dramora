import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  HideGuideButton,
  OnboardingVisibility,
  ShowGuideButton,
  UNDO_TOAST_DURATION_MS,
} from "@/components/dashboard/onboarding-visibility";

const toast = vi.hoisted(() => ({ success: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

/**
 * renderToStaticMarkup always uses the server snapshot. With `browser.active`
 * the hook reads this browser's snapshot instead, i.e. what the client renders
 * right after hydration.
 */
const browser = vi.hoisted(() => ({ active: false }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useSyncExternalStore: <T>(subscribe: (cb: () => void) => () => void, getSnapshot: () => T, getServerSnapshot?: () => T) =>
      browser.active ? getSnapshot() : actual.useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot),
  };
});

const KEY = "dashboard.getting-started.hidden";

class FakeStorage {
  private values = new Map<string, string>();
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.values.set(key, String(value));
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
}

let storage: FakeStorage;
const focused: string[] = [];
const fakeElement = (id: string) => ({ focus: () => focused.push(id) });
let present: Set<string>;

beforeEach(() => {
  storage = new FakeStorage();
  focused.length = 0;
  present = new Set(["main", "getting-started-heading", "show-getting-started"]);
  toast.success.mockClear();
  toast.dismiss.mockClear();
  browser.active = false;
  vi.stubGlobal("window", { localStorage: storage, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal("document", { getElementById: (id: string) => (present.has(id) ? fakeElement(id) : null) });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

type Clickable = ReactElement<{ onClick?: () => void; children?: ReactNode }>;

/** The first onClick in an (unrendered) element tree. */
function findOnClick(node: ReactNode): (() => void) | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findOnClick(child);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== "object" || !("props" in node)) return null;
  const { props } = node as Clickable;
  return props.onClick ?? findOnClick(props.children);
}

const visibility = () => renderToStaticMarkup(createElement(OnboardingVisibility, null, "GUIDE"));

function hide() {
  const onClick = findOnClick(HideGuideButton());
  if (!onClick) throw new Error("Hide has no click handler");
  onClick();
}

function restore() {
  const onClick = findOnClick(ShowGuideButton());
  if (!onClick) throw new Error("Show has no click handler");
  onClick();
}

describe("OnboardingVisibility", () => {
  it("renders the guide in the server HTML even when this browser hid it", () => {
    storage.setItem(KEY, "1");
    expect(visibility()).toBe("GUIDE");
  });

  it("after hydration, shows the guide unless this browser hid it", () => {
    browser.active = true;
    expect(visibility()).toBe("GUIDE");
  });

  it("replaces a hidden guide with a button that brings it back", () => {
    storage.setItem(KEY, "1");
    browser.active = true;
    const html = visibility();
    expect(html).not.toContain("GUIDE");
    expect(html).toMatch(/<button[^>]*id="show-getting-started"[^>]*>.*Show getting started guide<\/button>/);
  });
});

describe("hiding the guide", () => {
  it("hides it, moves focus to the restore button and offers an Undo toast (the Show button stays after it closes)", () => {
    hide();
    expect(storage.getItem(KEY)).toBe("1");
    expect(focused).toEqual(["show-getting-started"]);
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith(
      "Getting started guide hidden.",
      expect.objectContaining({
        id: "getting-started-hidden",
        duration: UNDO_TOAST_DURATION_MS,
        closeButton: true,
        action: expect.objectContaining({ label: "Undo" }),
      }),
    );
  });

  it("falls back to the main region when the restore button isn't there", () => {
    present.delete("show-getting-started");
    hide();
    expect(focused).toEqual(["main"]);
  });

  it("Undo brings the guide back and moves focus to its heading", () => {
    hide();
    focused.length = 0;
    const [, options] = toast.success.mock.calls[0] as [string, { action: { onClick: () => void } }];
    options.action.onClick();
    expect(storage.getItem(KEY)).toBeNull();
    expect(focused).toEqual(["getting-started-heading"]);
    browser.active = true;
    expect(visibility()).toBe("GUIDE");
  });

  it("Undo on another page (the toast outlives navigation) still restores it and keeps focus in the page", () => {
    hide();
    focused.length = 0;
    present = new Set(["main"]);
    const [, options] = toast.success.mock.calls[0] as [string, { action: { onClick: () => void } }];
    options.action.onClick();
    expect(storage.getItem(KEY)).toBeNull();
    expect(focused).toEqual(["main"]);
  });
});

describe("restoring the guide", () => {
  it("shows it again, moves focus to its heading and clears a pending Undo toast", () => {
    storage.setItem(KEY, "1");
    browser.active = true;
    expect(visibility()).toContain("Show getting started guide");

    restore();
    expect(storage.getItem(KEY)).toBeNull();
    expect(focused).toEqual(["getting-started-heading"]);
    expect(toast.dismiss).toHaveBeenCalledWith("getting-started-hidden");
    expect(visibility()).toBe("GUIDE");
  });

  // Keep last: once storage fails, the module keeps an in-memory value for the rest of the "visit".
  it("works for the visit when storage is unavailable", () => {
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new Error("SecurityError");
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    browser.active = true;

    hide();
    expect(visibility()).toContain("Show getting started guide");
    restore();
    expect(visibility()).toBe("GUIDE");
  });
});
