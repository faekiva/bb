import { errorMessage } from "../errors.js";
import {
  type ExtractionDeps,
  extractThreadItems,
} from "../extraction/extract.js";
import type { PickerSync } from "../pending/sync.js";
import type { InboxStore } from "../store/types.js";
import type { VerificationLauncher } from "./idle.js";
import type { ThreadQueue } from "./queue.js";

const DEFAULT_CONCURRENCY = 4;
const DEFAULT_CATCH_UP_CONCURRENCY = 2;
const DEFAULT_CATCH_UP_LIMIT = 8;
const FAILURE_BACKOFF_BASE_MS = 15 * 60 * 1000;
const FAILURE_BACKOFF_MAX_MS = 4 * 60 * 60 * 1000;

export interface BackfillThread {
  id: string;
  projectId: string;
  title?: string | null;
}

export interface ThreadSource {
  listOpenThreads(): Promise<BackfillThread[]>;
  latestReply(threadId: string): Promise<string | null>;
}

export interface BackfillDeps {
  source: ThreadSource;
  extraction: ExtractionDeps;
  pickers?: PickerSync;
  queue?: ThreadQueue;
  log: { warn(message: string): void; info?(message: string): void };
  verification?: VerificationLauncher;
  concurrency?: number;
}

export interface BackfillReport {
  threads: number;
  extracted: number;
  created: number;
  closed: number;
  questions: number;
  skipped: number;
  failed: number;
}

export type Backfill = () => Promise<BackfillReport>;

export function createBackfill(deps: BackfillDeps): Backfill {
  const concurrency = deps.concurrency ?? DEFAULT_CONCURRENCY;

  return async () => {
    const report: BackfillReport = {
      threads: 0,
      extracted: 0,
      created: 0,
      closed: 0,
      questions: 0,
      skipped: 0,
      failed: 0,
    };

    const threads = await deps.source.listOpenThreads();
    report.threads = threads.length;

    const pending = [...threads];
    const workers = Array.from(
      { length: Math.max(1, Math.min(concurrency, pending.length)) },
      async () => {
        for (let thread = pending.shift(); thread !== undefined; thread = pending.shift()) {
          const work = async (): Promise<void> => {
            const picker = await deps.pickers?.sync(thread.id);
            report.questions += picker?.created ?? 0;
            const reply = await deps.source.latestReply(thread.id);
            if (reply === null || reply.trim() === "") {
              report.skipped += 1;
              return;
            }
            const outcome = await extractThreadItems(
              deps.extraction,
              { id: thread.id, projectId: thread.projectId, title: thread.title ?? null },
              reply,
            );
            if (!outcome.ran) {
              report.skipped += 1;
              return;
            }
            report.extracted += 1;
            report.created += outcome.created;
            report.closed += outcome.closed;
          };
          try {
            if (deps.queue === undefined) await work();
            else await deps.queue.run(thread.id, work);
          } catch (error: unknown) {
            report.failed += 1;
            deps.log.warn(
              `backfill for ${thread.id} failed: ${errorMessage(error)}`,
            );
          }
        }
      },
    );
    await Promise.all(workers);

    deps.log.info?.(
      `backfill extracted ${report.extracted} of ${report.threads} open threads: ${report.created} items added, ${report.closed} closed, ${report.questions} answer pickers recorded, ${report.skipped} skipped, ${report.failed} failed`,
    );
    deps.verification?.start();
    return report;
  };
}

export interface ExtractionAttempt {
  failures?: number;
  retryAt?: string;
  at: string;
}

export interface AttemptLog {
  read(): Promise<Readonly<Record<string, ExtractionAttempt>>>;
  write(next: Readonly<Record<string, ExtractionAttempt>>): Promise<void>;
}

export interface CatchUpDeps {
  source: ThreadSource;
  store: Pick<InboxStore, "listItems">;
  extraction: ExtractionDeps;
  attempts: AttemptLog;
  shelved?: () => Promise<ReadonlySet<string>>;
  queue?: ThreadQueue;
  log: { warn(message: string): void; info?(message: string): void };
  now?: () => Date;
  limit?: number;
  concurrency?: number;
}

export interface CatchUpReport {
  threads: number;
  candidates: number;
  attempted: number;
  extracted: number;
  created: number;
  closed: number;
  beyondLimit: number;
  emptyReply: number;
  noStatus: number;
  backingOff: number;
  failed: number;
  readThreadIds: string[];
}

export type ExtractionCatchUp = () => Promise<CatchUpReport>;

export function failureBackoffMs(failures: number): number {
  const step = Math.max(0, failures - 1);
  return Math.min(FAILURE_BACKOFF_BASE_MS * 2 ** step, FAILURE_BACKOFF_MAX_MS);
}

function failedAttempt(
  prior: ExtractionAttempt | undefined,
  at: Date,
): ExtractionAttempt {
  const failures = (prior?.failures ?? 0) + 1;
  return {
    at: at.toISOString(),
    failures,
    retryAt: new Date(at.getTime() + failureBackoffMs(failures)).toISOString(),
  };
}

