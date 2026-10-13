import { CircleAlert, Clapperboard, Coins } from "lucide-react";

import { CreditTopUpHint } from "@/components/credits/credit-top-up-hint";
import { GenerateEpisodeDialog } from "@/components/episodes/generate-episode-dialog";
import { episodeDialogCopy } from "@/components/episodes/labels";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { CreditTopUpPath } from "@/lib/billing/credit-path";
import { creditsLabel, EN_APP, type AppI18n } from "@/lib/i18n/app";
import { t } from "@/lib/i18n/format";
import { rich } from "@/lib/i18n/rich";

type EmptyScriptProps = {
  episodeNumber: number;
  /** Server-decided cost of writing the script (display only). */
  cost: number;
  /** Current balance, or null when it couldn't be read (the server still checks). */
  balance: number | null;
  /** How this user can get more credits (decided on the server). */
  creditPath: CreditTopUpPath;
  /** Why nothing can be written right now (no AI provider, not in the outline), or null. */
  blockedReason: string | null;
  /** The app's strings in the page's language (English by default). */
  i18n?: AppI18n;
};

/** No script yet: what the user gets, what it costs, and the (paid) step to write it. */
export function EmptyScript({ episodeNumber, cost, balance, creditPath, blockedReason, i18n = EN_APP }: EmptyScriptProps) {
  const insufficient = balance !== null && balance < cost;
  const copy = i18n.m.episodes.emptyScript;
  const costs = i18n.m.episodes.cost;

  return (
    <section aria-labelledby="episode-script-heading">
      <Card className="shadow-xs">
        <CardHeader>
          <div className="mb-2 flex size-10 items-center justify-center rounded-full bg-brand/10 text-brand dark:bg-brand/20">
            <Clapperboard className="size-5" aria-hidden="true" />
          </div>
          <CardTitle>
            <h2 id="episode-script-heading" className="text-lg font-semibold">
              {copy.heading}
            </h2>
          </CardTitle>
          <p className="text-sm text-muted-foreground">{t(copy.intro, { number: episodeNumber })}</p>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="rounded-lg border bg-muted/40 p-4 text-sm">
            <p className="font-medium">{copy.whatYouGet}</p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
              {Object.entries(i18n.m.episodes.includes.episode).map(([key, item]) => (
                <li key={key}>{item}</li>
              ))}
            </ul>
            <p className="mt-3 text-muted-foreground">{copy.afterwards}</p>
          </div>

          <div className="space-y-3">
            <GenerateEpisodeDialog
              operation="episode"
              cost={cost}
              {...episodeDialogCopy(episodeNumber, false, i18n)}
              disabledReason={blockedReason}
              triggerLabel={copy.trigger}
              variant="default"
              className="w-full sm:w-auto"
            />
            <p className="flex items-start gap-2 text-sm text-muted-foreground">
              <Coins className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>
                {rich(
                  costs.costs,
                  { amount: (text) => <span className="font-medium text-foreground">{text}</span> },
                  { amount: creditsLabel(cost, i18n) },
                )}
                {" · "}
                {balance === null
                  ? costs.balanceUnavailable
                  : rich(
                      costs.youHave,
                      {
                        amount: (text) => (
                          <span className={insufficient ? "font-medium text-destructive" : "font-medium text-foreground"}>
                            {text}
                          </span>
                        ),
                      },
                      { amount: creditsLabel(balance, i18n) },
                    )}
              </span>
            </p>
            {blockedReason ? (
              <p className="flex items-start gap-2 text-sm text-muted-foreground" role="note">
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>{blockedReason}</span>
              </p>
            ) : insufficient ? (
              <p className="flex items-start gap-2 text-sm text-muted-foreground" role="note">
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>{rich(copy.insufficient, { hint: () => <CreditTopUpHint path={creditPath} i18n={i18n} /> })}</span>
              </p>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </section>
  );
}
