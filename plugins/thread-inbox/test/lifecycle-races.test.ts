import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import plugin from "../server.js";
import {
  createPluginStorageStore,
  type PluginDatabase,
} from "../src/store/plugin-storage.js";
import type { ChangelogEvent, InboxStore, Item } from "../src/store/types.js";
import { modelJson } from "./fixtures.js";
import {
  askUserQuestionInteraction,
  DATABASE_QUESTION,
  type PickerSpec,
} from "./picker-fixtures.js";

const itemsOf = (result: unknown) => (result as { items: Item[] }).items;
const eventsOf = (result: unknown) =>
  (result as { events: ChangelogEvent[] }).events;

interface Spec {
  id: string;
  title?: string;
  pickers?: PickerSpec[];
  reply?: string | null;
  archivedAt?: number | null;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolved) => {
    resolve = resolved;
  });
  return { promise, resolve };
}

interface Held {
  started: Promise<void>;
  release(text: string | null): void;
}

interface HeldRead {
  started: Promise<void>;
  release(): void;
}

const hosts: ReturnType<typeof createFakePluginHost>[] = [];

async function load(specs: Spec[]) {
  const pushes: { to: string }[] = [];
  const modelReplies: string[] = [];
  const holds: { gate: Deferred<string | null>; started: Deferred<void> }[] = [];
  const pendingReads: { gate: Deferred<void>; started: Deferred<void> }[] = [];
  const pending = new Map<string, unknown[]>();
  const settled = new Map<string, unknown[]>();

  for (const spec of specs) {
    const interactions = (spec.pickers ?? []).map((picker) =>
      askUserQuestionInteraction({ ...picker, threadId: spec.id }),
    );
    pending.set(spec.id, interactions);
    settled.set(spec.id, interactions);
  }

  const byId = (threadId: string): Spec | undefined =>
    specs.find((spec) => spec.id === threadId);

  const threadOf = (spec: Spec) =>
    makeThreadResponse({
      id: spec.id,
      projectId: "proj-1",
      title: spec.title ?? spec.id,
      titleFallback: null,
      status: "idle",
      parentThreadId: null,
      archivedAt: spec.archivedAt ?? null,
      visibility: "visible",
      originPluginId: null,
      runtime: { displayStatus: "idle", failure: null },
    });

  let workers = 0;

  const host = createFakePluginHost({
    pluginId: "thread-inbox",
    sdk: {
      threads: {
        list: async () => specs.map(threadOf),
        get: async ({ threadId }: { threadId: string }) => {
          const spec = byId(threadId);
          if (spec === undefined) throw new Error(`no thread ${threadId}`);
          return threadOf(spec);
        },
        interactions: {
          list: async ({ threadId }: { threadId: string }) => {
            const hold = pendingReads.shift();
            if (hold !== undefined) {
              hold.started.resolve();
              await hold.gate.promise;
            }
            return pending.get(threadId) ?? [];
          },
          get: async ({
            threadId,
            interactionId,
          }: {
            threadId: string;
            interactionId: string;
          }) => {
            const found = (settled.get(threadId) ?? []).find(
              (candidate) => (candidate as { id: string }).id === interactionId,
            );
            if (found === undefined) throw new Error("no such interaction");
            return found;
          },
        },
        output: async ({ threadId }: { threadId: string }) => {
          if (!threadId.startsWith("thr-worker")) {
            return { output: byId(threadId)?.reply ?? null };
          }
          const hold = holds.shift();
          if (hold !== undefined) {
            hold.started.resolve();
            return { output: await hold.gate.promise };
          }
          return { output: modelReplies.shift() ?? null };
        },
        spawn: async () => ({ id: `thr-worker-${String(++workers)}` }),
        wait: async ({ threadId }: { threadId: string }) => ({
          matched: true,
          target: { kind: "status" },
          thread: makeThreadResponse({ id: threadId, status: "idle" }),
          threadId,
        }),
        send: async () => ({
          ok: true,
          delivery: "sent",
          messageSequence: 1,
        }),
        fork: async () => makeThreadResponse({ id: "thr-child" }),
        archive: async ({ threadId }: { threadId: string }) =>
          makeThreadResponse({ id: threadId, archivedAt: Date.now() }),
        unarchive: async ({ threadId }: { threadId: string }) =>
          makeThreadResponse({ id: threadId }),
        stop: async () => ({ ok: true }),
        search: async () => ({
          active: { total: 0, totalCapped: false, results: [] },
          archived: { total: 0, totalCapped: false, results: [] },
        }),
      },
      plugins: {
        callRpc: async (args: { pluginId: string }) => {
          pushes.push({ to: args.pluginId });
          return { ok: true as const, channels: ["web" as const] };
        },
      },
    },
    experimental_callHostRpc: async () => ({}),
  });
  hosts.push(host);
  await plugin(host.bb);

  const store: InboxStore = createPluginStorageStore({
    db: host.bb.storage.database() as unknown as PluginDatabase,
  });

  const emitIdle = async (
    threadId: string,
    lastAssistantText: string | null,
    reply?: string,
  ) => {
    if (reply !== undefined) modelReplies.push(reply);
    const spec = byId(threadId);
    return await host.harness.behavior.emitThreadEvent("thread.idle", {
      thread:
        spec === undefined
          ? makeThreadResponse({ id: threadId })
          : threadOf(spec),
      lastAssistantText,
    });
  };

  const emitActive = async (threadId: string) => {
    const spec = byId(threadId);
    return await host.harness.behavior.emitThreadEvent("thread.active", {
      thread:
        spec === undefined
          ? makeThreadResponse({ id: threadId })
          : threadOf(spec),
    });
  };

  const archive = async (threadId: string) => {
    const spec = byId(threadId);
    if (spec === undefined) throw new Error(`no thread ${threadId}`);
    spec.archivedAt = Date.now();
    return await host.harness.behavior.emitThreadEvent("thread.archived", {
      thread: threadOf(spec),
    });
  };

  const unarchive = async (threadId: string) => {
    const spec = byId(threadId);
    if (spec === undefined) throw new Error(`no thread ${threadId}`);
    spec.archivedAt = null;
    return await host.harness.behavior.emitThreadEvent("thread.unarchived", {
      thread: threadOf(spec),
    });
  };

  const settle = (spec: PickerSpec, overrides: Partial<PickerSpec>): void => {
    const threadId = spec.threadId ?? DATABASE_QUESTION.threadId ?? "thr-1";
    const interaction = askUserQuestionInteraction({
      ...spec,
      ...overrides,
      threadId,
    });
    pending.set(
      threadId,
      (pending.get(threadId) ?? []).filter(
        (candidate) => (candidate as { id: string }).id !== spec.interactionId,
      ),
    );
    settled.set(threadId, [
      ...(settled.get(threadId) ?? []).filter(
        (candidate) => (candidate as { id: string }).id !== spec.interactionId,
      ),
      interaction,
    ]);
  };

  return {
    host,
    harness: host.harness,
    store,
    pushes,
    emitIdle,
    emitActive,
    archive,
    unarchive,
    settle,
    holdModelReply(): Held {
      const gate = deferred<string | null>();
      const started = deferred<void>();
      holds.push({ gate, started });
      return {
        started: started.promise,
        release: (text) => {
          gate.resolve(text);
        },
      };
    },
    holdPendingRead(): HeldRead {
      const gate = deferred<void>();
      const started = deferred<void>();
      pendingReads.push({ gate, started });
      return {
        started: started.promise,
        release: () => {
          gate.resolve();
        },
      };
    },
    openItems: async () =>
      itemsOf(
        await host.harness.behavior.callRpc("items_list", {
          status: "open",
        }),
      ),
    allItems: async () =>
      itemsOf(
        await host.harness.behavior.callRpc("items_list", { status: "all" }),
      ),
    events: async () => eventsOf(await host.harness.behavior.callRpc("changelog_list", {})),
  };
}

