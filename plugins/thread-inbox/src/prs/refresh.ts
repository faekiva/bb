import { errorMessage } from "../errors.js";
import type { InboxThread } from "../read/inbox-threads.js";
import type { FoundPullRequest, PrScan } from "./discover.js";
import type { PrReconcileOutcome } from "./reconcile.js";
import type { PrEntry, PrProblem } from "./types.js";

export const PR_REFRESH_TTL_MS = 30_000;

export interface PrRefreshDeps {
  threads: () => Promise<readonly InboxThread[]>;
  discover: (threads: readonly InboxThread[]) => Promise<PrScan>;
  reconcile: (found: readonly FoundPullRequest[]) => Promise<PrReconcileOutcome>;
  now?: () => number;
  ttlMs?: number;
  log?: { warn(message: string): void };
  changed?: () => void;
}

export interface PrRefreshResult {
  readonly pullRequests: PrEntry[];
  readonly problems: PrProblem[];
  readonly checkedAt: string;
}

export interface PrRefresher {
  list(query?: { refresh?: boolean }): Promise<PrRefreshResult>;
}

interface Cached extends PrRefreshResult {
  readonly at: number;
}

export function createPrRefresher(deps: PrRefreshDeps): PrRefresher {
  const now = deps.now ?? Date.now;
  const ttlMs = deps.ttlMs ?? PR_REFRESH_TTL_MS;
  let cached: Cached | null = null;
  let inFlight: Promise<PrRefreshResult> | null = null;

  const run = async (): Promise<PrRefreshResult> => {
    const threads = await deps.threads();
    const scan = await deps.discover(threads);
    const outcome = await deps.reconcile(scan.found);
    const result: PrRefreshResult = {
      pullRequests: outcome.entries,
      problems: scan.problems,
      checkedAt: new Date(now()).toISOString(),
    };
    cached = { ...result, at: now() };
    if (outcome.created + outcome.updated + outcome.closed > 0) {
      deps.changed?.();
    }
    return result;
  };

  return {
    async list(query = {}) {
      if (query.refresh !== true && cached !== null && now() - cached.at < ttlMs) {
        return cached;
      }
      if (inFlight !== null) return inFlight;
      const pending = run()
        .catch((error: unknown) => {
          const reason = errorMessage(error);
          deps.log?.warn(`thread-inbox could not read pull requests: ${reason}`);
          throw error;
        })
        .finally(() => {
          inFlight = null;
        });
      inFlight = pending;
      return pending;
    },
  };
}
