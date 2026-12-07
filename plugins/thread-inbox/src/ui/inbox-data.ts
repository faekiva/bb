import { KIND_LABELS, KIND_ORDER } from "./kinds.js";
import type {
  InboxItem,
  InboxThread,
  ItemKind,
  VerificationState,
} from "./types.js";

export type ThreadIndex = ReadonlyMap<string, InboxThread>;
type ChildIndex = ReadonlyMap<string, readonly InboxThread[]>;

export interface KindGroup {
  kind: ItemKind;
  label: string;
  items: readonly InboxItem[];
}

export interface ThreadNode {
  thread: InboxThread;
  children: readonly ThreadNode[];
}

export interface ThreadItems {
  thread: InboxThread;
  items: readonly InboxItem[];
  children: readonly ThreadItems[];
}

export interface ShelvedGroup {
  thread: InboxThread;
  items: readonly InboxItem[];
}

export interface SidebarThread {
  thread: InboxThread;
  count: number;
  children: readonly SidebarThread[];
}

export interface VerificationBadge {
  label: string;
  icon: string;
}

const VERIFICATION_BADGES: Record<VerificationState, VerificationBadge> = {
  unverified: { label: "Unverified", icon: "CircleQuestion" },
  verifying: { label: "Verifying", icon: "Loading" },
  verified: { label: "Verified", icon: "CircleCheck" },
  refuted: { label: "Refuted", icon: "CircleX" },
};

export function indexThreads(threads: readonly InboxThread[]): ThreadIndex {
  return new Map(threads.map((thread) => [thread.id, thread]));
}

function indexChildren(threads: readonly InboxThread[]): ChildIndex {
  const index = new Map<string, InboxThread[]>();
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
  for (const siblings of index.values()) {
    siblings.sort((left, right) => left.title.localeCompare(right.title));
  }
  return index;
}

export function threadName(index: ThreadIndex, threadId: string): string {
  return index.get(threadId)?.title ?? threadId;
}

export function threadNameIndex(
  threads: readonly InboxThread[],
): ReadonlyMap<string, string> {
  return new Map(threads.map((thread) => [thread.id, thread.title]));
}
export function sortItems(items: readonly InboxItem[]): InboxItem[] {
  return [...items].sort((left, right) => {
    if (left.blocking !== right.blocking) return left.blocking ? -1 : 1;
    return left.createdAt.localeCompare(right.createdAt);
  });
}

export function groupByKind(items: readonly InboxItem[]): KindGroup[] {
  return KIND_ORDER.map((kind) => ({
    kind,
    label: KIND_LABELS[kind],
    items: sortItems(items.filter((item) => item.kind === kind)),
  })).filter((group) => group.items.length > 0);
}

export function shelvedThreadIds(
  threads: readonly InboxThread[],
): ReadonlySet<string> {
  return new Set(
    threads.filter((thread) => thread.shelved).map((thread) => thread.id),
  );
}

export function inboxItems(
  items: readonly InboxItem[],
  threads: readonly InboxThread[],
): InboxItem[] {
  const shelved = shelvedThreadIds(threads);
  return items.filter((item) => !shelved.has(item.threadId));
}

export function shelvedGroups(
  threads: readonly InboxThread[],
  items: readonly InboxItem[],
): ShelvedGroup[] {
  return threads
    .filter((thread) => thread.shelved)
    .slice()
    .sort((left, right) => left.title.localeCompare(right.title))
    .map((thread) => ({
      thread,
      items: sortItems(items.filter((item) => item.threadId === thread.id)),
    }));
}

function itemsOfThread(
  items: readonly InboxItem[],
): ReadonlyMap<string, readonly InboxItem[]> {
  const byThread = new Map<string, InboxItem[]>();
  for (const item of items) {
    const found = byThread.get(item.threadId);
    if (found === undefined) {
      byThread.set(item.threadId, [item]);
      continue;
    }
    found.push(item);
  }
  return byThread;
}

function buildThreadItems(
  children: ChildIndex,
  byThread: ReadonlyMap<string, readonly InboxItem[]>,
  thread: InboxThread,
  seen: ReadonlySet<string>,
): ThreadItems {
  const visited = new Set(seen).add(thread.id);
  return {
    thread,
    items: sortItems(byThread.get(thread.id) ?? []),
    children: (children.get(thread.id) ?? [])
      .filter((child) => !visited.has(child.id))
      .map((child) => buildThreadItems(children, byThread, child, visited)),
  };
}

function pruneThreadItems(node: ThreadItems): ThreadItems | null {
  const children = node.children
    .map(pruneThreadItems)
    .filter((child): child is ThreadItems => child !== null);
  if (node.items.length === 0 && children.length === 0) return null;
  return { thread: node.thread, items: node.items, children };
}

export function itemsByChild(
  rootThreadId: string,
  threads: readonly InboxThread[],
  items: readonly InboxItem[],
): ThreadItems | null {
  const root = indexThreads(threads).get(rootThreadId);
  if (root === undefined) return null;
  const built = buildThreadItems(
    indexChildren(threads),
    itemsOfThread(items),
    root,
    new Set(),
  );
  return pruneThreadItems(built) ?? { thread: root, items: [], children: [] };
}

export function threadTree(
  rootThreadId: string,
  threads: readonly InboxThread[],
): ThreadNode | null {
  const root = indexThreads(threads).get(rootThreadId);
  if (root === undefined) return null;
  const children = indexChildren(threads);
  const build = (thread: InboxThread, seen: ReadonlySet<string>): ThreadNode => {
    const visited = new Set(seen).add(thread.id);
    return {
      thread,
      children: (children.get(thread.id) ?? [])
        .filter((child) => !visited.has(child.id))
        .map((child) => build(child, visited)),
    };
  };
  return build(root, new Set());
}

export function threadForest(
  threads: readonly InboxThread[],
  items: readonly InboxItem[],
): SidebarThread[] {
  const index = indexThreads(threads);
  const children = indexChildren(threads);
  const byThread = itemsOfThread(items);
  const build = (thread: InboxThread, seen: ReadonlySet<string>): SidebarThread => {
    const visited = new Set(seen).add(thread.id);
    const childNodes = (children.get(thread.id) ?? [])
      .filter((child) => !visited.has(child.id))
      .map((child) => build(child, visited))
      .filter((child) => child.count > 0);
    return {
      thread,
      count:
        (byThread.get(thread.id)?.length ?? 0) +
        childNodes.reduce((sum, child) => sum + child.count, 0),
      children: childNodes,
    };
  };
  return threads
    .filter(
      (thread) =>
        thread.parentThreadId === null ||
        !index.has(thread.parentThreadId),
    )
    .map((thread) => build(thread, new Set()))
    .filter((node) => node.count > 0)
    .sort((left, right) => left.thread.title.localeCompare(right.thread.title));
}

export function statusLine(items: readonly InboxItem[]): string | null {
  const latest = sortItems(
    items.filter((item) => item.kind === "status"),
  ).at(-1);
  return latest?.text ?? null;
}

export function verificationBadge(item: InboxItem): VerificationBadge | null {
  if (item.verification === "unverified" && item.premise === undefined) {
    return null;
  }
  return VERIFICATION_BADGES[item.verification];
}
