import { INBOX_KIND_ORDER, KIND_LABELS } from "./kinds.js";
import type {
  InboxItem,
  InboxThread,
  ItemKind,
  VerificationState,
} from "./types.js";

export type ThreadIndex = ReadonlyMap<string, InboxThread>;
type ChildIndex = ReadonlyMap<string, readonly InboxThread[]>;
type ItemRows = ReadonlyMap<string, readonly InboxItem[]>;

export interface KindGroup {
  kind: ItemKind;
  label: string;
  nodes: readonly ThreadItems[];
  count: number;
}

export interface ThreadNode {
  thread: InboxThread;
  children: readonly ThreadNode[];
}

export interface ThreadItems {
  thread: InboxThread;
  items: readonly InboxItem[];
  status: string | null;
  count: number;
  children: readonly ThreadItems[];
}

export interface StatusGroup {
  thread: InboxThread;
  status: string;
  count: number;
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
  note: string;
}

interface ItemFacts {
  count: ReadonlyMap<string, number>;
  status: ReadonlyMap<string, string>;
}

const THREAD_MENTION = /@thread:\s*(thr_[A-Za-z0-9]+)/g;
const CONTINUED_FROM = /^(?:continuing|continue)\s+from\s+/i;
const CONTINUED_PREFIX = "Continued from ";
const CONTINUED_THREAD = "Continued thread";
const MAX_MENTION_DEPTH = 3;

export type ThreadTitles = ReadonlyMap<string, string>;

const NOT_CHECKED: VerificationBadge = {
  label: "Not checked yet",
  icon: "CircleQuestion",
  note: "No check has completed on this claim yet, or the check could not tell — that is not a finding that it is false.",
};

const UNSETTLED: VerificationBadge = {
  label: "Check did not settle",
  icon: "Clock",
  note: "The check ran but did not settle — that is not a finding that the claim is false. Its record is on the row.",
};

const VERIFICATION_BADGES: Record<string, VerificationBadge> = {
  unverified: NOT_CHECKED,
  verifying: {
    label: "Checking…",
    icon: "Loading",
    note: "A verifier is checking this claim now.",
  },
  verified: {
    label: "Verified",
    icon: "CircleCheck",
    note: "A verifier confirmed this claim; its evidence is on the row.",
  },
  refuted: {
    label: "Refuted",
    icon: "CircleX",
    note: "A verifier checked this claim and found it does not hold.",
  },
};

function stripMentions(title: string): string {
  return title
    .replace(CONTINUED_FROM, "")
    .replace(/^(?:in|from|re)\s+(?=@thread:)/i, "")
    .replace(THREAD_MENTION, "")
    .replace(/\s+([,;:.])/g, "$1")
    .replace(/^[\s,;:.\u2013\u2014-]+/, "")
    .replace(/[\s,;:]+$/, "")
    .replace(/\s+/g, " ")
    .replace(/[.\u2026]+$/, "")
    .trim();
}

function mentionedIds(title: string): string[] {
  return [...title.matchAll(THREAD_MENTION)].flatMap((match) => {
    const id = match[1];
    return id === undefined ? [] : [id];
  });
}

function referencedTitle(
  threadId: string,
  titles: ThreadTitles | undefined,
  depth: number,
): string | undefined {
  if (titles === undefined || depth >= MAX_MENTION_DEPTH) return undefined;
  const raw = titles.get(threadId);
  if (raw === undefined) return undefined;
  const cleaned = readableTitleAt(raw, titles, depth + 1);
  return cleaned === "" ? undefined : cleaned;
}

function readableTitleAt(
  title: string,
  titles: ThreadTitles | undefined,
  depth: number,
): string {
  const continued = CONTINUED_FROM.test(title);
  const stripped = stripMentions(title);
  if (stripped !== "") return stripped;
  const referenced = mentionedIds(title)
    .map((threadId) => referencedTitle(threadId, titles, depth))
    .find((found) => found !== undefined);
  if (referenced === undefined) return CONTINUED_THREAD;
  if (!continued) return referenced;
  const alreadyContinued =
    referenced === CONTINUED_THREAD || referenced.startsWith(CONTINUED_PREFIX);
  return alreadyContinued ? referenced : `${CONTINUED_PREFIX}${referenced}`;
}

export function readableTitle(title: string, titles?: ThreadTitles): string {
  return readableTitleAt(title, titles, 0);
}

function titleIndex(threads: readonly InboxThread[]): ThreadTitles {
  return new Map(threads.map((thread) => [thread.id, thread.title]));
}

