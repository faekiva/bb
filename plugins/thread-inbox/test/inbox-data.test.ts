import { describe, expect, it } from "vitest";
import {
  groupByKind,
  inboxItems,
  itemsByChild,
  needsMe,
  readableTitle,
  shelvedGroups,
  statusLine,
  statusThreads,
  threadForest,
  threadNameIndex,
  verificationBadge,
  verificationEvidence,
  verificationEvidenceLabel,
  waitingItems,
} from "../src/ui/inbox-data.js";
import type { ThreadItems } from "../src/ui/inbox-data.js";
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

  it("then the inbox lists the five actionable kinds and never Status", () => {
    const groups = groupByKind(inboxItems(items, threads), threads);

    expect(groups.map((group) => group.label)).toEqual([
      "Asks",
      "Offers",
      "Your tasks",
      "Finds",
      "PRs",
    ]);
    expect(
      groups.flatMap((group) =>
        group.nodes.flatMap((node) => node.items.map((entry) => entry.kind)),
      ),
    ).not.toContain("status");
  });

  it("then a status is the thread's one-line state and never something waiting", () => {
    const threadItems = items.filter((entry) => entry.threadId === "thr-b");

    expect(statusLine(threadItems)).toBe("Waiting on review");
    expect(waitingItems(threadItems).map((entry) => entry.id)).toEqual([
      "i-ask-b",
      "i-offer",
    ]);
    expect(waitingItems(items).map((entry) => entry.id)).not.toContain(
      "i-status",
    );
  });

  it("then a thread whose only item is a status still says where it stands, and is never counted", () => {
    const withStatusOnly = [
      ...threads,
      thread("thr-mid", "Mid-flight work"),
    ];
    const standing = statusThreads(withStatusOnly, [
      ...items,
      item({
        id: "i-status-only",
        threadId: "thr-mid",
        kind: "status",
        text: "Mid-edit on the ws.ts changes.",
      }),
    ]);

    expect(standing.map((group) => group.thread.id)).toEqual([
      "thr-b",
      "thr-mid",
    ]);
    expect(standing[0]?.status).toBe("Waiting on review");
    expect(standing[0]?.count).toBe(2);
    expect(standing[1]?.status).toBe("Mid-edit on the ws.ts changes.");
    expect(standing[1]?.count).toBe(0);
    expect(
      threadForest(withStatusOnly, waitingItems(items)).map(
        (node) => node.thread.id,
      ),
    ).not.toContain("thr-mid");
  });

  it("then each item still names the thread it came from", () => {
    const names = threadNameIndex(threads);

    expect(names.get("thr-a")).toBe("Ship the migration");
    expect(names.get("thr-b")).toBe("Fix the flaky test");
    expect(names.get("thr-missing")).toBeUndefined();
  });

  it("then a blocking item sorts first inside its thread group", () => {
    const groups = groupByKind(
      [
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
      ],
      threads,
    );

    expect(groups[0]?.nodes[0]?.items.map((entry) => entry.id)).toEqual([
      "blocking",
      "later",
    ]);
  });

  it("then only a blocking ask, a task or an answered ask needs the user", () => {
    expect(
      needsMe(item({ id: "blocking", threadId: "thr-a", kind: "ask", text: "q", blocking: true })),
    ).toBe(true);
    expect(
      needsMe(
        item({
          id: "answered",
          threadId: "thr-a",
          kind: "ask",
          text: "q",
          answers: [{ label: "Yes", text: "Yes.", route: "thread" }],
        }),
      ),
    ).toBe(true);
    expect(
      needsMe(item({ id: "task", threadId: "thr-a", kind: "your-task", text: "t" })),
    ).toBe(true);
    expect(
      needsMe(item({ id: "offer", threadId: "thr-a", kind: "offer", text: "o" })),
    ).toBe(false);
    expect(
      needsMe(item({ id: "find", threadId: "thr-a", kind: "find", text: "f" })),
    ).toBe(false);
    expect(
      needsMe(item({ id: "pr", threadId: "thr-a", kind: "pr", text: "p" })),
    ).toBe(false);
  });
});

function rowIds(nodes: readonly ThreadItems[]): string[] {
  return nodes.flatMap((node) => [
    ...node.items.map((item) => item.id),
    ...rowIds(node.children),
  ]);
}

