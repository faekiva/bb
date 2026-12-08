import { describe, expect, it } from "vitest";
import {
  closeItemsForArchivedThread,
  reopenItemsForUnarchivedThread,
} from "../src/lifecycle/archive.js";
import { createTestStore } from "./fixtures.js";

const THREAD = { id: "thr-1", title: "Ship the inbox" };

describe("given a thread with open items", () => {
  it("then archiving closes every one of them with thread archived in the changelog", async () => {
    const bench = createTestStore();
    const ask = await bench.store.createItem({
      threadId: THREAD.id,
      kind: "ask",
      text: "Which database?",
      blocking: true,
    });
    const offer = await bench.store.createItem({
      threadId: THREAD.id,
      kind: "offer",
      text: "Update the docs",
    });
    const elsewhere = await bench.store.createItem({
      threadId: "thr-2",
      kind: "offer",
      text: "Another thread's offer",
    });

    const closed = await closeItemsForArchivedThread(
      { store: bench.store },
      THREAD,
    );

    expect(closed).toBe(2);
    for (const id of [ask.id, offer.id]) {
      const item = await bench.store.getItem(id);
      expect(item?.status).toBe("closed");
      expect(item?.closure?.how).toBe("archived");
      expect(item?.closure?.evidence).toBe("thread archived");
    }
    expect((await bench.store.getItem(elsewhere.id))?.status).toBe("open");

    const events = await bench.store.listEvents({
      threadId: THREAD.id,
      kinds: ["thread-archived", "item-closed"],
    });
    expect(events).toEqual([
      expect.objectContaining({
        kind: "thread-archived",
        reason: "thread archived, closing 2 open items",
      }),
      expect.objectContaining({
        kind: "item-closed",
        itemId: offer.id,
        reason: "thread archived",
      }),
      expect.objectContaining({
        kind: "item-closed",
        itemId: ask.id,
        reason: "thread archived",
      }),
    ]);
    expect(await bench.store.listItems({ threadId: THREAD.id })).toEqual([]);
  });

  it("then an item the reply had already closed stays closed through unarchive", async () => {
    const bench = createTestStore();
    const answered = await bench.store.createItem({
      threadId: THREAD.id,
      kind: "ask",
      text: "Which database?",
    });
    const open = await bench.store.createItem({
      threadId: THREAD.id,
      kind: "offer",
      text: "Update the docs",
    });
    await bench.store.closeItem(answered.id, {
      how: "answered",
      evidence: "the reply names Postgres",
    });

    await closeItemsForArchivedThread({ store: bench.store }, THREAD);
    const reopened = await reopenItemsForUnarchivedThread(
      { store: bench.store },
      THREAD,
    );

    expect(reopened).toBe(1);
    const back = await bench.store.getItem(open.id);
    expect(back?.status).toBe("open");
    expect(back?.closure).toBeUndefined();
    const stillClosed = await bench.store.getItem(answered.id);
    expect(stillClosed?.status).toBe("closed");
    expect(stillClosed?.closure?.how).toBe("answered");

    const events = await bench.store.listEvents({
      threadId: THREAD.id,
      kinds: ["item-reopened", "thread-unarchived"],
    });
    expect(events).toEqual([
      expect.objectContaining({
        kind: "thread-unarchived",
        reason: "thread unarchived, reopening 1 item",
      }),
      expect.objectContaining({
        kind: "item-reopened",
        itemId: open.id,
        reason: "thread unarchived",
      }),
    ]);
  });

  it("then a thread with nothing open still records that it was archived", async () => {
    const bench = createTestStore();

    const closed = await closeItemsForArchivedThread(
      { store: bench.store },
      THREAD,
    );

    expect(closed).toBe(0);
    expect(await bench.store.listEvents({ threadId: THREAD.id })).toEqual([
      expect.objectContaining({ kind: "thread-archived", reason: "thread archived" }),
    ]);
  });
});
