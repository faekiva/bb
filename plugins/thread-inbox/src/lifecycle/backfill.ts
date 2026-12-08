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

    const queue = [...threads];
    const workers = Array.from(
      { length: Math.max(1, Math.min(concurrency, queue.length)) },
      async () => {
        for (let thread = queue.shift(); thread !== undefined; thread = queue.shift()) {
          try {
            const picker = await deps.pickers?.sync(thread.id);
            report.questions += picker?.created ?? 0;
            const reply = await deps.source.latestReply(thread.id);
            if (reply === null || reply.trim() === "") {
              report.skipped += 1;
              continue;
            }
            const outcome = await extractThreadItems(
              deps.extraction,
              { id: thread.id, projectId: thread.projectId, title: thread.title ?? null },
              reply,
            );
            if (!outcome.ran) {
              report.skipped += 1;
              continue;
            }
            report.extracted += 1;
            report.created += outcome.created;
            report.closed += outcome.closed;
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
  reply: string;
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
  unchanged: number;
  failed: number;
  readThreadIds: string[];
}

export type ExtractionCatchUp = () => Promise<CatchUpReport>;

export function extractionFingerprint(reply: string): string {
  const text = reply.trim();
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${String(text.length)}:${hash.toString(16)}`;
}

interface DueThread {
  thread: BackfillThread;
  reply: string;
  fingerprint: string;
}

export function createExtractionCatchUp(deps: CatchUpDeps): ExtractionCatchUp {
  const limit = deps.limit ?? DEFAULT_CATCH_UP_LIMIT;
  const concurrency = deps.concurrency ?? DEFAULT_CATCH_UP_CONCURRENCY;
  const now = deps.now ?? (() => new Date());

  return async () => {
    const report: CatchUpReport = {
      threads: 0,
      candidates: 0,
      attempted: 0,
      extracted: 0,
      created: 0,
      closed: 0,
      beyondLimit: 0,
      emptyReply: 0,
      unchanged: 0,
      failed: 0,
      readThreadIds: [],
    };
    const threads = await deps.source.listOpenThreads();
    report.threads = threads.length;
    const shelved = (await deps.shelved?.()) ?? new Set<string>();
    const alreadyRead = new Set(
      (await deps.store.listItems({ status: "all" })).map(
        (item) => item.threadId,
      ),
    );
    const attempts = await deps.attempts.read();

    const due: DueThread[] = [];
    for (const thread of threads) {
      if (shelved.has(thread.id) || alreadyRead.has(thread.id)) continue;
      let reply: string | null;
      try {
        reply = await deps.source.latestReply(thread.id);
      } catch (error: unknown) {
        report.failed += 1;
        deps.log.warn(
          `thread-inbox could not read ${thread.id}'s last reply to extract it: ${errorMessage(error)}`,
        );
        continue;
      }
      if (reply === null || reply.trim() === "") {
        report.emptyReply += 1;
        continue;
      }
      const fingerprint = extractionFingerprint(reply);
      const prior = attempts[thread.id];
      if (prior !== undefined && prior.reply === fingerprint) {
        report.unchanged += 1;
        continue;
      }
      due.push({ thread, reply, fingerprint });
    }

    report.candidates = due.length;
    due.sort((left, right) => {
      const leftAt = attempts[left.thread.id]?.at ?? "";
      const rightAt = attempts[right.thread.id]?.at ?? "";
      return leftAt.localeCompare(rightAt);
    });
    const chosen = due.slice(0, Math.max(0, limit));
    report.beyondLimit = due.length - chosen.length;

    const at = now().toISOString();
    const written: Record<string, ExtractionAttempt> = { ...attempts };
    const queue = [...chosen];
    const workers = Array.from(
      { length: Math.max(1, Math.min(concurrency, queue.length)) },
      async () => {
        for (
          let next = queue.shift();
          next !== undefined;
          next = queue.shift()
        ) {
          report.attempted += 1;
          const work = async () =>
            extractThreadItems(
              deps.extraction,
              {
                id: next.thread.id,
                projectId: next.thread.projectId,
                title: next.thread.title ?? null,
              },
              next.reply,
            );
          try {
            const outcome =
              deps.queue === undefined
                ? await work()
                : await deps.queue.run(next.thread.id, work);
            if (!outcome.ran) continue;
            written[next.thread.id] = { reply: next.fingerprint, at };
            report.extracted += 1;
            report.created += outcome.created;
            report.closed += outcome.closed;
            report.readThreadIds.push(next.thread.id);
          } catch (error: unknown) {
            report.failed += 1;
            deps.log.warn(
              `thread-inbox catch-up for ${next.thread.id} failed: ${errorMessage(error)}`,
            );
          }
        }
      },
    );
    await Promise.all(workers);

    if (report.extracted > 0) {
      await deps.attempts.write(written);
      deps.log.info?.(
        `thread-inbox catch-up read ${String(report.extracted)} of ${String(report.candidates)} unread threads: ${String(report.created)} items added, ${String(report.closed)} closed, ${String(report.beyondLimit)} left for the next run, ${String(report.failed)} failed`,
      );
    }
    return report;
  };
}