describe("given a thread whose title is a prompt fragment", () => {
  it("then the label keeps the meaning and drops the mention and the ellipsis", () => {
    expect(
      readableTitle(
        "continuing from @thread:thr_4mvcgwhuw3 , do we keep a record of completed rem…",
      ),
    ).toBe("do we keep a record of completed rem");
    expect(
      readableTitle(
        "In @thread:thr_g7rucbjeq8 It's looking like it's not finding the Paul Giamatt…",
      ),
    ).toBe("It's looking like it's not finding the Paul Giamatt");
    expect(readableTitle("Migrate to Postgres")).toBe("Migrate to Postgres");
  });

  it("then a title that is only a mention never shows the raw id", () => {
    expect(readableTitle("@thread:thr_onlymention")).toBe("Continued thread");
    expect(readableTitle("continue from @thread:thr_onlymention")).toBe(
      "Continued thread",
    );
  });

  it("then a mention resolves to the referenced thread's title", () => {
    const threads = [
      thread("thr_source", "Retry the upload"),
      thread("thr_continued", "continue from @thread:thr_source"),
      thread("thr_bare", "@thread:thr_source"),
      thread("thr_loop", "continue from @thread:thr_loop"),
    ];
    const titles = new Map(threads.map((entry) => [entry.id, entry.title]));

    expect(readableTitle(threads[1]?.title ?? "", titles)).toBe(
      "Continued from Retry the upload",
    );
    expect(readableTitle(threads[2]?.title ?? "", titles)).toBe(
      "Retry the upload",
    );
    expect(readableTitle(threads[3]?.title ?? "", titles)).toBe(
      "Continued thread",
    );
  });

  it("then the panel, the sidebar and the status list all show the resolved label", () => {
    const threads = [
      thread("thr_source", "Retry the upload"),
      thread("thr_continued", "continue from @thread:thr_source"),
    ];
    const items = [
      item({
        id: "i-continued",
        threadId: "thr_continued",
        kind: "ask",
        text: "Pick this back up?",
      }),
      item({
        id: "i-continued-status",
        threadId: "thr_continued",
        kind: "status",
        text: "Waiting on the retry cap.",
      }),
    ];

    expect(threadNameIndex(threads).get("thr_continued")).toBe(
      "Continued from Retry the upload",
    );
    expect(threadForest(threads, items)[0]?.thread.title).toBe(
      "Continued from Retry the upload",
    );
    expect(groupByKind(items, threads)[0]?.nodes[0]?.thread.title).toBe(
      "Continued from Retry the upload",
    );
    expect(
      statusThreads(threads, items).map((entry) => entry.thread.title),
    ).toContain("Continued from Retry the upload");
  });

  it("then the sidebar and the rows show the readable label", () => {
    const threads = [
      thread("thr-noise", "continuing from @thread:thr_x , retry the upload…"),
    ];
    const items = [
      item({
        id: "i-noise",
        threadId: "thr-noise",
        kind: "ask",
        text: "Retry?",
      }),
    ];

    expect(threadNameIndex(threads).get("thr-noise")).toBe("retry the upload");
    expect(threadForest(threads, items)[0]?.thread.title).toBe(
      "retry the upload",
    );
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
    item({
      id: "i-parked-status",
      threadId: "thr-parked",
      kind: "status",
      text: "Parked mid-edit.",
    }),
  ];

  it("then its items leave the inbox and land under the shelved thread", () => {
    expect(inboxItems(items, threads).map((entry) => entry.id)).toEqual([
      "i-live",
    ]);

    const shelved = shelvedGroups(threads, items);
    expect(shelved.map((group) => group.thread.id)).toEqual(["thr-parked"]);
    expect(statusLine(shelved[0]?.items ?? [])).toBe("Parked mid-edit.");
  });

  it("then a status is never counted as one of its items", () => {
    expect(statusThreads(threads, items)).toEqual([]);
  });
});

describe("given a parent thread that reports none of a kind its descendant reports", () => {
  const threads = [
    thread("thr-parent", "Parent work"),
    thread("thr-child", "Child work", "thr-parent"),
    thread("thr-grandchild", "Grandchild work", "thr-child"),
  ];

  it("then a parent with no item of that kind still groups its child's item", () => {
    const groups = groupByKind(
      [
        item({
          id: "i-child-find",
          threadId: "thr-child",
          kind: "find",
          text: "Child find",
        }),
      ],
      threads,
    );

    expect(groups.map((group) => group.kind)).toEqual(["find"]);
    expect(groups[0]?.nodes.map((node) => node.thread.id)).toEqual([
      "thr-parent",
    ]);
    expect(groups[0]?.nodes[0]?.items).toEqual([]);
    expect(groups[0]?.count).toBe(1);
    expect(groups[0]?.nodes[0]?.count).toBe(1);
    expect(groups[0]?.nodes[0]?.children[0]?.thread.id).toBe("thr-child");
    expect(rowIds(groups[0]?.nodes ?? [])).toEqual(["i-child-find"]);
  });

  it("then an empty thread between two of the same kind keeps one forest and renders each item once", () => {
    const items = [
      item({
        id: "i-parent-find",
        threadId: "thr-parent",
        kind: "find",
        text: "Parent find",
      }),
      item({
        id: "i-grandchild-find",
        threadId: "thr-grandchild",
        kind: "find",
        text: "Grandchild find",
      }),
    ];

    const groups = groupByKind(items, threads);
    const finds = groups[0];

    expect(groups).toHaveLength(1);
    expect(finds?.nodes.map((node) => node.thread.id)).toEqual(["thr-parent"]);
    expect(finds?.count).toBe(2);
    expect(finds?.nodes[0]?.count).toBe(2);
    expect(finds?.nodes[0]?.children.map((node) => node.thread.id)).toEqual([
      "thr-child",
    ]);
    expect(finds?.nodes[0]?.children[0]?.items).toEqual([]);
    expect(finds?.nodes[0]?.children[0]?.count).toBe(1);
    expect(
      finds?.nodes[0]?.children[0]?.children[0]?.thread.id,
    ).toBe("thr-grandchild");
    expect(rowIds(finds?.nodes ?? [])).toEqual([
      "i-parent-find",
      "i-grandchild-find",
    ]);
  });
});

describe("given a parent ask the default filter hides and a child ask it keeps", () => {
  const threads = [
    thread("thr-parent", "Parent work"),
    thread("thr-child", "Child work", "thr-parent"),
  ];
  const items = [
    item({
      id: "i-parent-ask",
      threadId: "thr-parent",
      kind: "ask",
      text: "Which colour should the badge be?",
    }),
    item({
      id: "i-child-ask",
      threadId: "thr-child",
      kind: "ask",
      text: "Which database should the migration use?",
      blocking: true,
    }),
  ];

  it("then the child stays under its parent and only what is shown is counted", () => {
    const groups = groupByKind(
      items.filter((entry) => needsMe(entry)),
      threads,
    );

    expect(groups).toHaveLength(1);
    expect(groups[0]?.nodes.map((node) => node.thread.id)).toEqual([
      "thr-parent",
    ]);
    expect(groups[0]?.nodes[0]?.items).toEqual([]);
    expect(groups[0]?.count).toBe(1);
    expect(groups[0]?.nodes[0]?.count).toBe(1);
    expect(rowIds(groups[0]?.nodes ?? [])).toEqual(["i-child-ask"]);
  });

  it("then showing everything keeps one entry per ask and an exact parent count", () => {
    const groups = groupByKind(items, threads);

    expect(groups[0]?.count).toBe(2);
    expect(groups[0]?.nodes[0]?.count).toBe(2);
    expect(rowIds(groups[0]?.nodes ?? [])).toEqual([
      "i-parent-ask",
      "i-child-ask",
    ]);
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
    expect(node?.count).toBe(3);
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
  it("then a check says what happened and only a refutation reads as doubt", () => {
    const base = { threadId: "thr-a", kind: "find", text: "The URL is down" } as const;

    expect(verificationBadge(item({ ...base, id: "plain" }))).toBeNull();
    const unchecked = verificationBadge(
      item({ ...base, id: "claim", premise: "https://example.test" }),
    );
    expect(unchecked?.label).toBe("Not checked yet");
    expect(unchecked?.icon).toBe("CircleQuestion");
    expect(unchecked?.note).toContain("not a finding that it is false");
    expect(
      verificationBadge(item({ ...base, id: "checking", verification: "verifying" }))
        ?.label,
    ).toBe("Checking…");
    const verified = verificationBadge(
      item({
        ...base,
        id: "ok",
        verification: "verified",
        verificationEvidence: "The URL answered 200.",
      }),
    );
    expect(verified?.label).toBe("Verified");
    expect(verified?.note).toContain("evidence");
    expect(
      verificationBadge(item({ ...base, id: "gone", verification: "refuted" }))
        ?.label,
    ).toBe("Refuted");
  });

  it("then a check that ran and did not settle is its own honest state", () => {
    const timedOut = item({
      id: "timeout",
      threadId: "thr-a",
      kind: "find",
      text: "The URL is down",
      premise: "https://example.test",
      verification: "unverified",
      verificationEvidence: "The verifier thread did not finish within 120s.",
    });

    const badge = verificationBadge(timedOut);
    expect(badge?.label).toBe("Check did not settle");
    expect(badge?.note).toContain("not a finding that the claim is false");
    expect(verificationEvidence(timedOut)).toBe(
      "The verifier thread did not finish within 120s.",
    );
    expect(verificationEvidenceLabel("unverified")).toBe(
      "The check did not settle:",
    );
    expect(verificationEvidenceLabel("verified")).toBeNull();
    expect(
      verificationEvidence(
        item({ id: "nothing-recorded", threadId: "thr-a", kind: "find", text: "t" }),
      ),
    ).toBeNull();
  });
});
