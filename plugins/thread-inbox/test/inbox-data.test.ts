import { describe, expect, it } from "vitest";
import {
  groupByKind,
  inboxItems,
  itemsByChild,
  shelvedGroups,
  statusLine,
  threadForest,
  threadNameIndex,
  verificationBadge,
} from "../src/ui/inbox-data.js";
import type { InboxItem, InboxThread } from "../src/ui/types.js";

const AT = "2026-01-01T00:00:00.000Z";

function item(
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

function thread(
  id: string,
  title: string,
  parentThreadId: string | null = null,
  shelved = false,
): InboxThread {
  return { id, title, parentThreadId, shelved };
}

describe("given open items from several threads", () => {
  const threads = [
    thread("thr-a", "Ship the migration"),
    thread("thr-b", "Fix the flaky test"),
  ];
  const items = [
    item({
      id: "i-ask-a",
      threadId: "thr-a",
      kind: "ask",
      text: "Which database?",
    }),
    item({
      id: "i-ask-b",
      threadId: "thr-b",
      kind: "ask",
      text: "Which runner?",
    }),
    item({
      id: "i-offer",
      threadId: "thr-b",
      kind: "offer",
      text: "Tidy the docs",
    }),
    item({
      id: "i-task",
      threadId: "thr-a",
      kind: "your-task",
      text: "Create the token",
    }),
    item({
      id: "i-find",
      threadId: "thr-a",
      kind: "find",
      text: "The health check is broken",
    }),
    item({
      id: "i-status",
      threadId: "thr-b",
      kind: "status",
      text: "Waiting on review",
    }),
    item({
      id: "i-pr",
      threadId: "thr-a",
      kind: "pr",
      text: "PR #12 is blocked",
    }),
  ];

  it("then the inbox lists them in one place under the six kinds, in order", () => {
    const groups = groupByKind(inboxItems(items, threads));

    expect(groups.map((group) => group.label)).toEqual([
      "Asks",
      "Offers",
      "Your tasks",
      "Finds",
      "Status",
      "PRs",
    ]);
    expect(groups[0]?.items.map((entry) => entry.threadId)).toEqual([
      "thr-a",
      "thr-b",
    ]);
    expect(groups.flatMap((group) => group.items)).toHaveLength(7);
  });

  it("then each item still names the thread it came from", () => {
    const names = threadNameIndex(threads);

    expect(names.get("thr-a")).toBe("Ship the migration");
    expect(names.get("thr-b")).toBe("Fix the flaky test");
    expect(names.get("thr-missing")).toBeUndefined();
  });

  it("then a thread's status item is its one-line state, not a count", () => {
    const threadItems = items.filter((entry) => entry.threadId === "thr-b");

    expect(statusLine(threadItems)).toBe("Waiting on review");
    expect(statusLine(items.filter((entry) => entry.threadId === "thr-a"))).toBe(
      null,
    );
  });

  it("then a blocking item sorts first inside its group", () => {
    const groups = groupByKind([
      item({
        id: "later",
        threadId: "thr-a",
        kind: "ask",
        text: "Later question",
        createdAt: "2026-01-02T00:00:00.000Z",
      }),
      item({
        id: "blocking",
        threadId: "thr-a",
        kind: "ask",
        text: "Blocking question",
        blocking: true,
        createdAt: "2026-01-03T00:00:00.000Z",
      }),
    ]);

    expect(groups[0]?.items.map((entry) => entry.id)).toEqual([
      "blocking",
      "later",
    ]);
  });
});

describe("given a shelved thread holding open items", () => {
  const threads = [
    thread("thr-live", "Live work"),
    thread("thr-parked", "Parked work", null, true),
  ];
  const items = [
    item({
      id: "i-live",
      threadId: "thr-live",
      kind: "ask",
      text: "Live question",
    }),
    item({
      id: "i-parked",
      threadId: "thr-parked",
      kind: "offer",
      text: "Parked offer",
    }),
  ];

  it("then its items leave the inbox and land under the shelved thread", () => {
    expect(inboxItems(items, threads).map((entry) => entry.id)).toEqual([
      "i-live",
    ]);

    const shelved = shelvedGroups(threads, items);
    expect(shelved.map((group) => group.thread.id)).toEqual(["thr-parked"]);
    expect(shelved[0]?.items.map((entry) => entry.id)).toEqual(["i-parked"]);
  });
});

describe("given a thread with children and grandchildren holding items", () => {
  const threads = [
    thread("thr-root", "Root work"),
    thread("thr-child", "Child work", "thr-root"),
    thread("thr-grandchild", "Grandchild work", "thr-child"),
    thread("thr-other", "Other work"),
  ];
  const items = [
    item({
      id: "i-root",
      threadId: "thr-root",
      kind: "ask",
      text: "Root question",
    }),
    item({
      id: "i-child",
      threadId: "thr-child",
      kind: "offer",
      text: "Child offer",
    }),
    item({
      id: "i-grandchild",
      threadId: "thr-grandchild",
      kind: "find",
      text: "Grandchild find",
    }),
    item({
      id: "i-other",
      threadId: "thr-other",
      kind: "ask",
      text: "Other question",
    }),
  ];

  it("then the thread's view carries its own items and every descendant's, grouped by child", () => {
    const node = itemsByChild("thr-root", threads, items);

    expect(node?.thread.id).toBe("thr-root");
    expect(node?.items.map((entry) => entry.id)).toEqual(["i-root"]);
    expect(node?.children.map((child) => child.thread.id)).toEqual([
      "thr-child",
    ]);
    expect(node?.children[0]?.items.map((entry) => entry.id)).toEqual([
      "i-child",
    ]);
    expect(node?.children[0]?.children.map((grandchild) => grandchild.thread.id)).toEqual(
      ["thr-grandchild"],
    );
    expect(
      node?.children[0]?.children[0]?.items.map((entry) => entry.id),
    ).toEqual(["i-grandchild"]);
  });

  it("then a branch whose items sit only in a grandchild still shows every step", () => {
    const node = itemsByChild(
      "thr-root",
      threads,
      items.filter((entry) => entry.id === "i-grandchild"),
    );

    expect(node?.items).toEqual([]);
    expect(node?.children.map((child) => child.thread.id)).toEqual([
      "thr-child",
    ]);
    expect(node?.children[0]?.items).toEqual([]);
    expect(node?.children[0]?.children[0]?.thread.id).toBe("thr-grandchild");
  });

  it("then the sidebar tree counts each subtree and drops threads with nothing open", () => {
    const forest = threadForest(threads, items.filter((entry) => entry.id !== "i-other"));

    expect(forest.map((node) => node.thread.id)).toEqual(["thr-root"]);
    expect(forest[0]?.count).toBe(3);
    expect(forest[0]?.children[0]?.count).toBe(2);
    expect(forest[0]?.children[0]?.children[0]?.count).toBe(1);
  });

  it("then an unknown thread has no view", () => {
    expect(itemsByChild("thr-missing", threads, items)).toBeNull();
  });
});

describe("given items whose claims are checked", () => {
  it("then an item shows a check only when it rests on a claim or the check has settled", () => {
    const base = { threadId: "thr-a", kind: "find", text: "The URL is down" } as const;

    expect(verificationBadge(item({ ...base, id: "plain" }))).toBeNull();
    expect(
      verificationBadge(
        item({ ...base, id: "claim", premise: "https://example.test" }),
      ),
    ).toEqual({ label: "Unverified", icon: "CircleQuestion" });
    expect(
      verificationBadge(item({ ...base, id: "checking", verification: "verifying" })),
    ).toEqual({ label: "Verifying", icon: "Loading" });
    expect(
      verificationBadge(item({ ...base, id: "ok", verification: "verified" })),
    ).toEqual({ label: "Verified", icon: "CircleCheck" });
    expect(
      verificationBadge(item({ ...base, id: "gone", verification: "refuted" })),
    ).toEqual({ label: "Refuted", icon: "CircleX" });
  });
});
