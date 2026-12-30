import { describe, expect, it, vi } from "vitest";
import { createSemanticSearch } from "./search.js";

const chunk = (file: string, similarity: number, text = "User: hi") => ({
  text,
  similarity,
  metadata: { session_file: `/home/kiva/.bb/sessions/${file}.jsonl` },
});

function searchWith(answer: () => Response | Promise<Response>) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => answer());
  const log = { warn: vi.fn() };
  const service = createSemanticSearch({
    baseUrl: () => "https://memory.test/",
    fetch,
    log,
    signal: new AbortController().signal,
  });
  return { fetch, log, service };
}

const threads = [
  { threadId: "thr_a", providerThreadIds: ["pi_1", "pi_2"] },
  { threadId: "thr_b", providerThreadIds: ["pi_3"] },
  { threadId: "thr_fork", providerThreadIds: ["pi_3"] },
  { threadId: "thr_c", providerThreadIds: ["pi_4"] },
];

describe("semantic search over the memory service", () => {
  it("asks the memory service to rerank and maps rerank scores to threads", async () => {
    const { fetch, service } = searchWith(() =>
      Response.json({
        reranked: true,
        rerank_model: "openrouter-systemone/typesafe/jev-1.14",
        results: [
          { ...chunk("pi_2", 0.75, "User: the closest"), rerank_score: 0.95 },
          { ...chunk("pi_1", 0.74, "User: same thread"), rerank_score: 0.8 },
          { ...chunk("pi_3", 0.7, "User: shared"), rerank_score: 0.8 },
          { ...chunk("pi_4", 0.64, "User: unrelated"), rerank_score: 0.1 },
        ],
      }),
    );

    const found = await service.search({
      query: "closest",
      limit: 10,
      threads,
    });

    expect(
      found.map(({ threadId, similarity }) => [threadId, similarity]),
    ).toEqual([
      ["thr_a", 0.95],
      ["thr_b", 0.8],
      ["thr_fork", 0.8],
      ["thr_c", 0.1],
    ]);
    expect(found[0]?.excerpt).toBe("the closest");
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("https://memory.test/search");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      query: "closest",
      mode: "semantic",
      limit: 100,
      rerank: { limit: 100, per_session: true },
      filters: {
        session_file_names: [
          "pi_1.jsonl",
          "pi_2.jsonl",
          "pi_3.jsonl",
          "pi_4.jsonl",
        ],
      },
    });
  });

  it("uses cosine similarity when the service did not rerank", async () => {
    const { service } = searchWith(() =>
      Response.json({
        reranked: false,
        results: [
          chunk("pi_2", 0.75, "User: the closest"),
          chunk("pi_3", 0.7, "User: shared"),
        ],
      }),
    );

    const found = await service.search({ query: "q", limit: 10, threads });

    expect(
      found.map(({ threadId, similarity }) => [threadId, similarity]),
    ).toEqual([
      ["thr_a", 0.75],
      ["thr_b", 0.7],
      ["thr_fork", 0.7],
    ]);
  });

  it("keeps the best-scoring session for a thread and honors the caller's limit", async () => {
    const { service } = searchWith(() =>
      Response.json({
        reranked: true,
        results: [
          { ...chunk("pi_1", 0.9, "User: first"), rerank_score: 0.4 },
          { ...chunk("pi_2", 0.8, "User: second"), rerank_score: 0.9 },
          { ...chunk("pi_3", 0.7, "User: third"), rerank_score: 0.7 },
        ],
      }),
    );

    const found = await service.search({ query: "q", limit: 2, threads });

    expect(
      found.map(({ threadId, similarity }) => [threadId, similarity]),
    ).toEqual([
      ["thr_a", 0.9],
      ["thr_b", 0.7],
    ]);
  });

  it("does not call the service when there is nothing to search", async () => {
    const { fetch, service } = searchWith(() => Response.json({ results: [] }));
    expect(await service.search({ query: "q", limit: 5, threads: [] })).toEqual(
      [],
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["an error status", () => new Response("embedder down", { status: 503 })],
    ["an answer it can't read", () => Response.json({ hits: [] })],
    ["no connection", () => Promise.reject(new TypeError("fetch failed"))],
  ])("reports %s as unavailable and logs why", async (_name, answer) => {
    const { log, service } = searchWith(answer);
    await expect(
      service.search({ query: "q", limit: 5, threads }),
    ).rejects.toMatchObject({
      status: 503,
      code: "semantic_search_unavailable",
    });
    expect(log.warn).toHaveBeenCalledOnce();
  });

  it("stops without a warning when the caller stops waiting", async () => {
    const { log, service } = searchWith(() =>
      Promise.reject(new DOMException("aborted", "AbortError")),
    );
    await expect(
      service.search(
        { query: "q", limit: 5, threads },
        { signal: AbortSignal.abort() },
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(log.warn).not.toHaveBeenCalled();
  });
});
