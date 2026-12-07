import { errorMessage } from "../errors.js";
import type { InboxThread } from "../read/inbox-threads.js";
import type {
  FoundPullRequest,
  LinkedPullRequest,
  PrScan,
} from "./discover.js";
import type { PrReconcileOutcome } from "./reconcile.js";
import type { PrEntry, PrProblem } from "./types.js";

export const PR_REFRESH_TTL_MS = 30_000;

export interface PrRefreshDeps {
  threads: () => Promise<readonly InboxThread[]>;
  linked: () => Promise<readonly LinkedPullRequest[]>;
  discover: (threads: readonly InboxThread[]) => Promise<PrScan>;
  discoverLinked: (linked: readonly LinkedPullRequest[]) => Promise<PrScan>;
  reconcile: (
    found: readonly FoundPullRequest[],
  ) => Promise<PrReconcileOutcome>;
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

function identityKey(
  forge: string,
  host: string,
  repo: string,
  number: number,
): string {
  return `${forge}\u0000${host.toLowerCase()}\u0000${repo.toLowerCase()}\u0000${String(number)}`;
}

function foundKey(entry: FoundPullRequest): string {
  const pr = entry.pr;
  return `${entry.threadId}\u0000${pr.forge}\u0000${pr.host}\u0000${pr.repo}\u0000${String(pr.number)}\u0000${pr.branch}`;
}

function mergeFound(
  first: readonly FoundPullRequest[],
  second: readonly FoundPullRequest[],
): FoundPullRequest[] {
  const seen = new Set(first.map(foundKey));
  const merged = [...first];
  for (const entry of second) {
    const key = foundKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(entry);
  }
  return merged;
}

export function createPrRefresher(deps: PrRefreshDeps): PrRefresher {
  const now = deps.now ?? Date.now;
  const ttlMs = deps.ttlMs ?? PR_REFRESH_TTL_MS;
  let cached: Cached | null = null;
  let inFlight: Promise<PrRefreshResult> | null = null;

  const run = async (): Promise<PrRefreshResult> => {
    const threads = await deps.threads();
    const unshelved = new Set(
      threads.filter((thread) => !thread.shelved).map((thread) => thread.id),
    );
    const scan = await deps.discover(threads);
    const linked = (await deps.linked()).filter((entry) =>
      unshelved.has(entry.threadId),
    );
    const observed = new Set(
      scan.found.map((entry) =>
        identityKey(
          entry.pr.forge,
          entry.pr.host,
          entry.pr.repo,
          entry.pr.number,
        ),
      ),
    );
    const problemThreads = new Set(
      scan.problems.map((problem) => problem.threadId),
    );
    const outstanding = linked.filter(
      (entry) =>
        !observed.has(
          identityKey(
            entry.ref.forge,
            entry.ref.host,
            entry.ref.repo,
            entry.ref.number,
          ),
        ) && !problemThreads.has(entry.threadId),
    );
    const stored =
      outstanding.length === 0 ? null : await deps.discoverLinked(outstanding);
    const found = mergeFound(scan.found, stored?.found ?? []);
    const outcome = await deps.reconcile(found);
    const result: PrRefreshResult = {
      pullRequests: outcome.entries,
      problems: [...scan.problems, ...(stored?.problems ?? [])],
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
      if (
        query.refresh !== true &&
        cached !== null &&
        now() - cached.at < ttlMs
      ) {
        return cached;
      }
      if (inFlight !== null) return inFlight;
      const pending = run()
        .catch((error: unknown) => {
          const reason = errorMessage(error);
          deps.log?.warn(
            `thread-inbox could not read pull requests: ${reason}`,
          );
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
