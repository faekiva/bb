import type { ItemKind } from "./types.js";

export const KIND_ORDER = [
  "ask",
  "offer",
  "your-task",
  "find",
  "status",
  "pr",
] as const satisfies readonly ItemKind[];

export const INBOX_KIND_ORDER = [
  "ask",
  "offer",
  "your-task",
  "find",
  "pr",
] as const satisfies readonly ItemKind[];

export const KIND_LABELS = {
  ask: "Asks",
  offer: "Offers",
  "your-task": "Your tasks",
  find: "Finds",
  status: "Status",
  pr: "PRs",
} as const satisfies Record<ItemKind, string>;

export const KIND_SINGULAR = {
  ask: "Ask",
  offer: "Offer",
  "your-task": "Your task",
  find: "Find",
  status: "Status",
  pr: "PR",
} as const satisfies Record<ItemKind, string>;

export const KIND_ICONS = {
  ask: "MessageQuestion",
  offer: "MessageCirclePlus",
  "your-task": "ListTodo",
  find: "Bug",
  status: "Info",
  pr: "GitPullRequest",
} as const satisfies Record<ItemKind, string>;

export function isAnswerableKind(kind: ItemKind): boolean {
  return (
    kind === "ask" ||
    kind === "offer" ||
    kind === "your-task" ||
    kind === "find"
  );
}
