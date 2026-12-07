import { describe, expect, it } from "vitest";
import { createThreadPress, nudgeMessage } from "../src/sweep/press.js";
import type { ShelfState, ShelvedThread } from "../src/sweep/shelf.js";
import { localDay, shelfAsk } from "../src/sweep/shelf.js";
import type { LiveThreads, SweepThread } from "../src/sweep/threads.js";
import {
  EMPTY_SWEEP_STATE,
  PressError,
  type StoredSweepState,
} from "../src/sweep/types.js";
import { createMemoryStore } from "../src/store/memory.js";
import {
  SWEEP_START,
  sweepItem,
  sweepThread,
} from "./sweep-fixtures.js";

interface World {
  threads: Map<string, SweepThread>;
  sent: { threadId: string; text: string }[];
  archived: string[];
  unarchived: string[];
  published: number;
}

function world(threads: readonly SweepThread[]): World {
  return {
    threads: new Map(threads.map((thread) => [thread.id, thread])),
    sent: [],
    archived: [],
    unarchived: [],
    published: 0,
  };
}

function live(worldState: World): LiveThreads {
  return {
    async listOpen() {
      return [...worldState.threads.values()].filter(
        (thread) => thread.archivedAt === null,
      );
    },
    async get(threadId) {
      return worldState.threads.get(threadId) ?? null;
    },
    async interactions() {
      return 0;
    },
    async lastReply() {
      return "Done.";
    },
    async archive(threadId) {
      worldState.archived.push(threadId);
      const thread = worldState.threads.get(threadId);
      if (thread !== undefined) {
        worldState.threads.set(threadId, {
          ...thread,
          archivedAt: Date.now(),
        });
      }
    },
    async unarchive(threadId) {
      worldState.unarchived.push(threadId);
      const thread = worldState.threads.get(threadId);
      if (thread !== undefined) {
        worldState.threads.set(threadId, { ...thread, archivedAt: null });
      }
    },
    async send(threadId, text) {
      worldState.sent.push({ threadId, text });
      return true;
    },
  };
}

function fakeShelf(initiallyShelved: readonly ShelvedThread[] = []): {
  shelf: Pick<
    ShelfState,
    | "shelved"
    | "recordShelved"
    | "recordUnshelved"
    | "keepShelved"
    | "forgetResurfacing"
  >;
  events: string[];
  forgotten: string[];
  kept: { threadId: string; day: string }[];
} {
  const shelved = new Map(initiallyShelved.map((entry) => [entry.threadId, entry]));
  const events: string[] = [];
  const forgotten: string[] = [];
  const kept: { threadId: string; day: string }[] = [];
  return {
    events,
    forgotten,
    kept,
    shelf: {
      async shelved() {
        return shelved;
      },
      async recordShelved(threadId, titles) {
        if (shelved.has(threadId)) return false;
        shelved.set(threadId, {
          threadId,
          title: titles.get(threadId) ?? threadId,
          shelvedAt: SWEEP_START,
        });
        events.push(`shelved:${threadId}`);
        return true;
      },
      async recordUnshelved(threadId) {
        if (!shelved.has(threadId)) return false;
        shelved.delete(threadId);
        events.push(`unshelved:${threadId}`);
        return true;
      },
      async forgetResurfacing(threadId) {
        forgotten.push(threadId);
      },
      async keepShelved(threadId, day) {
        kept.push({ threadId, day });
        forgotten.push(threadId);
      },
    },
  };
}

async function press(
  worldState: World,
  shelf: ReturnType<typeof fakeShelf>,
  items = [
    sweepItem({
      id: "item-offer",
      kind: "offer",
      text: "I can also tidy the docs.",
    }),
  ],
) {
  const store = createMemoryStore({ newId: () => "item-created" });
  await store.createItem({
    threadId: "thr-1",
    kind: "status",
    text: "Where it stands.",
  });
  for (const item of items) {
    await store.createItem({
      threadId: item.threadId,
      kind: item.kind,
      text: item.text,
    });
  }
  return createThreadPress({
    store,
    threads: live(worldState),
    shelf: shelf.shelf,
    changed: () => {
      worldState.published += 1;
    },
  });
}

const PARENT = sweepThread({ id: "thr-1", title: "Ship the migration" });
const CHILD = sweepThread({
  id: "thr-2",
  title: "Docs child",
  parentThreadId: "thr-1",
});
const GRANDCHILD = sweepThread({
  id: "thr-3",
  title: "Grandchild",
  parentThreadId: "thr-2",
});

describe("given a thread holding an offer it could take alone", () => {
  it("then Nudge sends exactly one message naming the offer and the reality check", async () => {
    const worldState = world([PARENT]);
    const shelf = fakeShelf();
    const threadPress = await press(worldState, shelf);

    const result = await threadPress.press({
      threadId: "thr-1",
      action: "nudge",
    });

    expect(result.nudged).toBe(true);
    expect(worldState.sent).toHaveLength(1);
    expect(worldState.sent[0]?.text).toContain("I can also tidy the docs.");
    expect(worldState.sent[0]?.text).toContain(
      "Check what's actually there first",
    );
    expect(worldState.sent[0]?.text).toContain("if it needs the user, ask plainly and stop.");
    expect(worldState.published).toBe(1);
  });

  it("then a thread with nothing open has nothing to nudge", async () => {
    const worldState = world([PARENT]);
    const threadPress = await press(worldState, fakeShelf(), []);

    await expect(
      threadPress.press({ threadId: "thr-1", action: "nudge" }),
    ).rejects.toMatchObject({ code: "nothing-to-nudge" });
    expect(worldState.sent).toEqual([]);
  });

  it("then a nudge message never carries a count of items", () => {
    const message = nudgeMessage([
      sweepItem({
        id: "item-offer",
        kind: "offer",
        text: "I can also tidy the docs.",
      }),
    ]);
    expect(message.split("\n").filter((line) => line.startsWith("- "))).toEqual([
      "- offer: I can also tidy the docs.",
    ]);
  });
});

