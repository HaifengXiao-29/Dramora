/**
 * A recording stand-in for the Supabase client: every query builder call
 * (from → update → eq → in → select …) and rpc is recorded, and each awaited
 * query answers with the next queued result. For asserting exactly which
 * filters a repository puts on its writes (the guards), without a database.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/database";

export type RecordedCall = { method: string; args: unknown[] };
export type RecordedQuery = { table: string; calls: RecordedCall[] };
export type QueryResult = { data: unknown; error: unknown };

export class SupabaseRecorder {
  readonly queries: RecordedQuery[] = [];
  readonly rpcs: { name: string; args: Record<string, unknown> }[] = [];
  private results: QueryResult[] = [];

  /** The answer of the next awaited query or rpc (default: { data: null, error: null }). */
  respond(...results: QueryResult[]): this {
    this.results.push(...results);
    return this;
  }

  private take(): QueryResult {
    return this.results.shift() ?? { data: null, error: null };
  }

  /** The calls of the last query on `table`. */
  last(table: string): RecordedCall[] {
    const query = [...this.queries].reverse().find((entry) => entry.table === table);
    if (!query) throw new Error(`no query on ${table}`);
    return query.calls;
  }

  /** Whether the query has a call `method(...args)` (args compared as JSON). */
  static has(calls: RecordedCall[], method: string, ...args: unknown[]): boolean {
    return calls.some((call) => call.method === method && JSON.stringify(call.args) === JSON.stringify(args));
  }

  client(): SupabaseClient<Database> {
    const builder = (table: string) => {
      const calls: RecordedCall[] = [];
      this.queries.push({ table, calls });
      const proxy: object = new Proxy(
        {},
        {
          get: (_target, prop) => {
            if (prop === "then") {
              const result = this.take();
              return (resolve: (value: QueryResult) => unknown, reject: (reason: unknown) => unknown) =>
                Promise.resolve(result).then(resolve, reject);
            }
            return (...args: unknown[]) => {
              calls.push({ method: String(prop), args });
              return proxy;
            };
          },
        },
      );
      return proxy;
    };
    return {
      from: builder,
      rpc: (name: string, args: Record<string, unknown>) => {
        this.rpcs.push({ name, args });
        return Promise.resolve(this.take());
      },
    } as unknown as SupabaseClient<Database>;
  }
}