export function titleResolver(
  threads: readonly InboxThread[],
): (title: string) => string {
  const titles = titleIndex(threads);
  return (title) => readableTitle(title, titles);
}

export function readableThread(
  thread: InboxThread,
  titles?: ThreadTitles,
): InboxThread {
  const title = readableTitle(thread.title, titles);
  return title === thread.title ? thread : { ...thread, title };
}

export function indexThreads(threads: readonly InboxThread[]): ThreadIndex {
  const titles = titleIndex(threads);
  return new Map(
    threads.map((thread) => [thread.id, readableThread(thread, titles)]),
  );
}

function indexChildren(threads: readonly InboxThread[]): ChildIndex {
  const index = new Map<string, InboxThread[]>();
  const titles = titleIndex(threads);
  for (const source of threads) {
    const thread = readableThread(source, titles);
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
  const titles = titleIndex(threads);
  return new Map(
    threads.map((thread) => [thread.id, readableTitle(thread.title, titles)]),
  );
}

export function sortItems(items: readonly InboxItem[]): InboxItem[] {
  return [...items].sort((left, right) => {
    if (left.blocking !== right.blocking) return left.blocking ? -1 : 1;
    return left.createdAt.localeCompare(right.createdAt);
  });
}

export function waitingItems(items: readonly InboxItem[]): InboxItem[] {
  return items.filter((item) => item.kind !== "status");
}

export function needsMe(item: InboxItem): boolean {
  if (item.kind === "your-task") return true;
  if (item.kind !== "ask") return false;
  return item.blocking || item.answers.length > 0;
}

export function groupByKind(
  items: readonly InboxItem[],
  threads: readonly InboxThread[],
): KindGroup[] {
  const index = indexThreads(threads);
  const children = indexChildren(threads);
  const facts = itemFacts(items);
  const occupancy = subtreeKinds(index, children, indexItems(items));
  return INBOX_KIND_ORDER.map((kind) => {
    const rows = indexItems(items.filter((item) => item.kind === kind));
    const nodes = [...candidates(index, rows).values()]
      .filter((thread) => occupies(occupancy, thread.id, kind))
      .filter(
        (thread) =>
          thread.parentThreadId === null ||
          !occupies(occupancy, thread.parentThreadId, kind),
      )
      .sort((left, right) => left.title.localeCompare(right.title))
      .map((thread) =>
        buildThreadItems({
          children,
          rows,
          facts,
          thread,
          seen: new Set(),
        }),
      )
      .map(pruneThreadItems)
      .filter((node): node is ThreadItems => node !== null);
    return {
      kind,
      label: KIND_LABELS[kind],
      nodes,
      count: nodes.reduce((sum, node) => sum + node.count, 0),
    };
  }).filter((group) => group.nodes.length > 0);
}

function candidates(
  index: ThreadIndex,
  rows: ItemRows,
): ReadonlyMap<string, InboxThread> {
  const known = new Map<string, InboxThread>(index);
  for (const threadId of rows.keys()) {
    if (known.has(threadId)) continue;
    known.set(threadId, {
      id: threadId,
      title: threadId,
      parentThreadId: null,
      shelved: false,
    });
  }
  return known;
}

function subtreeKinds(
  index: ThreadIndex,
  children: ChildIndex,
  rows: ItemRows,
): ReadonlyMap<string, ReadonlySet<ItemKind>> {
  const kindsByThread = new Map<string, ReadonlySet<ItemKind>>();
  const own = (threadId: string): ItemKind[] =>
    (rows.get(threadId) ?? []).map((item) => item.kind);
  const walk = (thread: InboxThread, seen: ReadonlySet<string>): Set<ItemKind> => {
    const kinds = new Set<ItemKind>(own(thread.id));
    const visited = new Set(seen).add(thread.id);
    for (const child of children.get(thread.id) ?? []) {
      if (visited.has(child.id)) continue;
      for (const kind of walk(child, visited)) kinds.add(kind);
    }
    kindsByThread.set(thread.id, kinds);
    return kinds;
  };
  for (const thread of index.values()) {
    const parentId = thread.parentThreadId;
    if (parentId !== null && index.has(parentId)) continue;
    if (kindsByThread.has(thread.id)) continue;
    walk(thread, new Set());
  }
  for (const thread of index.values()) {
    if (kindsByThread.has(thread.id)) continue;
    walk(thread, new Set());
  }
  for (const threadId of rows.keys()) {
    if (kindsByThread.has(threadId)) continue;
    kindsByThread.set(threadId, new Set(own(threadId)));
  }
  return kindsByThread;
}

function occupies(
  kindsByThread: ReadonlyMap<string, ReadonlySet<ItemKind>>,
  threadId: string,
  kind: ItemKind,
): boolean {
  return kindsByThread.get(threadId)?.has(kind) === true;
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
  const titles = titleIndex(threads);
  return threads
    .filter((thread) => thread.shelved)
    .map((thread) => readableThread(thread, titles))
    .sort((left, right) => left.title.localeCompare(right.title))
    .map((thread) => ({
      thread,
      items: sortItems(items.filter((item) => item.threadId === thread.id)),
    }));
}

export function statusThreads(
  threads: readonly InboxThread[],
  items: readonly InboxItem[],
): StatusGroup[] {
  const index = indexThreads(threads);
  const titles = titleIndex(threads);
  const statusRows = indexItems(
    items.filter((item) => item.kind === "status"),
  );
  const waiting = indexItems(waitingItems(items));
  return threads
    .flatMap((source) => {
      const status = statusLine(statusRows.get(source.id) ?? []);
      if (source.shelved || status === null) return [];
      return [
        {
          thread: index.get(source.id) ?? readableThread(source, titles),
          status,
          count: (waiting.get(source.id) ?? []).length,
        },
      ];
    })
    .sort((left, right) => left.thread.title.localeCompare(right.thread.title));
}

function indexItems(items: readonly InboxItem[]): ItemRows {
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

function itemFacts(items: readonly InboxItem[]): ItemFacts {
  const count = new Map<string, number>();
  const statusRows = new Map<string, InboxItem[]>();
  for (const item of items) {
    if (item.kind === "status") {
      statusRows.set(item.threadId, [
        ...(statusRows.get(item.threadId) ?? []),
        item,
      ]);
      continue;
    }
    count.set(item.threadId, (count.get(item.threadId) ?? 0) + 1);
  }
  const status = new Map<string, string>();
  for (const [threadId, rows] of statusRows) {
    const line = statusLine(rows);
    if (line !== null) status.set(threadId, line);
  }
  return { count, status };
}

interface BuildInput {
  children: ChildIndex;
  rows: ItemRows;
  facts: ItemFacts;
  thread: InboxThread;
  seen: ReadonlySet<string>;
}

function buildThreadItems({
  children,
  rows,
  facts,
  thread,
  seen,
}: BuildInput): ThreadItems {
  const visited = new Set(seen).add(thread.id);
  const nodes = (children.get(thread.id) ?? [])
    .filter((child) => !visited.has(child.id))
    .map((child) =>
      buildThreadItems({ children, rows, facts, thread: child, seen: visited }),
    );
  const items = sortItems(rows.get(thread.id) ?? []);
  return {
    thread,
    items,
    status: facts.status.get(thread.id) ?? null,
    count: items.length + nodes.reduce((sum, node) => sum + node.count, 0),
    children: nodes,
  };
}

function pruneThreadItems(node: ThreadItems): ThreadItems | null {
  const children = node.children
    .map(pruneThreadItems)
    .filter((child): child is ThreadItems => child !== null);
  if (node.items.length === 0 && children.length === 0) return null;
  return { ...node, children };
}

export function itemsByChild(
  rootThreadId: string,
  threads: readonly InboxThread[],
  items: readonly InboxItem[],
): ThreadItems | null {
  const root = indexThreads(threads).get(rootThreadId);
  if (root === undefined) return null;
  const facts = itemFacts(items);
  const built = buildThreadItems({
    children: indexChildren(threads),
    rows: indexItems(waitingItems(items)),
    facts,
    thread: root,
    seen: new Set(),
  });
  return (
    pruneThreadItems(built) ?? {
      thread: root,
      items: [],
      status: facts.status.get(root.id) ?? null,
      count: 0,
      children: [],
    }
  );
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
  const titles = titleIndex(threads);
  const children = indexChildren(threads);
  const byThread = indexItems(waitingItems(items));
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
    .map((thread) => readableThread(thread, titles))
    .filter(
      (thread) =>
        thread.parentThreadId === null || !index.has(thread.parentThreadId),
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
  if (item.verification === "unverified" && verificationEvidence(item) !== null) {
    return UNSETTLED;
  }
  const state: VerificationState = item.verification;
  return VERIFICATION_BADGES[state] ?? NOT_CHECKED;
}

export function verificationEvidence(item: InboxItem): string | null {
  const text = (item.verificationEvidence ?? "").trim();
  return text === "" ? null : text;
}

export function verificationEvidenceLabel(
  state: VerificationState,
): string | null {
  if (state === "unverified") return "The check did not settle:";
  if (state === "verifying") return "The check so far:";
  if (state === "refuted") return "What the check found:";
  return null;
}