function backingOff(
  attempt: ExtractionAttempt | undefined,
  now: Date,
): boolean {
  if (attempt?.retryAt === undefined) return false;
  const retryAt = Date.parse(attempt.retryAt);
  return !Number.isNaN(retryAt) && retryAt > now.getTime();
}

interface DueThread {
  thread: BackfillThread;
  reply: string;
}

export function createExtractionCatchUp(deps: CatchUpDeps): ExtractionCatchUp {
  const limit = deps.limit ?? DEFAULT_CATCH_UP_LIMIT;
  const concurrency = deps.concurrency ?? DEFAULT_CATCH_UP_CONCURRENCY;
  const now = deps.now ?? (() => new Date());

  return async () => {
    const at = now();
    const report: CatchUpReport = {
      threads: 0,
      candidates: 0,
      attempted: 0,
      extracted: 0,
      created: 0,
      closed: 0,
      beyondLimit: 0,
      emptyReply: 0,
      noStatus: 0,
      backingOff: 0,
      failed: 0,
      readThreadIds: [],
    };
    const threads = await deps.source.listOpenThreads();
    report.threads = threads.length;
    const shelved = (await deps.shelved?.()) ?? new Set<string>();
    const read = new Set(
      (
        await deps.store.listItems({ status: "all", kinds: ["status"] })
      ).map((item) => item.threadId),
    );
    const attempts = await deps.attempts.read();
    const written: Record<string, ExtractionAttempt> = { ...attempts };

    const due: DueThread[] = [];
    for (const thread of threads) {
      if (shelved.has(thread.id) || read.has(thread.id)) continue;
      const prior = attempts[thread.id];
      if (backingOff(prior, at)) {
        report.backingOff += 1;
        continue;
      }
      let reply: string | null;
      try {
        reply = await deps.source.latestReply(thread.id);
      } catch (error: unknown) {
        report.failed += 1;
        written[thread.id] = failedAttempt(prior, at);
        deps.log.warn(
          `thread-inbox could not read ${thread.id}'s last reply to extract it: ${errorMessage(error)}`,
        );
        continue;
      }
      if (reply === null || reply.trim() === "") {
        report.emptyReply += 1;
        continue;
      }
      due.push({ thread, reply });
    }

    report.candidates = due.length;
    due.sort((left, right) => {
      const leftAt = attempts[left.thread.id]?.at ?? "";
      const rightAt = attempts[right.thread.id]?.at ?? "";
      return leftAt.localeCompare(rightAt);
    });
    const chosen = due.slice(0, Math.max(0, limit));
    report.beyondLimit = due.length - chosen.length;

    const pending = [...chosen];
    const workers = Array.from(
      { length: Math.max(1, Math.min(concurrency, pending.length)) },
      async () => {
        for (
          let next = pending.shift();
          next !== undefined;
          next = pending.shift()
        ) {
          report.attempted += 1;
          const work = async () => {
            const outcome = await extractThreadItems(
              deps.extraction,
              {
                id: next.thread.id,
                projectId: next.thread.projectId,
                title: next.thread.title ?? null,
              },
              next.reply,
            );
            const statuses = outcome.ran
              ? await deps.store.listItems({
                  threadId: next.thread.id,
                  kinds: ["status"],
                  status: "all",
                })
              : [];
            return { outcome, statuses: statuses.length };
          };
          try {
            const { outcome, statuses } =
              deps.queue === undefined
                ? await work()
                : await deps.queue.run(next.thread.id, work);
            if (!outcome.ran) {
              report.failed += 1;
              written[next.thread.id] = failedAttempt(
                attempts[next.thread.id],
                at,
              );
              continue;
            }
            if (statuses === 0) {
              report.noStatus += 1;
              written[next.thread.id] = failedAttempt(
                attempts[next.thread.id],
                at,
              );
              continue;
            }
            delete written[next.thread.id];
            report.extracted += 1;
            report.created += outcome.created;
            report.closed += outcome.closed;
            report.readThreadIds.push(next.thread.id);
          } catch (error: unknown) {
            report.failed += 1;
            written[next.thread.id] = failedAttempt(attempts[next.thread.id], at);
            deps.log.warn(
              `thread-inbox catch-up for ${next.thread.id} failed: ${errorMessage(error)}`,
            );
          }
        }
      },
    );
    await Promise.all(workers);

    if (report.extracted + report.noStatus + report.failed > 0) {
      await deps.attempts.write(written);
    }
    if (report.attempted > 0 || report.emptyReply > 0 || report.backingOff > 0) {
      deps.log.info?.(
        `thread-inbox catch-up read ${String(report.extracted)} of ${String(report.candidates)} unread threads: ${String(report.created)} items added, ${String(report.closed)} closed, ${String(report.noStatus)} read without a status, ${String(report.emptyReply)} with no reply to read, ${String(report.backingOff)} backing off, ${String(report.beyondLimit)} left for the next run, ${String(report.failed)} failed`,
      );
    }
    return report;
  };
}
