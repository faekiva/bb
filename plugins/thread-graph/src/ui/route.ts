export const PANEL_PATH = "graph";

export function threadSubPath(threadId: string): string {
  return `thread/${encodeURIComponent(threadId)}`;
}

export function focusedThreadId(subPath: string): string | null {
  const [head, threadId] = subPath.split("/").filter((part) => part !== "");
  if (head !== "thread" || threadId === undefined) return null;
  return decodeURIComponent(threadId);
}
