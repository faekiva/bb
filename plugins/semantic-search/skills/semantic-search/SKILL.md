---
name: semantic-search
description: Find bb threads by meaning with embedding shortlist and Jev reranking. Use when configuring or troubleshooting semantic thread search, the Related group, or `bb thread search --semantic`.
---

# Semantic search

Semantic search finds threads by what they were about, not only by words in
their titles. It appears as the **Related** group in thread search and Thread
Graph, and through `bb thread search --semantic`.

## How it works

1. bb asks the memory service for the closest Pi session chunks with
   `rerank: { limit: 100, per_session: true }`.
2. The memory service keeps the best chunk per session, reranks up to 100
   sessions with Jev, and returns them ordered by `rerank_score`.
3. bb maps sessions back to threads, keeps the best-scoring session for each
   thread, and returns the closest ones.

The palette waits one second after typing before searching. Thread Graph waits
600 ms. If the reranker is unavailable, the memory service returns retrieval
order with `reranked: false`, and bb uses cosine similarity instead.

## Settings

- **Memory service URL** defaults to `https://memory.kiva.lgbt`.

There is no OpenRouter key in bb. The memory service owns the reranker
credential and reaches the model through agentgateway.

Only Pi sessions are indexed. Other agents' threads do not appear in Related
results. A thread's newest messages become searchable after its next Pi session
starts on that machine.
