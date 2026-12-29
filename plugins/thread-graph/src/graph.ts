export const LINK_KINDS = ["handoff", "child", "fork", "mention"] as const;

export type LinkKind = (typeof LINK_KINDS)[number];

export interface GraphThread {
  id: string;
  projectId: string;
  title: string;
  status: string;
  createdAt: number;
  lastActiveAt: number;
  archived: boolean;
  archivedWith: string[];
}

export interface GraphLink {
  from: string;
  to: string;
  kind: LinkKind;
}

export interface GraphBranch {
  id: string;
  title: string;
  freshest: GraphThread;
  threads: GraphThread[];
  links: GraphLink[];
}

export interface BranchFilter {
  text: string;
  projectId: string | null;
  openOnly: boolean;
  includeUnlinked: boolean;
}

export const RELATION: Record<LinkKind, string> = {
  handoff: "continues",
  child: "child of",
  fork: "fork of",
  mention: "mentions",
};

const KIND_PRIORITY: Record<LinkKind, number> = {
  handoff: 0,
  child: 1,
  fork: 2,
  mention: 3,
};

const HANDOFF_PATTERN = /^\s*Continue from @thread:(thr_[a-z0-9]+)/;

export function handoffSource(text: string): string | null {
  return HANDOFF_PATTERN.exec(text)?.[1] ?? null;
}

function pairKey(link: GraphLink): string {
  return link.from < link.to
    ? `${link.from}|${link.to}`
    : `${link.to}|${link.from}`;
}

export function dedupeLinks(
  links: readonly GraphLink[],
  knownIds: ReadonlySet<string>,
): GraphLink[] {
  const byPair = new Map<string, GraphLink>();
  for (const link of links) {
    if (link.from === link.to) continue;
    if (!knownIds.has(link.from) || !knownIds.has(link.to)) continue;
    const key = pairKey(link);
    const existing = byPair.get(key);
    if (
      existing === undefined ||
      KIND_PRIORITY[link.kind] < KIND_PRIORITY[existing.kind]
    ) {
      byPair.set(key, link);
    }
  }
  return [...byPair.values()];
}

export function newestFirst(left: GraphThread, right: GraphThread): number {
  return right.createdAt - left.createdAt || right.id.localeCompare(left.id);
}

const RUNNING_STATUSES = new Set(["starting", "active", "stopping"]);

export function isRunning(thread: GraphThread): boolean {
  return RUNNING_STATUSES.has(thread.status);
}

export function freshestFirst(left: GraphThread, right: GraphThread): number {
  return (
    Number(isRunning(right)) - Number(isRunning(left)) ||
    right.lastActiveAt - left.lastActiveAt ||
    newestFirst(left, right)
  );
}

function groupBy<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [item]);
    else group.push(item);
  }
  return groups;
}

export function buildBranches(
  threads: readonly GraphThread[],
  links: readonly GraphLink[],
): GraphBranch[] {
  const known = new Set(threads.map((thread) => thread.id));
  const kept = dedupeLinks(links, known);
  const parents = new Map(threads.map((thread) => [thread.id, thread.id]));

  function root(id: string): string {
    let current = id;
    let next = parents.get(current) ?? current;
    while (next !== current) {
      const above = parents.get(next) ?? next;
      parents.set(current, above);
      current = above;
      next = parents.get(current) ?? current;
    }
    return current;
  }

  for (const link of kept) parents.set(root(link.from), root(link.to));

  const threadGroups = groupBy(threads, (thread) => root(thread.id));
  const linkGroups = groupBy(kept, (link) => root(link.from));

  return [...threadGroups]
    .map(([id, members]) => {
      const sorted = members.sort(newestFirst);
      const oldest = sorted[sorted.length - 1]!;
      return {
        id: oldest.id,
        title: oldest.title,
        freshest: sorted.reduce((best, thread) =>
          freshestFirst(thread, best) < 0 ? thread : best,
        ),
        threads: sorted,
        links: linkGroups.get(id) ?? [],
      };
    })
    .sort((left, right) => freshestFirst(left.freshest, right.freshest));
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function openCount(branch: GraphBranch): number {
  return branch.threads.filter((thread) => !thread.archived).length;
}

export function matchesText(thread: GraphThread, text: string): boolean {
  const needle = text.trim().toLowerCase();
  if (needle === "") return false;
  return (
    thread.title.toLowerCase().includes(needle) ||
    thread.id.toLowerCase() === needle
  );
}

export function filterBranches(
  branches: readonly GraphBranch[],
  filter: BranchFilter,
): GraphBranch[] {
  const hasText = filter.text.trim() !== "";
  return branches.filter((branch) => {
    if (!filter.includeUnlinked && branch.threads.length < 2) return false;
    if (
      filter.projectId !== null &&
      !branch.threads.some((thread) => thread.projectId === filter.projectId)
    ) {
      return false;
    }
    if (filter.openOnly && branch.threads.every((thread) => thread.archived)) {
      return false;
    }
    return (
      !hasText ||
      branch.threads.some((thread) => matchesText(thread, filter.text))
    );
  });
}

export interface RelatedThread {
  threadId: string;
  similarity: number;
}

export interface RelatedBranch {
  branch: GraphBranch;
  matches: (RelatedThread & { title: string })[];
}

export function relatedBranches(
  branches: readonly GraphBranch[],
  related: readonly RelatedThread[],
): RelatedBranch[] {
  const similarities = new Map(
    related.map(({ threadId, similarity }) => [threadId, similarity]),
  );
  return branches
    .map((branch) => ({
      branch,
      matches: branch.threads
        .flatMap(({ id, title }) => {
          const similarity = similarities.get(id);
          return similarity === undefined
            ? []
            : [{ threadId: id, title, similarity }];
        })
        .sort((left, right) => right.similarity - left.similarity),
    }))
    .filter(({ matches }) => matches.length > 0)
    .sort(
      (left, right) =>
        right.matches[0]!.similarity - left.matches[0]!.similarity,
    );
}

export function findBranch(
  branches: readonly GraphBranch[],
  threadId: string,
): GraphBranch | null {
  return (
    branches.find((branch) =>
      branch.threads.some((thread) => thread.id === threadId),
    ) ?? null
  );
}
