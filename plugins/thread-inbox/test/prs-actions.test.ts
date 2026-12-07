import { describe, expect, it } from "vitest";
import { createPrActions, type PrChildStarter } from "../src/prs/actions.js";
import { reconcilePullRequests } from "../src/prs/reconcile.js";
import type { InboxStore, Item } from "../src/store/types.js";
import { createTestStore } from "./fixtures.js";
import { blockedObservation } from "./prs-fixtures.js";

interface Fork {
  readonly threadId: string;
  readonly text: string;
}

interface Setup {
  readonly store: InboxStore;
  readonly forks: Fork[];
  press: ReturnType<typeof createPrActions>["press"];
  readonly startedThreadIds: string[];
}

function setup(starterOverride?: PrChildStarter): Setup {
  const { store } = createTestStore();
  const forks: Fork[] = [];
  const startedThreadIds: string[] = [];
  let next = 0;
  const starter: PrChildStarter = starterOverride ?? {
    async startChild({ threadId, text }) {
      forks.push({ threadId, text });
      next += 1;
      const childThreadId = `thr-child-${String(next)}`;
      startedThreadIds.push(childThreadId);
      return { childThreadId };
    },
  };
  const actions = createPrActions({
    store,
    workspaces: {
      async workspaceFor() {
        return {
          path: "/repo/plugins/thread-inbox",
          hostId: "host-1",
          branchName: "bb/thread-triage-entei",
          defaultBranch: "main",
        };
      },
    },
    threads: {
      async title() {
        return "Thread inbox PRs";
      },
    },
    starter,
  });
  return { store, forks, press: actions.press, startedThreadIds };
}

async function prItem(store: InboxStore): Promise<Item> {
  const outcome = await reconcilePullRequests({ store }, [
    { threadId: "thr-1", pr: blockedObservation() },
  ]);
  const itemId = outcome.entries[0]?.itemId ?? "";
  const item = await store.getItem(itemId);
  if (item === undefined) throw new Error("no PR item was recorded");
  return item;
}

describe("given a blocked pull request item and nothing pressed", () => {
  it("then no child thread has been started", async () => {
    const test = setup();
    await prItem(test.store);

    expect(test.forks).toEqual([]);
    expect(await test.store.listEvents({ kinds: ["child-started"] })).toEqual(
      [],
    );
  });
});

describe("given the user presses Land", () => {
  it("then one child thread starts from the PR's thread with a land brief", async () => {
    const test = setup();
    const item = await prItem(test.store);

    const output = await test.press({ itemId: item.id, action: "land" });

    expect(output).toEqual({
      itemId: item.id,
      action: "land",
      childThreadId: "thr-child-1",
    });
    expect(test.forks).toHaveLength(1);
    const fork = test.forks[0];
    expect(fork?.threadId).toBe("thr-1");
    expect(fork?.text).toContain(
      'Land pull request #12 on Forgejo (mira.example.test/faekiva/monorepo): "Add the PRs tab".',
    );
    expect(fork?.text).toContain(
      "https://mira.example.test/faekiva/monorepo/pulls/12",
    );
    expect(fork?.text).toContain("Branch: bb/thread-triage-entei into main");
    expect(fork?.text).toContain("Checkout: /repo/plugins/thread-inbox");
    expect(fork?.text).toContain("From thread: Thread inbox PRs (thr-1)");
    expect(fork?.text).toContain(
      "then merge the pull request once it is clean",
    );
    expect(fork?.text).not.toContain("Make every failing check pass");

    expect(
      await test.store.listEvents({ kinds: ["child-started"] }),
    ).toMatchObject([
      {
        threadId: "thr-1",
        itemId: item.id,
        reason:
          "Started child thread thr-child-1 to land pull request #12 on Forgejo (mira.example.test/faekiva/monorepo)",
      },
    ]);
    expect((await test.store.getItem(item.id))?.status).toBe("open");
  });
});

