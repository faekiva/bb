import {
  listThreadProviderSessions,
  listThreadsWithPendingInteractionState,
  listVisibleThreadIds,
  type DbConnection,
  type ThreadProviderSessions,
} from "@bb/db";
import type { ThreadListEntry } from "@bb/domain";
import type { Client } from "@get-bb/plugin";
import type { SemanticThreadSearch as Contract } from "@get-bb/plugin/experimental";
import type { ThreadSearchResponse } from "@bb/server-contract";
import {
  createServiceLink,
  type ServiceLink,
} from "../plugins/service-link.js";

const SESSION_BATCH_SIZE = 25;

export type SemanticThreadSearch = ServiceLink<Client<typeof Contract>>;

export const createSemanticThreadSearch = (): SemanticThreadSearch =>
  createServiceLink(
    "Semantic search is off. Turn on the Semantic search plugin to search threads by meaning.",
  );

async function readSearchableThreads(
  db: DbConnection,
  signal: AbortSignal,
): Promise<ThreadProviderSessions[]> {
  const threadIds = listVisibleThreadIds(db);
  const threads: ThreadProviderSessions[] = [];
  for (let from = 0; from < threadIds.length; from += SESSION_BATCH_SIZE) {
    signal.throwIfAborted();
    threads.push(
      ...listThreadProviderSessions(
        db,
        threadIds.slice(from, from + SESSION_BATCH_SIZE),
      ),
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return threads;
}

export async function searchThreadsByMeaning(
  deps: { db: DbConnection; semanticThreadSearch: SemanticThreadSearch },
  args: {
    query: string;
    limitPerGroup: number;
    signal: AbortSignal;
    toEntries: (
      threads: ReturnType<typeof listThreadsWithPendingInteractionState>,
    ) => ThreadListEntry[];
  },
): Promise<ThreadSearchResponse> {
  const found = await deps.semanticThreadSearch.use(async (service) => {
    const threads = await readSearchableThreads(deps.db, args.signal);
    const searchable = new Set(threads.map(({ threadId }) => threadId));
    const answer = await service.search(
      { query: args.query, limit: args.limitPerGroup * 2, threads },
      { signal: args.signal },
    );
    return new Map(
      answer
        .filter(({ threadId }) => searchable.has(threadId))
        .map((hit) => [hit.threadId, hit]),
    );
  });
  const entries = new Map(
    found.size === 0
      ? []
      : args
          .toEntries(
            listThreadsWithPendingInteractionState(deps.db, {
              threadIds: [...found.keys()],
            }),
          )
          .map((thread) => [thread.id, thread]),
  );
  const group = (archived: boolean) => {
    const results = [...found.values()].flatMap((hit) => {
      const thread = entries.get(hit.threadId);
      return thread === undefined || (thread.archivedAt !== null) !== archived
        ? []
        : [
            {
              thread,
              matches: [],
              similarity: hit.similarity,
              excerpt: hit.excerpt,
            },
          ];
    });
    return {
      total: results.length,
      totalCapped: false,
      results: results.slice(0, args.limitPerGroup),
    };
  };
  return { active: group(false), archived: group(true) };
}