afterEach(async () => {
  vi.useRealTimers();
  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

describe("given an archive that lands while a thread's reply is being read", () => {
  it("then nothing is written for the archived thread, no blocker is pushed, and the items the archive closed reopen on unarchive", async () => {
    const bench = await load([{ id: "thr-1", title: "Shrink the image" }]);
    await bench.emitIdle(
      "thr-1",
      "The base image is rebuilt.",
      modelJson({ items: [{ kind: "offer", text: "I can also tidy the docs." }] }),
    );
    const offer = (await bench.openItems())[0];
    expect(offer?.kind).toBe("offer");

    const held = bench.holdModelReply();
    const idle = bench.emitIdle("thr-1", "Which disk should I target?");
    await held.started;

    const archived = bench.archive("thr-1");
    held.release(
      modelJson({
        items: [{ kind: "ask", text: "Which disk?", blocking: true }],
      }),
    );
    await Promise.all([idle, archived]);

    expect(await bench.openItems()).toEqual([]);
    const events = await bench.events();
    expect(events.filter((event) => event.kind === "item-created")).toHaveLength(
      1,
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: "thread-archived",
        threadId: "thr-1",
        reason: "thread archived, closing 1 open item",
      }),
    );
    expect(bench.pushes).toEqual([]);

    await bench.unarchive("thr-1");

    const reopened = await bench.openItems();
    expect(reopened.map((item) => item.id)).toEqual([offer?.id]);
    expect(await bench.events()).toContainEqual(
      expect.objectContaining({
        kind: "thread-unarchived",
        threadId: "thr-1",
        reason: "thread unarchived, reopening 1 item",
      }),
    );
  });
});