describe("given the user presses Fix check", () => {
  it("then the brief asks for the failing check to be fixed and not for a merge", async () => {
    const test = setup();
    const item = await prItem(test.store);

    await test.press({ itemId: item.id, action: "fix-check" });

    const text = test.forks[0]?.text ?? "";
    expect(text).toContain("Make every failing check pass");
    expect(text).toContain(
      "State: Blocked: conflicts with main; 1 check is failing (lint)",
    );
    expect(text).toContain("Do not merge the pull request.");
  });
});

describe("given the user presses Resolve conflicts", () => {
  it("then the brief asks for the base branch to be merged into the branch", async () => {
    const test = setup();
    const item = await prItem(test.store);

    await test.press({ itemId: item.id, action: "resolve-conflicts" });

    const text = test.forks[0]?.text ?? "";
    expect(text).toContain("Bring the base branch");
    expect(text).toContain("resolve every conflict");
    expect(text).toContain("Do not merge the pull request.");
  });
});

describe("given the same action pressed twice before the child exists", () => {
  it("then exactly one child thread is started", async () => {
    let release: ((value: { childThreadId: string }) => void) | undefined;
    const started: Fork[] = [];
    const test = setup({
      startChild({ threadId, text }) {
        started.push({ threadId, text });
        return new Promise((resolve) => {
          release = resolve;
        });
      },
    });
    const item = await prItem(test.store);

    const first = test.press({ itemId: item.id, action: "land" });
    const second = test.press({ itemId: item.id, action: "land" });
    while (started.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    release?.({ childThreadId: "thr-child-once" });

    expect((await first).childThreadId).toBe("thr-child-once");
    expect((await second).childThreadId).toBe("thr-child-once");
    expect(started).toHaveLength(1);
  });
});

describe("given a pull request item that is no longer open", () => {
  it("then pressing an action is refused instead of starting anything", async () => {
    const test = setup();
    const item = await prItem(test.store);
    await test.store.closeItem(item.id, { how: "handled", evidence: "merged" });

    await expect(
      test.press({ itemId: item.id, action: "land" }),
    ).rejects.toThrow(/already closed/u);
    expect(test.forks).toEqual([]);
  });
});

describe("given an item that is not a pull request", () => {
  it("then pressing a PR action is refused", async () => {
    const test = setup();
    const ask = await test.store.createItem({
      threadId: "thr-1",
      kind: "ask",
      text: "Which database?",
    });

    await expect(
      test.press({ itemId: ask.id, action: "land" }),
    ).rejects.toThrow(/only a pull request item/u);
    expect(test.forks).toEqual([]);
  });
});

describe("given an item that does not exist", () => {
  it("then pressing is refused with nothing started", async () => {
    const test = setup();

    await expect(
      test.press({ itemId: "no-such-item", action: "land" }),
    ).rejects.toThrow(/no such item/u);
    expect(test.forks).toEqual([]);
  });
});

describe("given a child thread that cannot be started", () => {
  it("then the failure is reported and nothing is recorded as started", async () => {
    const test = setup({
      async startChild() {
        throw new Error("the fork was refused");
      },
    });
    const item = await prItem(test.store);

    await expect(
      test.press({ itemId: item.id, action: "land" }),
    ).rejects.toThrow(/nothing was started: the fork was refused/u);
    expect(await test.store.listEvents({ kinds: ["child-started"] })).toEqual(
      [],
    );
  });
});

describe("given a pull request retargeted to another base after the item was made", () => {
  it("then the action brief names the new title and base, not the old ones", async () => {
    const test = setup();
    const item = await prItem(test.store);
    await reconcilePullRequests({ store: test.store }, [
      {
        threadId: "thr-1",
        pr: blockedObservation({
          title: "Retargeted PR",
          baseBranch: "release",
        }),
      },
    ]);

    await test.press({ itemId: item.id, action: "resolve-conflicts" });

    const text = test.forks[0]?.text ?? "";
    expect(text).toContain(
      'pull request #12 on Forgejo (mira.example.test/faekiva/monorepo): "Retargeted PR"',
    );
    expect(text).toContain("Branch: bb/thread-triage-entei into release");
    expect(text).not.toContain("into main");
  });
});
