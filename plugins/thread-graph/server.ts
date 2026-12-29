import { setTimeout as delay } from "node:timers/promises";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createThreadGraphCli } from "./src/cli.js";
import {
  buildBranches,
  dedupeLinks,
  findBranch,
  type GraphThread,
} from "./src/graph.js";
import { createLinkStore } from "./src/link-store.js";
import {
  createPromptLinks,
  linksFromThread,
  type ThreadEntry,
} from "./src/links.js";
import { findRelatedThreads } from "./src/related.js";
import {
  GRAPH_CHANNEL,
  threadGraphRpcContract,
  type GraphSnapshot,
} from "./src/rpc.js";
import { createSerialLoader } from "./src/serial.js";

const THREAD_PAGE_SIZE = 500;
const SIGNAL_DELAY_MS = 1_000;
const HISTORY_PAUSE_MS = 50;

const THREAD_EVENTS = [
  "thread.created",
  "thread.active",
  "thread.idle",
  "thread.failed",
  "thread.archived",
  "thread.unarchived",
  "thread.deleted",
  "experimental_thread.parentChanged",
] as const;

function graphThread(thread: ThreadEntry): GraphThread {
  const fallback = thread.titleFallback?.trim().split("\n", 1)[0] ?? "";
  return {
    id: thread.id,
    projectId: thread.projectId,
    title: thread.title ?? (fallback === "" ? "Untitled thread" : fallback),
    status: thread.status,
    createdAt: thread.createdAt,
    lastActiveAt: thread.statusChangedAt,
    archived: thread.archivedAt !== null,
    archivedWith: [
      ...new Set([thread.parentThreadId, thread.lifecycleOwnerThreadId]),
    ].filter((id) => id !== null),
  };
}

function onlyBranch(snapshot: GraphSnapshot, threadId: string): GraphSnapshot {
  const branch = findBranch(
    buildBranches(snapshot.threads, snapshot.links),
    threadId,
  );
  return {
    threads: branch?.threads ?? [],
    links: branch?.links ?? [],
    projects: snapshot.projects,
    mentionsPending: snapshot.mentionsPending,
  };
}

export default function threadGraphPlugin(bb: BbPluginApi): void {
  const controller = new AbortController();
  const { signal } = controller;
  const publishChange = () => bb.realtime.publish(GRAPH_CHANNEL, {});
  const promptLinks = createPromptLinks({
    list: (args) => bb.sdk.experimental_promptHistory.list(args),
    store: createLinkStore(bb.storage),
    signal,
    pause: () => delay(HISTORY_PAUSE_MS, undefined, { signal }),
    onHistoryRead: publishChange,
    onHistoryFailed: (error) =>
      bb.log.warn(
        `Reading prompt history for thread mentions failed; the next graph load continues it: ${error instanceof Error ? error.message : String(error)}`,
      ),
  });
  let lastSnapshot: GraphSnapshot | null = null;

  async function readThreads(): Promise<ThreadEntry[]> {
    const byId = new Map<string, ThreadEntry>();
    for (let offset = 0; ; offset += THREAD_PAGE_SIZE) {
      signal.throwIfAborted();
      const page = await bb.sdk.threads.list({
        limit: THREAD_PAGE_SIZE,
        offset,
        signal,
      });
      for (const thread of page) byId.set(thread.id, thread);
      if (page.length < THREAD_PAGE_SIZE) return [...byId.values()];
    }
  }

  const graph = createSerialLoader(async (): Promise<GraphSnapshot> => {
    const [threads, fromPrompts, projects] = await Promise.all([
      readThreads(),
      promptLinks.refresh(),
      bb.sdk.projects.list({ includePersonal: true, signal }),
    ]);
    lastSnapshot = {
      threads: threads.map(graphThread),
      links: dedupeLinks(
        [...threads.flatMap(linksFromThread), ...fromPrompts.links],
        new Set(threads.map((thread) => thread.id)),
      ),
      projects: projects.map(({ id, name }) => ({ id, name })),
      mentionsPending: fromPrompts.pending,
    };
    return lastSnapshot;
  });

  const related = (text: string) =>
    findRelatedThreads((args) => bb.sdk.threads.search(args), text, signal);

  let signalTimer: ReturnType<typeof setTimeout> | null = null;
  for (const name of THREAD_EVENTS) {
    bb.events.on(name, () => {
      signalTimer ??= setTimeout(() => {
        signalTimer = null;
        publishChange();
      }, SIGNAL_DELAY_MS);
    });
  }

  bb.rpc.register(threadGraphRpcContract, {
    graph: () => graph.load(),
    lastGraph: () => lastSnapshot,
    branch: async ({ threadId }) => onlyBranch(await graph.load(), threadId),
    lastBranch: ({ threadId }) => {
      if (lastSnapshot === null) return null;
      const branch = onlyBranch(lastSnapshot, threadId);
      return branch.threads.length === 0 ? null : branch;
    },
    related: ({ text }) => related(text),
  });
  bb.cli.register(
    createThreadGraphCli({
      load: async () => {
        await promptLinks.whenHistoryRead();
        return graph.load();
      },
      related,
    }),
  );

  bb.onDispose(async () => {
    if (signalTimer !== null) clearTimeout(signalTimer);
    controller.abort();
    await Promise.all([graph.settled(), promptLinks.settled()]);
  });
}