describe("given the shelf", () => {
  it("then shelving and unshelving are presses, not autonomous moves", async () => {
    const worldState = world([PARENT]);
    const shelf = fakeShelf();
    const threadPress = await press(worldState, shelf);

    const shelved = await threadPress.press({
      threadId: "thr-1",
      action: "shelve",
    });
    expect(shelved.shelved).toBe(true);
    expect(shelf.events).toEqual(["shelved:thr-1"]);

    const again = await threadPress.press({
      threadId: "thr-1",
      action: "shelve",
    });
    expect(again.shelved).toBe(false);
    expect(shelf.events).toEqual(["shelved:thr-1"]);

    const unshelved = await threadPress.press({
      threadId: "thr-1",
      action: "unshelve",
    });
    expect(unshelved.unshelved).toBe(true);
    expect(shelf.events).toEqual(["shelved:thr-1", "unshelved:thr-1"]);
  });

  it("then Keep shelved keeps today's marker so it is asked once that Tuesday", async () => {
    const worldState = world([PARENT]);
    const shelf = fakeShelf([
      { threadId: "thr-1", title: "Ship the migration", shelvedAt: SWEEP_START },
    ]);
    const threadPress = await press(worldState, shelf);

    await threadPress.press({ threadId: "thr-1", action: "keep-shelved" });
    expect(shelf.forgotten).toEqual(["thr-1"]);
    expect(shelf.kept).toEqual([
      { threadId: "thr-1", day: localDay(new Date()) },
    ]);
    expect(shelf.events).toEqual([]);

    const notShelved = fakeShelf();
    const other = await press(worldState, notShelved);
    await expect(
      other.press({ threadId: "thr-1", action: "keep-shelved" }),
    ).rejects.toMatchObject({ code: "not-shelved" });
  });

  it("then Unshelve starts the premise checks the shelf had parked", async () => {
    const worldState = world([PARENT]);
    const shelf = fakeShelf([
      { threadId: "thr-1", title: "Ship the migration", shelvedAt: SWEEP_START },
    ]);
    let resumed = 0;
    const store = createMemoryStore({ newId: () => "item-created" });
    const threadPress = createThreadPress({
      store,
      threads: live(worldState),
      shelf: shelf.shelf,
      onUnshelved: () => {
        resumed += 1;
      },
    });

    await threadPress.press({ threadId: "thr-1", action: "unshelve" });
    expect(resumed).toBe(1);

    await expect(
      threadPress.press({ threadId: "thr-1", action: "unshelve" }),
    ).resolves.toMatchObject({ unshelved: false });
    expect(resumed).toBe(1);
  });
});

describe("given a thread with children", () => {
  it("then Archive takes the whole subtree, deepest first, and skips what is already archived", async () => {
    const already = sweepThread({
      id: "thr-4",
      title: "Already archived",
      parentThreadId: "thr-1",
      archivedAt: 1,
    });
    const worldState = world([PARENT, CHILD, GRANDCHILD, already]);
    const shelf = fakeShelf();
    const threadPress = await press(worldState, shelf);

    const result = await threadPress.press({
      threadId: "thr-1",
      action: "archive",
    });

    expect(result.archivedThreadIds).toEqual(["thr-3", "thr-2", "thr-1"]);
    expect(worldState.archived).toEqual(["thr-3", "thr-2", "thr-1"]);
    expect(shelf.forgotten).toEqual(["thr-1"]);
  });

  it("then Unarchive brings one thread back", async () => {
    const archived = sweepThread({ id: "thr-9", archivedAt: 12345 });
    const worldState = world([archived]);
    const threadPress = await press(worldState, fakeShelf());

    const result = await threadPress.press({
      threadId: "thr-9",
      action: "unarchive",
    });

    expect(result.unarchivedThreadIds).toEqual(["thr-9"]);
    expect(worldState.unarchived).toEqual(["thr-9"]);
  });

  it("then a thread that is already archived is refused rather than silently re-archived", async () => {
    const archived = sweepThread({ id: "thr-9", archivedAt: 12345 });
    const worldState = world([archived]);
    const threadPress = await press(worldState, fakeShelf());

    await expect(
      threadPress.press({ threadId: "thr-9", action: "archive" }),
    ).rejects.toBeInstanceOf(PressError);
    expect(worldState.archived).toEqual([]);
  });

  it("then a press for a thread that does not exist says so", async () => {
    const threadPress = await press(world([PARENT]), fakeShelf());
    await expect(
      threadPress.press({ threadId: "thr-missing", action: "archive" }),
    ).rejects.toMatchObject({ code: "thread-missing" });
  });
});

describe("given stored shelf state", () => {
  it("then an empty state reads as nothing shelved and nothing asked", () => {
    const state: StoredSweepState = EMPTY_SWEEP_STATE;
    expect(state.resurfacing).toEqual([]);
    expect(shelfAsk().actions.map((action) => action.action)).toEqual([
      "keep-shelved",
      "unshelve",
      "archive",
    ]);
  });
});
