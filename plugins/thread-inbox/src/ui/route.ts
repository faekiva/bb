export const PANEL_PATH = "inbox";

export const INBOX_TABS = ["inbox", "prs", "shelved", "changelog"] as const;

export type InboxTab = (typeof INBOX_TABS)[number];

export type InboxRoute =
  | { kind: "inbox" }
  | { kind: "thread"; threadId: string }
  | { kind: "tab"; tab: InboxTab };

export function parseInboxRoute(subPath: string): InboxRoute {
  const segments = subPath.split("/").filter((segment) => segment !== "");
  const head = segments[0];
  const rawThreadId = segments[1];
  if (head === "thread" && rawThreadId !== undefined) {
    return { kind: "thread", threadId: decodeURIComponent(rawThreadId) };
  }
  if (head !== undefined && head !== "inbox") {
    const tab = INBOX_TABS.find((candidate) => candidate === head);
    if (tab !== undefined) return { kind: "tab", tab };
  }
  return { kind: "inbox" };
}

export function threadSubPath(threadId: string): string {
  return `thread/${threadId}`;
}
