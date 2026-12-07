import { errorMessage } from "../errors.js";
import {
  type ExtractionDeps,
  extractThreadItems,
} from "../extraction/extract.js";
import type { VerificationLauncher } from "./idle.js";

const DEFAULT_CONCURRENCY = 4;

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
  log: { warn(message: string): void; info?(message: string): void };
  verification?: VerificationLauncher;
  concurrency?: number;
}

export interface BackfillReport {
  threads: number;
  extracted: number;
  created: number;
  closed: number;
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
      `backfill extracted ${report.extracted} of ${report.threads} open threads: ${report.created} items added, ${report.closed} closed, ${report.skipped} skipped, ${report.failed} failed`,
    );
    deps.verification?.start();
    return report;
  };
}
