"use client";

import { Menu, X } from "lucide-react";

import { useEffect, useRef, useState } from "react";

import { NavLink } from "@/components/marketing/kit/nav-link";

import { MARKETING_AUTH, type MarketingLink } from "@/lib/config/navigation";

const ROW =
  "flex h-12 items-center rounded-sm px-2 text-base font-medium text-muted-foreground transition-colors duration-150 ease-out hover:text-foreground motion-reduce:transition-none";

/**
 * Marketing menu below `md`: a WAI-ARIA disclosure (no portal, no popover).
 * Closes on link click, on Escape (focus returns to the trigger), on an
 * outside pointerdown and when focus leaves the menu.
 */
export function MobileNav({ items }: { items: MarketingLink[] }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;

    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    }
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) return;
      setOpen(false);
    }

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  const close = () => setOpen(false);

  return (
    <div
      ref={rootRef}
      className="-mr-3 flex md:hidden"
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && !event.currentTarget.contains(next)) setOpen(false);
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls="mobile-menu"
        aria-label="Menu"
        onClick={() => setOpen((value) => !value)}
        className="inline-flex size-11 items-center justify-center rounded-sm text-foreground transition-colors duration-150 ease-out hover:bg-secondary motion-reduce:transition-none"
      >
        {open ? (
          <X aria-hidden="true" className="size-5" />
        ) : (
          <Menu aria-hidden="true" className="size-5" />
        )}
      </button>

      {/* Positioned against the sticky header; border-t redraws the header hairline it covers. */}
      <div
        id="mobile-menu"
        hidden={!open}
        className="absolute inset-x-0 top-full max-h-[calc(100dvh-3.5rem)] overflow-y-auto border-y bg-card py-2"
      >
        <ul className="px-2 sm:px-4">
          {items.map((item) => (
            <li key={item.href}>
              <NavLink href={item.href} onClick={close} className={ROW}>
                {item.label}
              </NavLink>
            </li>
          ))}
          <li className="mt-2 border-t pt-2">
            <NavLink href={MARKETING_AUTH.login.href} onClick={close} className={ROW}>
              {MARKETING_AUTH.login.label}
            </NavLink>
          </li>
        </ul>
      </div>
    </div>
  );
}
