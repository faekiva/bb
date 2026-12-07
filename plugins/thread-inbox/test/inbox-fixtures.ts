import type { InboxEvent, InboxItem, InboxThread } from "../src/ui/types.js";

export const AT = "2026-01-01T00:00:00.000Z";

export function item(
  input: Pick<InboxItem, "id" | "threadId" | "kind" | "text"> &
    Partial<InboxItem>,
): InboxItem {
  return {
    answers: [],
    blocking: false,
    verification: "unverified",
    notifyPending: false,
    status: "open",
    createdAt: AT,
    updatedAt: AT,
    lastSeenAt: AT,
    ...input,
  };
}

export function thread(
  id: string,
  title: string,
  parentThreadId: string | null = null,
  shelved = false,
): InboxThread {
  return { id, title, parentThreadId, shelved };
}

export function event(
  input: Pick<InboxEvent, "id" | "threadId" | "kind" | "reason"> &
    Partial<InboxEvent>,
): InboxEvent {
  return { seq: 1, at: AT, ...input };
}

export const SIX_KIND_ITEMS: readonly InboxItem[] = [
  item({
    id: "i-ask-migration",
    threadId: "thr-migration",
    kind: "ask",
    text: "Which database should the migration use?",
    blocking: true,
  }),
  item({
    id: "i-ask-runner",
    threadId: "thr-flaky-test",
    kind: "ask",
    text: "Which CI runner do you want?",
  }),
  item({
    id: "i-offer-docs",
    threadId: "thr-migration",
    kind: "offer",
    text: "I can update the runbook once this lands.",
  }),
  item({
    id: "i-task-token",
    threadId: "thr-flaky-test",
    kind: "your-task",
    text: "Create the registry token only you can mint.",
  }),
  item({
    id: "i-find-health",
    threadId: "thr-migration",
    kind: "find",
    text: "The health check is broken.",
    premise: "https://example.test/health",
  }),
  item({
    id: "i-status-waiting",
    threadId: "thr-flaky-test",
    kind: "status",
    text: "Waiting on the review of the retry change.",
  }),
  item({
    id: "i-pr-blocked",
    threadId: "thr-migration",
    kind: "pr",
    text: "PR #12 is blocked on a red check.",
  }),
];

export const TWO_THREADS: readonly InboxThread[] = [
  thread("thr-migration", "Migrate to Postgres"),
  thread("thr-flaky-test", "Fix the flaky test"),
];
