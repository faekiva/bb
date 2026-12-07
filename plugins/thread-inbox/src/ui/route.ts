export const PANEL_PATH = "inbox";

export type InboxRoute =
  | { kind: "inbox" }
  | { kind: "thread"; threadId: string };

export function parseInboxRoute(subPath: string): InboxRoute {
  const segments = subPath.split("/").filter((segment) => segment !== "");
  const head = segments[0];
  const rawThreadId = segments[1];
  if (head === "thread" && rawThreadId !== undefined) {
    return { kind: "thread", threadId: decodeURIComponent(rawThreadId) };
  }
  return { kind: "inbox" };
}

export function threadSubPath(threadId: string): string {
  return `thread/${threadId}`;
}
