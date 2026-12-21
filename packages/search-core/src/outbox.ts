import { bigserial, integer, text, timestamp, varchar } from 'drizzle-orm/pg-core';

export const searchOutboxColumns = {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  entityType: varchar('entity_type', { length: 32 }).notNull(),
  entityId: varchar('entity_id', { length: 36 }).notNull(),
  op: varchar('op', { length: 10 }).notNull(),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
};

export type SearchOutboxRow = {
  id: number;
  entityType: string;
  entityId: string;
  op: string;
  attempts: number;
};

export type OutboxFlusherOptions = {
  domain: string;
  claimBatch: (limit: number) => Promise<SearchOutboxRow[]>;
  processBatch: (rows: SearchOutboxRow[]) => Promise<void>;
  deleteProcessed: (ids: number[]) => Promise<void>;
  markFailed: (ids: number[], backoffSeconds: number, errorMessage: string) => Promise<void>;
  debounceMs?: number;
  intervalMs?: number;
  batchSize?: number;
};

export type OutboxFlusher = {
  scheduleFlush(): void;
  flushNow(): Promise<number>;
  stop(): void;
};

function backoffForAttempt(attempt: number): number {
  const table = [5, 15, 45, 120, 300];
  return table[Math.min(Math.max(attempt - 1, 0), table.length - 1)] ?? 300;
}

export function createOutboxFlusher(options: OutboxFlusherOptions): OutboxFlusher {
  const debounceMs = options.debounceMs ?? 150;
  const intervalMs = options.intervalMs ?? 30_000;
  const batchSize = options.batchSize ?? 100;

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let sweepTimer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<number> | null = null;
  let stopped = false;

  const ensureSweeper = () => {
    if (stopped || sweepTimer || intervalMs <= 0) return;
    sweepTimer = setInterval(flushInBackground, intervalMs);
    sweepTimer.unref();
  };

  const drainOnce = async (): Promise<number> => {
    let total = 0;
    while (!stopped) {
      const batch = await options.claimBatch(batchSize);
      if (!batch.length) break;
      try {
        await options.processBatch(batch);
        await options.deleteProcessed(batch.map((b) => b.id));
        total += batch.length;
      } catch (error) {
        const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
        const maxAttempts = Math.max(...batch.map((b) => b.attempts + 1));
        await options.markFailed(
          batch.map((b) => b.id),
          backoffForAttempt(maxAttempts),
          message,
        );
        console.error(
          JSON.stringify({
            event: 'search.outbox.flush_failed',
            domain: options.domain,
            count: batch.length,
            attempts: maxAttempts,
            message,
          }),
        );
        break;
      }
    }
    return total;
  };

  const flushNow = async (): Promise<number> => {
    if (stopped) return 0;
    if (inFlight) return inFlight;
    inFlight = drainOnce().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  const flushInBackground = () => {
    void flushNow().catch((error) => {
      console.error(
        JSON.stringify({
          event: 'search.outbox.flush_failed',
          domain: options.domain,
          message: (error instanceof Error ? error.message : String(error)).slice(0, 500),
        }),
      );
    });
  };

  const scheduleFlush = () => {
    if (stopped) return;
    ensureSweeper();
    if (debounceTimer) return;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      flushInBackground();
    }, debounceMs);
    debounceTimer.unref();
  };

  const stop = () => {
    stopped = true;
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
  };

  return { scheduleFlush, flushNow, stop };
}
