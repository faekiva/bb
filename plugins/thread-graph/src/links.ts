import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { handoffSource, type GraphLink } from "./graph.js";

export type ThreadEntry = Awaited<
  ReturnType<BbPluginApi["sdk"]["threads"]["list"]>
>[number];

type ListHistory = BbPluginApi["sdk"]["experimental_promptHistory"]["list"];
type HistoryEntry = Awaited<ReturnType<ListHistory>>["entries"][number];

const FULL_PAGE_LIMIT = "200";
const NEWER_PAGE_LIMIT = "100";

export function linksFromThread(
  thread: Pick<
    ThreadEntry,
    "id" | "parentThreadId" | "sourceThreadId" | "titleFallback"
  >,
): GraphLink[] {
  const links: GraphLink[] = [];
  const handoff = handoffSource(thread.titleFallback ?? "");
  if (handoff !== null) {
    links.push({ from: handoff, to: thread.id, kind: "handoff" });
  }
  if (thread.parentThreadId !== null) {
    links.push({ from: thread.parentThreadId, to: thread.id, kind: "child" });
  }
  if (thread.sourceThreadId !== null) {
    links.push({ from: thread.sourceThreadId, to: thread.id, kind: "fork" });
  }
  return links;
}

export function linksFromPrompt(
  entry: Pick<HistoryEntry, "threadId" | "input">,
): GraphLink[] {
  const links: GraphLink[] = [];
  for (const part of entry.input) {
    if (part.type !== "text") continue;
    const handoff = handoffSource(part.text);
    if (handoff !== null) {
      links.push({ from: handoff, to: entry.threadId, kind: "handoff" });
    }
    for (const { resource } of part.mentions) {
      if (resource.kind !== "thread") continue;
      links.push({
        from: resource.threadId,
        to: entry.threadId,
        kind: "mention",
      });
    }
  }
  return links;
}

export function createPromptLinks(list: ListHistory, signal: AbortSignal) {
  const links: GraphLink[] = [];
  const knownIds = new Set<string>();
  let olderCursor: string | null = null;
  let loaded = false;

  function commit(entries: readonly HistoryEntry[]) {
    for (const entry of entries) {
      if (knownIds.has(entry.id)) continue;
      knownIds.add(entry.id);
      links.push(...linksFromPrompt(entry));
    }
  }

  async function loadAll() {
    while (!loaded) {
      signal.throwIfAborted();
      const page = await list({
        limit: FULL_PAGE_LIMIT,
        ...(olderCursor === null ? {} : { cursor: olderCursor }),
        signal,
      });
      commit(page.entries);
      olderCursor = page.nextCursor;
      loaded = olderCursor === null;
    }
  }

  async function loadNewer() {
    const entries: HistoryEntry[] = [];
    let cursor: string | null = null;
    do {
      signal.throwIfAborted();
      const page: Awaited<ReturnType<ListHistory>> = await list({
        limit: NEWER_PAGE_LIMIT,
        ...(cursor === null ? {} : { cursor }),
        signal,
      });
      entries.push(...page.entries);
      cursor = page.entries.some((entry) => knownIds.has(entry.id))
        ? null
        : page.nextCursor;
    } while (cursor !== null);
    commit(entries);
  }

  return {
    async refresh(): Promise<readonly GraphLink[]> {
      if (loaded) await loadNewer();
      else await loadAll();
      return links;
    },
  };
}
