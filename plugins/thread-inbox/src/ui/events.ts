import type { InboxEvent } from "./types.js";

const KNOWN_EVENT_LABELS = {
  "answer-sent": "Answer sent",
  "child-started": "Child started",
  "item-created": "Item created",
  "item-closed": "Item closed",
  "item-reopened": "Item reopened",
  "thread-archived": "Thread archived",
  "thread-unarchived": "Thread unarchived",
  "thread-shelved": "Thread shelved",
  "thread-unshelved": "Thread unshelved",
  "thread-nudged": "Nudge sent",
  "find-filed": "Find filed",
  "pr-merged": "Pull request merged",
} as const satisfies Partial<Record<InboxEvent["kind"], string>>;

export const EVENT_LABELS = KNOWN_EVENT_LABELS;

export function eventLabel(kind: string): string {
  const known = (KNOWN_EVENT_LABELS as Partial<Record<string, string>>)[kind];
  if (known !== undefined) return known;
  const words = kind.replace(/[-_]+/g, " ").trim();
  if (words === "") return "Event";
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function formatWhen(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${String(minutes)}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${String(hours)}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${String(days)}d ago`;
  const months = Math.round(days / 30);
  if (months < 12) return `${String(months)}mo ago`;
  return `${String(Math.round(months / 12))}y ago`;
}
