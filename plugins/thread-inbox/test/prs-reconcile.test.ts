import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { reconcilePullRequests } from "../src/prs/reconcile.js";
import type { PrObservation } from "../src/prs/types.js";
import {
  applyMigrations,
  createPluginStorageStore,
  type PluginDatabase,
} from "../src/store/plugin-storage.js";
import type { InboxStore } from "../src/store/types.js";
import { createTestStore, START } from "./fixtures.js";
import { blockedObservation, observation } from "./prs-fixtures.js";

function found(threadId: string, pr: PrObservation) {
  return [{ threadId, pr }];
}

describe("given an open thread branch whose pull request is blocked", () => {
  it("then one PR item appears, naming the forge and saying what blocks it", async () => {
    const { store } = createTestStore();

    const outcome = await reconcilePullRequests(
      { store },
      found("thr-1", blockedObservation()),
    );

    expect(outcome.created).toBe(1);
    const items = await store.listItems({ threadId: "thr-1" });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "pr",
      status: "open",
      text: "PR #12 on Forgejo: Add the PRs tab",
      detail: "Blocked: conflicts with main; 1 check is failing (lint).",
      pullRequest: {
        forge: "forgejo",
        host: "mira.example.test",
        repo: "faekiva/monorepo",
        number: 12,
        url: "https://mira.example.test/faekiva/monorepo/pulls/12",
        title: "Add the PRs tab",
        branch: "bb/thread-triage-entei",
        baseBranch: "main",
      },
    });
    expect(outcome.entries[0]).toMatchObject({
      threadId: "thr-1",
      itemId: items[0]?.id,
      phase: "blocked",
      reasons: ["conflicts with main", "1 check is failing (lint)"],
    });
    expect(outcome.entries[0]?.actions.map((action) => action.action)).toEqual([
      "fix-check",
      "resolve-conflicts",
      "land",
    ]);
  });
});

describe("given the same pull request seen twice", () => {
  it("then the second refresh updates that one item instead of adding another", async () => {
    const { store } = createTestStore();
    const first = await reconcilePullRequests(
      { store },
      found("thr-1", observation()),
    );
    const eventsAfterFirst = await store.listEvents();

    const second = await reconcilePullRequests(
      { store },
      found(
        "thr-1",
        observation({
          checks: { total: 2, passing: 2, failing: [], pending: [] },
        }),
      ),
    );

    expect(second.created).toBe(0);
    expect(second.updated).toBe(1);
    expect(
      (await store.listItems({ threadId: "thr-1" })).map((item) => item.id),
    ).toEqual([first.entries[0]?.itemId]);
    expect(await store.listEvents()).toEqual(eventsAfterFirst);
    expect(second.entries[0]?.itemId).toBe(first.entries[0]?.itemId);
  });

  it("then a change in what blocks it rewrites the item's state line", async () => {
    const { store } = createTestStore();
    await reconcilePullRequests({ store }, found("thr-1", observation()));

    await reconcilePullRequests(
      { store },
      found("thr-1", blockedObservation()),
    );

    const items = await store.listItems({ threadId: "thr-1" });
    expect(items).toHaveLength(1);
    expect(items[0]?.detail).toBe(
      "Blocked: conflicts with main; 1 check is failing (lint).",
    );
  });
});

describe("given a pull request that has been merged", () => {
  it("then its PR item closes with the merge in the changelog, once", async () => {
    const { store } = createTestStore();
    const opened = await reconcilePullRequests(
      { store },
      found("thr-1", observation()),
    );
    const itemId = opened.entries[0]?.itemId ?? "";

    const outcome = await reconcilePullRequests(
      { store },
      found("thr-1", observation({ state: "merged" })),
    );

    expect(outcome.closed).toBe(1);
    const stored = await store.getItem(itemId);
    expect(stored?.status).toBe("closed");
    expect(stored?.closure).toMatchObject({
      how: "handled",
      evidence: "PR #12 merged: Add the PRs tab",
    });
    const kinds = (await store.listEvents()).map((event) => event.kind).sort();
    expect(kinds).toEqual(["item-closed", "item-created", "pr-merged"]);
    const merged = (await store.listEvents({ kinds: ["pr-merged"] }))[0];
    expect(merged).toMatchObject({
      threadId: "thr-1",
      itemId,
      reason:
        "PR #12 merged: Add the PRs tab (https://mira.example.test/faekiva/monorepo/pulls/12)",
    });

    await reconcilePullRequests(
      { store },
      found("thr-1", observation({ state: "merged" })),
    );
    expect((await store.listEvents({ kinds: ["pr-merged"] })).length).toBe(1);
  });

  it("then every open item that names it closes, so no stale PR row is left behind", async () => {
    const { store } = createTestStore();
    await reconcilePullRequests({ store }, found("thr-1", observation()));
    await store.createItem({
      threadId: "thr-1",
      kind: "pr",
      text: "Opened #12 against main.",
    });

    const outcome = await reconcilePullRequests(
      { store },
      found("thr-1", observation({ state: "merged" })),
    );

    expect(outcome.closed).toBe(2);
    expect(await store.listItems({ threadId: "thr-1" })).toEqual([]);
    expect((await store.listEvents({ kinds: ["pr-merged"] })).length).toBe(2);
  });

  it("then a pull request closed without merging is moot, not merged", async () => {
    const { store } = createTestStore();
    await reconcilePullRequests({ store }, found("thr-1", observation()));

    await reconcilePullRequests(
      { store },
      found("thr-1", observation({ state: "closed" })),
    );

    const items = await store.listItems({ status: "all" });
    expect(items[0]?.closure).toMatchObject({
      how: "moot",
      evidence: "PR #12 was closed without merging: Add the PRs tab",
    });
    expect(await store.listEvents({ kinds: ["pr-merged"] })).toEqual([]);
  });
});

