import { MODEL_PRICES } from "@/benchmarks/config";
import type { SupportedModel } from "@/lib/ai/config";

/**
 * Spending control. Every request reserves its worst case before it is sent
 * — input tokens (estimated) plus every attempt's full output cap — against
 * both this run's budget and what the hard cap leaves after earlier runs; the
 * reservation is settled with the actual usage when the answer (or a billed
 * failure) comes back. When the next worst case doesn't fit, the run stops
 * scheduling: requests already sent finish, nothing new starts.
 */

const CJK = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/g;

/** Tokens a text is likely to take, rounded up on purpose (CJK ~1.3 a character, other text ~1 per 3.5 characters). */
export function estimateTokens(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0;
  return Math.ceil(cjk * 1.3 + (text.length - cjk) / 3.5) + 16;
}

export function costUsd(model: SupportedModel, usage: { inputTokens: number; outputTokens: number }): number {
  const price = MODEL_PRICES[model];
  return (usage.inputTokens * price.inputPerMillion + usage.outputTokens * price.outputPerMillion) / 1_000_000;
}

/** The most one operation can cost: every attempt sends the whole prompt and may write its full output cap. */
export function worstCaseUsd(model: SupportedModel, inputTokens: number, maxOutputTokens: number, attempts: number): number {
  return costUsd(model, { inputTokens: inputTokens * attempts, outputTokens: maxOutputTokens * attempts });
}

export type Reservation = { id: number; usd: number };

export class BudgetExhaustedError extends Error {
  constructor(readonly neededUsd: number, readonly availableUsd: number) {
    super(`Budget exhausted: the next request may cost $${neededUsd.toFixed(4)}, $${availableUsd.toFixed(4)} is left.`);
  }
}

export class BudgetGuard {
  private reserved = new Map<number, number>();
  private nextId = 1;
  private spent = 0;
  private stopped = false;

  /** `runBudgetUsd` for this run; `hardCapUsd` less `spentBeforeUsd` (earlier runs) caps it further. */
  constructor(
    private readonly runBudgetUsd: number,
    private readonly hardCapUsd: number,
    private readonly spentBeforeUsd: number,
  ) {}

  /** What this run may still commit, reservations included. */
  available(): number {
    const pending = [...this.reserved.values()].reduce((sum, usd) => sum + usd, 0);
    const byRun = this.runBudgetUsd - this.spent - pending;
    const byCap = this.hardCapUsd - this.spentBeforeUsd - this.spent - pending;
    return Math.max(0, Math.min(byRun, byCap));
  }

  /** Reserves `usd`, or stops the run (for good) and throws when it doesn't fit. */
  reserve(usd: number): Reservation {
    if (this.stopped || usd > this.available()) {
      this.stopped = true;
      throw new BudgetExhaustedError(usd, this.available());
    }
    const id = this.nextId++;
    this.reserved.set(id, usd);
    return { id, usd };
  }

  /** Replaces a reservation with what was actually spent (0 when nothing was billed). */
  settle(reservation: Reservation, actualUsd: number): void {
    if (!this.reserved.delete(reservation.id)) return;
    this.spent += Math.max(0, actualUsd);
  }

  get spentUsd(): number {
    return this.spent;
  }

  get isStopped(): boolean {
    return this.stopped;
  }
}

/** A global concurrency limit: at most `limit` tasks run at once, the rest wait in order. */
export class ConcurrencyLimiter {
  private running = 0;
  private waiting: (() => void)[] = [];

  constructor(private readonly limit: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.running >= this.limit) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.running += 1;
    try {
      return await task();
    } finally {
      this.running -= 1;
      this.waiting.shift()?.();
    }
  }

  get active(): number {
    return this.running;
  }
}
