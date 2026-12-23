import type { GraphLink, GraphThread, LinkKind } from "../src/graph.js";

export function thread(
  id: string,
  createdAt: number,
  overrides: Partial<GraphThread> = {},
): GraphThread {
  return {
    id,
    projectId: "proj_a",
    title: `Title ${id}`,
    status: "idle",
    createdAt,
    lastActiveAt: createdAt,
    archived: false,
    archivedWith: [],
    ...overrides,
  };
}

export function link(
  from: string,
  to: string,
  kind: LinkKind = "child",
): GraphLink {
  return { from, to, kind };
}
