import Link from "next/link";

import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { planName } from "@/lib/billing/display";
import { PLAN_CREDIT_ALLOWANCES } from "@/lib/config/credits";
import { formatDate } from "@/lib/format";
import { EN_APP, type AppI18n } from "@/lib/i18n/app";
import { formatNumber, t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";

const LINK =
  "rounded-sm font-medium text-foreground underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

const billingLink = (text: string) => (
  <Link href="/dashboard/billing" className={LINK}>
    {text}
  </Link>
);

/**
 * The follow-up to a "not enough credits" sentence: how this user can get
 * more credits right now (computed on the server, lib/billing/credit-path.ts).
 * Renders inline text only, so each call site keeps its own lead sentence.
 * Rendered in server and client trees alike, so it takes the strings as a
 * prop (`i18n`; client callers pass useAppI18n()) — English by default.
 */
export function CreditTopUpHint({ path, i18n = EN_APP }: { path: CreditTopUpPath; i18n?: AppI18n }) {
  const m = i18n.m.credits.topUp;
  switch (path.kind) {
    case "upgrade":
      return <>{rich(m.upgrade, { link: billingLink })}</>;
    case "manage":
      return <>{rich(m.manage, { link: billingLink })}</>;
    case "renewal": {
      const params = {
        plan: planName(path.planId, i18n),
        count: formatNumber(PLAN_CREDIT_ALLOWANCES[path.planId].credits, i18n.locale),
      };
      return <>{path.on ? t(m.renewalOn, { ...params, date: formatDate(path.on, i18n.locale) }) : t(m.renewalNext, params)}</>;
    }
    case "unavailable":
      return <>{m.unavailable}</>;
  }
}
