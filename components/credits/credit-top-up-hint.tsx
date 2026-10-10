import Link from "next/link";

import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { PLAN_CREDIT_ALLOWANCES, formatCredits } from "@/lib/config/credits";
import { getPlan } from "@/lib/config/plans";
import { formatDate } from "@/lib/format";

const LINK =
  "rounded-sm font-medium text-foreground underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

/**
 * The follow-up to a "not enough credits" sentence: how this user can get
 * more credits right now (computed on the server, lib/billing/credit-path.ts).
 * Renders inline text only, so each call site keeps its own lead sentence.
 */
export function CreditTopUpHint({ path }: { path: CreditTopUpPath }) {
  switch (path.kind) {
    case "upgrade":
      return (
        <>
          Add credits with a plan to continue —{" "}
          <Link href="/dashboard/billing" className={LINK}>
            view plans
          </Link>
          .
        </>
      );
    case "manage":
      return (
        <>
          Your subscription needs attention before you can change plans —{" "}
          <Link href="/dashboard/billing" className={LINK}>
            open Billing
          </Link>
          .
        </>
      );
    case "renewal":
      return (
        <>
          You&apos;re on the largest plan ({getPlan(path.planId).name}); your next{" "}
          {formatCredits(PLAN_CREDIT_ALLOWANCES[path.planId].credits)} credits arrive{" "}
          {path.on ? `on ${formatDate(path.on)}` : "at your next renewal"}.
        </>
      );
    case "unavailable":
      return <>More credits can&apos;t be added right now; your saved work stays available.</>;
  }
}
