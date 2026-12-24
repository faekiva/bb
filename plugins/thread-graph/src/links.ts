import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { handoffSource, type GraphLink } from "./graph.js";
import type { LinkStore } from "./link-store.js";

export type ThreadEntry = Awaited<
  ReturnType<BbPluginApi["sdk"]["threads"]["list"]>
>[number];

type ListHistory = BbPluginApi["sdk"]["experimental_promptHistory"]["list"];
type HistoryEntry = Awaited<ReturnType<ListHistory>>["entries"][number];

const OLDER_PAGE_LIMIT = "20";
const FIRST_NEWER_PAGE_LIMIT = "20";
const NEXT_NEWER_PAGE_LIMIT = "100";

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

export interface PromptLinksOptions {
  list: ListHistory;
  store: LinkStore;
  signal: AbortSignal;
  pause: () => Promise<void>;
  onHistoryRead: () => void;
  onHistoryFailed: (error: unknown) => void;
}

export function createPromptLinks({
  list,
  store,
  signal,
  pause,
  onHistoryRead,
  onHistoryFailed,
}: PromptLinksOptions) {
  let olderCursor: string | null = null;
  let historyRead: Promise<void> | null = null;

  async function readPage(limit: string, cursor: string | null) {
    signal.throwIfAborted();
    const page = await list({
      limit,
      ...(cursor === null ? {} : { cursor }),
      signal,
    });
    signal.throwIfAborted();
    return page;
  }

  function save(entries: readonly HistoryEntry[]) {
    store.save(
      entries.map((entry) => ({ id: entry.id, links: linksFromPrompt(entry) })),
    );
  }

  async function readHistory() {
    for (;;) {
      const page = await readPage(OLDER_PAGE_LIMIT, olderCursor);
      save(page.entries);
      olderCursor = page.nextCursor;
      if (olderCursor === null) break;
      await pause();
    }
    store.markComplete();
  }

  function ensureHistoryRead(): Promise<void> {
    if (historyRead === null) {
      historyRead = readHistory().finally(() => {
        historyRead = null;
      });
      historyRead.then(onHistoryRead, (error: unknown) => {
        if (!signal.aborted) onHistoryFailed(error);
      });
    }
    return historyRead;
  }

  async function readNewer() {
    const entries: HistoryEntry[] = [];
    let limit = FIRST_NEWER_PAGE_LIMIT;
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<ListHistory>> = await readPage(
        limit,
        cursor,
      );
      entries.push(...page.entries);
      cursor = page.entries.some((entry) => store.hasRead(entry.id))
        ? null
        : page.nextCursor;
      limit = NEXT_NEWER_PAGE_LIMIT;
    } while (cursor !== null);
    save(entries);
  }

  return {
    async refresh(): Promise<{ links: GraphLink[]; pending: boolean }> {
      if (store.isComplete()) await readNewer();
      else void ensureHistoryRead();
      return { links: store.links(), pending: !store.isComplete() };
    },
    async whenHistoryRead(): Promise<void> {
      if (!store.isComplete()) await ensureHistoryRead();
    },
    async settled(): Promise<void> {
      await historyRead?.catch(() => undefined);
    },
  };
}
