import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createThreadGraphCli } from "./src/cli.js";
import {
  buildBranches,
  dedupeLinks,
  findBranch,
  type GraphThread,
} from "./src/graph.js";
import {
  createPromptLinks,
  linksFromThread,
  type ThreadEntry,
} from "./src/links.js";
import {
  GRAPH_CHANNEL,
  threadGraphRpcContract,
  type GraphSnapshot,
} from "./src/rpc.js";
import { createSerialLoader } from "./src/serial.js";

const THREAD_PAGE_SIZE = 500;
const SIGNAL_DELAY_MS = 1_000;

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
  };
}

export default function threadGraphPlugin(bb: BbPluginApi): void {
  const controller = new AbortController();
  const { signal } = controller;
  const promptLinks = createPromptLinks(
    (args) => bb.sdk.experimental_promptHistory.list(args),
    signal,
  );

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
    return {
      threads: threads.map(graphThread),
      links: dedupeLinks(
        [...threads.flatMap(linksFromThread), ...fromPrompts],
        new Set(threads.map((thread) => thread.id)),
      ),
      projects: projects.map(({ id, name }) => ({ id, name })),
    };
  });

  let signalTimer: ReturnType<typeof setTimeout> | null = null;
  for (const name of THREAD_EVENTS) {
    bb.events.on(name, () => {
      signalTimer ??= setTimeout(() => {
        signalTimer = null;
        bb.realtime.publish(GRAPH_CHANNEL, {});
      }, SIGNAL_DELAY_MS);
    });
  }

  bb.rpc.register(threadGraphRpcContract, {
    graph: () => graph.load(),
    branch: async ({ threadId }) => onlyBranch(await graph.load(), threadId),
  });
  bb.cli.register(createThreadGraphCli(() => graph.load()));

  bb.onDispose(async () => {
    if (signalTimer !== null) clearTimeout(signalTimer);
    controller.abort();
    await graph.settled();
  });
}