describe("given an archive that lands while a thread's live question is being read", () => {
  it("then the picker sync records nothing for the archived thread and sends no push", async () => {
    const bench = await load([
      { id: "thr-1", title: "Shrink the image", pickers: [DATABASE_QUESTION] },
    ]);

    const held = bench.holdPendingRead();
    const active = bench.emitActive("thr-1");
    await held.started;

    const archived = bench.archive("thr-1");
    held.release();
    await Promise.all([active, archived]);

    expect(await bench.allItems()).toEqual([]);
    expect(bench.pushes).toEqual([]);
    expect(await bench.events()).toContainEqual(
      expect.objectContaining({
        kind: "thread-archived",
        threadId: "thr-1",
        reason: "thread archived",
      }),
    );

    await bench.unarchive("thr-1");

    expect(await bench.allItems()).toEqual([]);
    expect(await bench.events()).toContainEqual(
      expect.objectContaining({
        kind: "thread-unarchived",
        threadId: "thr-1",
        reason: "thread unarchived",
      }),
    );
  });
});

describe("given a picker the user dismissed and a reply that restates its question", () => {
  it("then the dismissed Ask stays closed, nothing is reopened, and the prose re-ask is one open non-picker Ask that reconciliation leaves alone", async () => {
    const bench = await load([
      { id: "thr-1", title: "Shrink the disk", pickers: [DATABASE_QUESTION] },
    ]);
    await bench.emitIdle("thr-1", null);
    const [dismissed] = await bench.allItems();
    if (dismissed === undefined) throw new Error("expected the picker's Ask");

    bench.settle(DATABASE_QUESTION, {
      status: "interrupted",
      statusReason: "user",
    });
    await bench.harness.behavior.runSchedule("picker-reconcile");
    expect((await bench.allItems())[0]).toMatchObject({
      status: "closed",
      closure: { how: "moot" },
    });

    await bench.emitIdle(
      "thr-1",
      "Say go on the 500 G → 750 G and I will shrink it.",
      modelJson({
        items: [{ id: dismissed.id, kind: "ask", text: dismissed.text }],
      }),
    );

    const items = await bench.allItems();
    const picker = items.find((item) => item.id === dismissed.id);
    expect(picker).toMatchObject({
      status: "closed",
      closure: { how: "moot" },
    });
    const restated = items.filter((item) => item.id !== dismissed.id);
    expect(restated).toHaveLength(1);
    expect(restated[0]).toMatchObject({ status: "open", kind: "ask" });
    expect(restated[0]?.picker).toBeUndefined();

    const replay = (await bench.events()).filter(
      (event) => event.itemId === dismissed.id,
    );
    expect(replay.filter((event) => event.kind === "item-closed")).toHaveLength(
      1,
    );
    expect(replay.filter((event) => event.kind === "item-reopened")).toEqual([]);

    await bench.harness.behavior.runSchedule("picker-reconcile");

    expect((await bench.openItems()).map((item) => item.id)).toEqual([
      restated[0]?.id,
    ]);
    expect(
      (await bench.events()).filter(
        (event) =>
          event.itemId === dismissed.id && event.kind === "item-closed",
      ),
    ).toHaveLength(1);
  });
});
