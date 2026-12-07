import { describe, expect, it } from "vitest";
import {
  type AnswerDelivery,
  type AnswerTimers,
  createAnswerQueue,
} from "../src/answers/queue.js";
import { createMemoryStore } from "../src/store/memory.js";
import type { InboxStore } from "../src/store/types.js";

const START = Date.parse("2026-12-05T00:00:00.000Z");

interface ManualClock {
  timers: AnswerTimers;
  advance(ms: number): Promise<void>;
  scheduled(): number;
}

function manualClock(): ManualClock {
  let nextHandle = 0;
  const due = new Map<number, { at: number; callback: () => void }>();
  let now = START;
  return {
    timers: {
      set(callback, delayMs) {
        nextHandle += 1;
        due.set(nextHandle, { at: now + delayMs, callback });
        return nextHandle;
      },
      clear(handle) {
        due.delete(handle as number);
      },
    },
    async advance(ms) {
      now += ms;
      const ready = [...due.entries()]
        .filter(([, entry]) => entry.at <= now)
        .sort((left, right) => left[1].at - right[1].at);
      for (const [handle, entry] of ready) {
        due.delete(handle);
        entry.callback();
      }
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
    },
    scheduled: () => due.size,
  };
}

interface Recorder extends AnswerDelivery {
  steered: { threadId: string; text: string }[];
  forked: { threadId: string; text: string }[];
}

function recorder(): Recorder {
  const steered: { threadId: string; text: string }[] = [];
  const forked: { threadId: string; text: string }[] = [];
  return {
    steered,
    forked,
    async steerThread(input) {
      steered.push(input);
    },
    async startChild(input) {
      forked.push(input);
      return { childThreadId: "thr-child" };
    },
  };
}

async function given() {
  const store = createMemoryStore({
    now: () => new Date(START),
    newId: (() => {
      let next = 0;
      return () => `item-${++next}`;
    })(),
  });
  const clock = manualClock();
  const delivery = recorder();
  const queue = createAnswerQueue({
    delivery,
    store,
    timers: clock.timers,
    now: () => new Date(START),
  });
  const item = await store.createItem({
    threadId: "thr-1",
    kind: "ask",
    text: "Which database should the migration use?",
    answers: [
      { label: "Postgres", text: "Use the shared Postgres.", route: "thread" },
      { label: "SQLite", text: "Keep it local.", route: "child" },
    ],
  });
  return { store, clock, delivery, queue, item };
}

function answerEvents(store: InboxStore) {
  return store.listEvents({ kinds: ["answer-sent", "child-started"] });
}

describe("given a pressed answer on an open item", () => {
  it("then the thread is left alone until three seconds pass, and then gets the message once", async () => {
    const { clock, delivery, queue, item, store } = await given();

    const pending = await queue.press({
      itemId: item.id,
      text: "Use the shared Postgres.",
      route: "thread",
    });

    expect(pending).toEqual({
      itemId: item.id,
      threadId: "thr-1",
      text: "Use the shared Postgres.",
      route: "thread",
      pressedAt: "2026-12-05T00:00:00.000Z",
      undoUntil: "2026-12-05T00:00:03.000Z",
    });

    await clock.advance(2_999);
    expect(delivery.steered).toEqual([]);
    expect(await answerEvents(store)).toEqual([]);

    await clock.advance(1);
    expect(delivery.steered).toEqual([
      { threadId: "thr-1", text: "Use the shared Postgres." },
    ]);
    expect(await answerEvents(store)).toEqual([
      expect.objectContaining({
        kind: "answer-sent",
        threadId: "thr-1",
        itemId: item.id,
        reason: 'Sent to the thread: "Use the shared Postgres."',
      }),
    ]);
    expect(queue.pending()).toEqual([]);
  });

  it("then Undo inside the window sends nothing and starts no child", async () => {
    const { clock, delivery, queue, item, store } = await given();
    await queue.press({
      itemId: item.id,
      text: "Use the shared Postgres.",
      route: "thread",
    });

    expect(await queue.undo(item.id)).toBe(true);
    await clock.advance(10_000);

    expect(delivery.steered).toEqual([]);
    expect(delivery.forked).toEqual([]);
    expect(await answerEvents(store)).toEqual([]);
    expect(clock.scheduled()).toBe(0);
  });

  it("then Undo after the window reports that it is too late", async () => {
    const { clock, delivery, queue, item } = await given();
    await queue.press({
      itemId: item.id,
      text: "Use the shared Postgres.",
      route: "thread",
    });
    await clock.advance(3_000);

    expect(await queue.undo(item.id)).toBe(false);
    expect(delivery.steered).toHaveLength(1);
  });

  it("then a child route forks a child from the thread instead of steering it", async () => {
    const { clock, delivery, queue, item, store } = await given();

    const pending = await queue.press({
      itemId: item.id,
      text: "Keep it local.",
      route: "child",
    });
    await clock.advance(3_000);

    expect(delivery.steered).toEqual([]);
    expect(delivery.forked).toEqual([
      { threadId: "thr-1", text: "Keep it local." },
    ]);
    expect(pending.route).toBe("child");
    expect(await answerEvents(store)).toEqual([
      expect.objectContaining({
        kind: "child-started",
        reason: 'Started child thread thr-child: "Keep it local."',
      }),
    ]);
  });

  it("then pressing again before the window closes replaces the earlier answer", async () => {
    const { clock, delivery, queue, item } = await given();
    await queue.press({
      itemId: item.id,
      text: "Use the shared Postgres.",
      route: "thread",
    });
    await clock.advance(2_000);
    await queue.press({
      itemId: item.id,
      text: "Keep it local.",
      route: "child",
    });
    await clock.advance(2_999);

    expect(delivery.forked).toEqual([]);
    await clock.advance(1);

    expect(delivery.steered).toEqual([]);
    expect(delivery.forked).toEqual([
      { threadId: "thr-1", text: "Keep it local." },
    ]);
  });

  it("then a closed item cannot be answered and nothing is scheduled", async () => {
    const { clock, delivery, queue, item, store } = await given();
    await store.closeItem(item.id, { how: "answered", evidence: "settled" });

    await expect(
      queue.press({
        itemId: item.id,
        text: "Use the shared Postgres.",
        route: "thread",
      }),
    ).rejects.toThrow(/already closed/);
    await clock.advance(10_000);

    expect(delivery.steered).toEqual([]);
    expect(clock.scheduled()).toBe(0);
  });

  it("then the pending list answers per thread and Dispose drops the timers", async () => {
    const { clock, delivery, queue, item } = await given();
    await queue.press({
      itemId: item.id,
      text: "Use the shared Postgres.",
      route: "thread",
    });

    expect(
      queue.pending({ threadId: "thr-1" }).map((answer) => answer.itemId),
    ).toEqual([item.id]);
    expect(queue.pending({ threadId: "thr-other" })).toEqual([]);

    queue.dispose();
    await clock.advance(10_000);

    expect(delivery.steered).toEqual([]);
  });
});
