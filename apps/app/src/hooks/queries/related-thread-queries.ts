import { useQuery } from "@tanstack/react-query";
import type { ThreadSearchResponse } from "@bb/server-contract";
import { BbHttpError, sdk } from "@/lib/sdk";
import { useDebouncedValue } from "../useDebouncedValue";
import { threadSearchQueryKey } from "./query-keys";
import {
  hasThreadSearchableQuery,
  THREAD_SEARCH_LIMIT_PER_GROUP,
} from "./thread-search-queries";

const RELATED_THREADS_DEBOUNCE_MS = 1000;
const RELATED_THREADS_STALE_TIME_MS = 60_000;

export interface RelatedThreads {
  data: ThreadSearchResponse | undefined;
  status: "idle" | "waiting" | "loading" | "failed";
}

function isTurnedOff(error: unknown): boolean {
  return error instanceof BbHttpError && error.code === "not_configured";
}

export function useRelatedThreads(query: string): RelatedThreads {
  const trimmed = query.trim();
  const settled = useDebouncedValue(trimmed, RELATED_THREADS_DEBOUNCE_MS);
  const searchable = hasThreadSearchableQuery(trimmed);
  const waiting = searchable && settled !== trimmed;
  const related = useQuery<ThreadSearchResponse>({
    queryKey: threadSearchQueryKey({
      limitPerGroup: THREAD_SEARCH_LIMIT_PER_GROUP,
      mode: "semantic",
      query: settled,
    }),
    queryFn: ({ signal }) =>
      sdk.threads.search({
        limitPerGroup: String(THREAD_SEARCH_LIMIT_PER_GROUP),
        mode: "semantic",
        query: settled,
        signal,
      }),
    enabled: searchable && !waiting,
    retry: false,
    staleTime: RELATED_THREADS_STALE_TIME_MS,
  });
  if (!searchable) return { data: undefined, status: "idle" };
  if (waiting) return { data: undefined, status: "waiting" };
  if (related.isLoading) return { data: undefined, status: "loading" };
  return {
    data: related.data,
    status:
      related.isError &&
      related.data === undefined &&
      !isTurnedOff(related.error)
        ? "failed"
        : "idle",
  };
}
