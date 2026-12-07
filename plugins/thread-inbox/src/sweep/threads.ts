import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { errorMessage } from "../errors.js";

export const SWEEP_THREAD_STATUSES = [
  "pending",
  "idle",
  "starting",
  "active",
  "stopping",
  "error",
] as const;
export type SweepThreadStatus = (typeof SWEEP_THREAD_STATUSES)[number];

export interface ThreadLike {
  id: string;
  projectId: string;
  title: string | null;
  titleFallback: string | null;
  parentThreadId: string | null;
  status: SweepThreadStatus;
  archivedAt: number | null;
  runtime: { displayStatus: string; failure: string | null };
  queuedMessageCount?: number;
  visibility: "visible" | "hidden";
  originPluginId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface SweepThread {
  id: string;
  projectId: string;
  title: string;
  parentThreadId: string | null;
  status: SweepThreadStatus;
  archivedAt: number | null;
  failure: string | null;
  queuedMessageCount: number;
  visibility: "visible" | "hidden";
  originPluginId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface LiveThreads {
  listOpen(): Promise<SweepThread[]>;
  get(threadId: string): Promise<SweepThread | null>;
  interactions(threadId: string): Promise<number>;
  lastReply(threadId: string): Promise<string | null>;
  archive(threadId: string): Promise<void>;
  unarchive(threadId: string): Promise<void>;
  send(threadId: string, text: string): Promise<boolean>;
}

const PAGE_SIZE = 100;

export function toSweepThread(thread: ThreadLike): SweepThread {
  return {
    id: thread.id,
    projectId: thread.projectId,
    title: thread.title ?? thread.titleFallback ?? thread.id,
    parentThreadId: thread.parentThreadId,
    status: thread.status,
    archivedAt: thread.archivedAt,
    failure: thread.runtime.failure,
    queuedMessageCount: thread.queuedMessageCount ?? 0,
    visibility: thread.visibility,
    originPluginId: thread.originPluginId,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
  };
}

export function isOpenInboxThread(
  thread: SweepThread,
  pluginId: string,
): boolean {
  if (thread.archivedAt !== null) return false;
  if (thread.visibility !== "visible") return false;
  if (thread.originPluginId === pluginId) return false;
  return true;
}

export function createSdkLiveThreads(
  bb: Pick<BbPluginApi, "sdk" | "log">,
  pluginId: string,
): LiveThreads {
  const sdk = bb.sdk;

  return {
    async listOpen() {
      const found: SweepThread[] = [];
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const page = await sdk.threads.list({
          archived: false,
          includeHidden: false,
          limit: PAGE_SIZE,
          offset,
        });
        for (const thread of page) {
          const sweepThread = toSweepThread(thread);
          if (!isOpenInboxThread(sweepThread, pluginId)) continue;
          found.push(sweepThread);
        }
        if (page.length < PAGE_SIZE) return found;
      }
    },

    async get(threadId) {
      try {
        return toSweepThread(await sdk.threads.get({ threadId }));
      } catch (error: unknown) {
        bb.log.warn(
          `thread-inbox could not read ${threadId}: ${errorMessage(error)}`,
        );
        return null;
      }
    },

    async interactions(threadId) {
      try {
        const pending = await sdk.threads.interactions.list({ threadId });
        return pending.length;
      } catch (error: unknown) {
        bb.log.warn(
          `thread-inbox could not read ${threadId}'s pending interactions: ${errorMessage(error)}`,
        );
        return 1;
      }
    },

    async lastReply(threadId) {
      try {
        const { output } = await sdk.threads.output({ threadId });
        return output;
      } catch (error: unknown) {
        bb.log.warn(
          `thread-inbox could not read ${threadId}'s last reply: ${errorMessage(error)}`,
        );
        return null;
      }
    },

    async archive(threadId) {
      await sdk.threads.archive({ threadId });
    },

    async unarchive(threadId) {
      await sdk.threads.unarchive({ threadId });
    },

    async send(threadId, text) {
      const result = await sdk.threads.send({
        threadId,
        input: [{ type: "text", text, mentions: [] }],
        mode: "steer-if-active",
      });
      return result.ok;
    },
  };
}

export interface ThreadTreeNode {
  thread: SweepThread;
  children: ThreadTreeNode[];
}

export function childIndex(
  threads: readonly SweepThread[],
): ReadonlyMap<string, readonly SweepThread[]> {
  const index = new Map<string, SweepThread[]>();
  for (const thread of threads) {
    const parentId = thread.parentThreadId;
    if (parentId === null) continue;
    const siblings = index.get(parentId);
    if (siblings === undefined) {
      index.set(parentId, [thread]);
      continue;
    }
    siblings.push(thread);
  }
  return index;
}

export function subtreeOf(
  threadId: string,
  threads: readonly SweepThread[],
): SweepThread[] {
  const children = childIndex(threads);
  const found: SweepThread[] = [];
  const visiting = new Set<string>([threadId]);
  const walk = (id: string): void => {
    for (const child of children.get(id) ?? []) {
      if (visiting.has(child.id)) continue;
      visiting.add(child.id);
      found.push(child);
      walk(child.id);
    }
  };
  walk(threadId);
  return found;
}

export function descendantsFirst(
  threads: readonly SweepThread[],
): SweepThread[] {
  const children = childIndex(threads);
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const order: SweepThread[] = [];
  const placed = new Set<string>();
  const visiting = new Set<string>();

  const place = (thread: SweepThread): void => {
    if (placed.has(thread.id) || visiting.has(thread.id)) return;
    visiting.add(thread.id);
    for (const child of children.get(thread.id) ?? []) place(child);
    visiting.delete(thread.id);
    placed.add(thread.id);
    order.push(thread);
  };

  for (const thread of threads) {
    const parentId = thread.parentThreadId;
    if (parentId !== null && byId.has(parentId)) continue;
    place(thread);
  }
  for (const thread of threads) place(thread);
  return order;
}
