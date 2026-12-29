import type { Client } from "@get-bb/plugin";
import type { SemanticThreadSearch } from "@get-bb/plugin/experimental";
import { HttpError } from "@get-bb/plugin/server";
import { z } from "zod";
import { excerptOf } from "./excerpt.js";

type Service = Client<typeof SemanticThreadSearch>;

const CHUNK_LIMIT = 100;
const LEAST_SIMILARITY = 0.6;
const LARGEST_GAP_TO_BEST = 0.1;
const TIMEOUT_MS = 30_000;

const answerSchema = z.object({
  results: z.array(
    z.object({
      text: z.string(),
      similarity: z.number(),
      metadata: z.object({ session_file: z.string() }),
    }),
  ),
});

function unavailable(message: string): HttpError {
  return new HttpError({
    status: 503,
    code: "semantic_search_unavailable",
    message,
    body: { code: "semantic_search_unavailable", message },
  });
}

export function createSemanticSearch({
  baseUrl,
  fetch,
  log,
  signal: stopped,
}: {
  baseUrl: () => string;
  fetch: typeof globalThis.fetch;
  log: { warn(message: string): void };
  signal: AbortSignal;
}): Service {
  async function nearest(
    query: string,
    fileNames: readonly string[],
    caller: AbortSignal | undefined,
  ) {
    const url = `${baseUrl().replace(/\/+$/, "")}/search`;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          query,
          source_kinds: ["pi_session"],
          mode: "semantic",
          limit: CHUNK_LIMIT,
          min_similarity: LEAST_SIMILARITY,
          filters: { session_file_names: fileNames },
        }),
        signal: AbortSignal.any([
          stopped,
          AbortSignal.timeout(TIMEOUT_MS),
          ...(caller === undefined ? [] : [caller]),
        ]),
      });
      if (!response.ok) {
        throw new Error(
          `HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`,
        );
      }
      return answerSchema.parse(await response.json()).results;
    } catch (error) {
      caller?.throwIfAborted();
      const reason = error instanceof Error ? error.message : String(error);
      log.warn(`The memory service at ${url} failed: ${reason}`);
      throw unavailable("The memory service didn't answer. Try again soon.");
    }
  }

  return {
    async search({ query, limit, threads }, options) {
      const threadIdsByFile = new Map<string, string[]>();
      for (const { threadId, providerThreadIds } of threads) {
        for (const id of providerThreadIds) {
          const file = `${id}.jsonl`;
          threadIdsByFile.set(file, [
            ...(threadIdsByFile.get(file) ?? []),
            threadId,
          ]);
        }
      }
      if (threadIdsByFile.size === 0) return [];
      const chunks = await nearest(
        query,
        [...threadIdsByFile.keys()],
        options?.signal,
      );
      const best = chunks[0]?.similarity ?? 0;
      const found = new Map<
        string,
        { threadId: string; similarity: number; excerpt: string }
      >();
      for (const { text, similarity, metadata } of chunks) {
        if (found.size >= limit) break;
        if (similarity < best - LARGEST_GAP_TO_BEST) break;
        const file = metadata.session_file.split("/").at(-1) ?? "";
        for (const threadId of threadIdsByFile.get(file) ?? []) {
          if (found.has(threadId) || found.size >= limit) continue;
          found.set(threadId, {
            threadId,
            similarity,
            excerpt: excerptOf(text, query),
          });
        }
      }
      return [...found.values()];
    },
  };
}