describe("given a PR item the extraction model wrote before the forge was read", () => {
  it("then the live pull request adopts that item instead of duplicating it", async () => {
    const { store } = createTestStore();
    const extracted = await store.createItem({
      threadId: "thr-1",
      kind: "pr",
      text: "Opened a pull request for #12 against main.",
    });

    const outcome = await reconcilePullRequests(
      { store },
      found("thr-1", observation()),
    );

    expect(outcome.created).toBe(0);
    expect(outcome.updated).toBe(1);
    const items = await store.listItems({ threadId: "thr-1" });
    expect(items).toHaveLength(1);
    expect(items[0]?.id).toBe(extracted.id);
    expect(items[0]?.pullRequest).toMatchObject({ number: 12 });
    expect(items[0]?.text).toBe("PR #12 on Forgejo: Add the PRs tab");
  });

  it("then a PR item for a different pull request is left alone", async () => {
    const { store } = createTestStore();
    await store.createItem({
      threadId: "thr-1",
      kind: "pr",
      text: "Opened #99 for the unrelated docs change.",
    });
    await store.createItem({
      threadId: "thr-1",
      kind: "pr",
      text: "Opened #98 for the unrelated chart change.",
    });

    const outcome = await reconcilePullRequests(
      { store },
      found("thr-1", observation()),
    );

    expect(outcome.created).toBe(1);
    expect(await store.listItems({ threadId: "thr-1" })).toHaveLength(3);
  });
});

describe("given a merged pull request no item ever recorded", () => {
  it("then nothing is invented for it", async () => {
    const { store } = createTestStore();

    const outcome = await reconcilePullRequests(
      { store },
      found("thr-1", observation({ state: "merged" })),
    );

    expect(outcome.closed).toBe(0);
    expect(await store.listItems({ status: "all" })).toEqual([]);
    expect(await store.listEvents()).toEqual([]);
  });
});

const BACKENDS = [
  {
    name: "in-memory store",
    create: (): InboxStore => createTestStore().store,
  },
  {
    name: "plugin-storage store",
    create: (): InboxStore => {
      const db = new Database(":memory:");
      applyMigrations(db);
      let next = 0;
      return createPluginStorageStore({
        db: db as unknown as PluginDatabase,
        now: () => new Date(START),
        newId: () => `item-${++next}`,
      });
    },
  },
] as const;

const FOREIGN_TEXT = "Opened #99 for the unrelated docs change.";

describe.each(BACKENDS)(
  "given exactly one unrelated PR item on the $name",
  ({ create }) => {
    it("then an open #12 creates its own item and leaves #99 untouched", async () => {
      const store = create();
      const foreign = await store.createItem({
        threadId: "thr-1",
        kind: "pr",
        text: FOREIGN_TEXT,
      });

      const outcome = await reconcilePullRequests(
        { store },
        found("thr-1", observation()),
      );

      expect(outcome.created).toBe(1);
      expect(outcome.updated).toBe(0);
      const items = await store.listItems({ threadId: "thr-1" });
      expect(items).toHaveLength(2);
      const untouched = items.find((item) => item.id === foreign.id);
      expect(untouched?.text).toBe(FOREIGN_TEXT);
      expect(untouched?.pullRequest).toBeUndefined();
      expect(items.some((item) => item.text.includes("#12"))).toBe(true);
    });

    it("then a merged #12 does not close #99 and records no merge for it", async () => {
      const store = create();
      const foreign = await store.createItem({
        threadId: "thr-1",
        kind: "pr",
        text: FOREIGN_TEXT,
      });

      const outcome = await reconcilePullRequests(
        { store },
        found("thr-1", observation({ state: "merged" })),
      );

      expect(outcome.closed).toBe(0);
      expect((await store.getItem(foreign.id))?.status).toBe("open");
      expect(await store.listEvents({ kinds: ["pr-merged"] })).toEqual([]);
    });

    it("then a #12 closed without merging leaves #99 open and unclosed", async () => {
      const store = create();
      const foreign = await store.createItem({
        threadId: "thr-1",
        kind: "pr",
        text: FOREIGN_TEXT,
      });

      const outcome = await reconcilePullRequests(
        { store },
        found("thr-1", observation({ state: "closed" })),
      );

      expect(outcome.closed).toBe(0);
      const stored = await store.getItem(foreign.id);
      expect(stored?.status).toBe("open");
      expect(stored?.closure).toBeUndefined();
    });
  },
);

describe("given a pull request retargeted to another base", () => {
  it("then the stored reference follows the retarget", async () => {
    const { store } = createTestStore();
    const opened = await reconcilePullRequests(
      { store },
      found("thr-1", observation()),
    );
    const itemId = opened.entries[0]?.itemId ?? "";

    await reconcilePullRequests(
      { store },
      found(
        "thr-1",
        observation({ title: "Retargeted PR", baseBranch: "release" }),
      ),
    );

    const stored = await store.getItem(itemId);
    expect(stored?.text).toBe("PR #12 on Forgejo: Retargeted PR");
    expect(stored?.pullRequest).toMatchObject({
      title: "Retargeted PR",
      baseBranch: "release",
    });
  });
});
