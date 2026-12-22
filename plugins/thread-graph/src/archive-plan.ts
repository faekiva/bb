import type { GraphBranch, GraphThread } from "./graph.js";

export interface ArchivePlan {
  chosen: GraphThread[];
  children: GraphThread[];
}

function reach(
  start: string,
  next: (id: string) => readonly string[],
): Set<string> {
  const reached = new Set<string>();
  const queue = [start];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (reached.has(id)) continue;
    reached.add(id);
    queue.push(...next(id));
  }
  return reached;
}

export function planArchiveEarlier(
  branch: GraphBranch,
  threadId: string,
): ArchivePlan {
  const byId = new Map(branch.threads.map((thread) => [thread.id, thread]));
  const ownersOf = (id: string) => byId.get(id)?.archivedWith ?? [];
  const sources = new Map<string, string[]>();
  for (const link of branch.links) {
    sources.set(link.to, [...(sources.get(link.to) ?? []), link.from]);
  }
  const earlier = reach(threadId, (id) => sources.get(id) ?? []);
  const kept = reach(threadId, ownersOf);
  const open = branch.threads.filter((thread) => !thread.archived);
  const chosen = open.filter(({ id }) => earlier.has(id) && !kept.has(id));
  const chosenIds = new Set(chosen.map(({ id }) => id));
  const children = open.filter(
    ({ id }) =>
      !chosenIds.has(id) &&
      [...reach(id, ownersOf)].some((owner) => chosenIds.has(owner)),
  );
  return { chosen, children };
}

export function planArchiveBranch(branch: GraphBranch): ArchivePlan {
  return {
    chosen: branch.threads.filter((thread) => !thread.archived),
    children: [],
  };
}
